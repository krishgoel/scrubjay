-- core's `fetch` and `get_context`. Neither server nor client caps a reply, so these do.

-- Security definer because an AI client cannot read `sources`, which names a record's source. Every row is
-- reached through a filter on the owner, so a missing id, someone else's and one an AI may not see answer alike.
-- An AI gets no suggestion, no wording never approved, nothing superseded, and no reason a client wrote.
create function public.fetch(input jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(false);
  ai boolean := private.is_ai_client();
  wanted text := input ->> 'id';
  include jsonb := coalesce(input -> 'include', '[]');
  cursor text := input ->> 'cursor';
  -- Set inside the block, where a bad one is caught.
  budget int;
  from_part bigint;
  from_char int := 0;
  item jsonb;
  next_cursor text;
  parts jsonb;
  stale boolean; -- the part the cursor names is gone
begin
  budget := least(greatest(coalesce((input ->> 'max_chars')::int, 12000), 1000), 40000);
  if cursor is not null then
    -- Where the last page stopped: a character of a note, or of one part of a record.
    if cursor !~ '^([0-9]{1,18}\.)?[0-9]{1,9}$' then
      raise sqlstate 'PT400' using message = 'Unknown cursor. Fetch again without it.';
    end if;
    from_part := case when cursor like '%.%' then split_part(cursor, '.', 1)::bigint end;
    from_char := split_part(cursor, '.', case when cursor like '%.%' then 2 else 1 end)::int;
  end if;

  if wanted like 'mem\_%' then
    select private.memory_json(m) || jsonb_build_object('type', 'memory') into item
      from public.memories m where m.owner_id = owner and m.id = wanted and (not ai or private.ai_can_read(m.id));
    if item is not null and include ? 'evidence' then
      item := item || jsonb_build_object('evidence', (
        select coalesce(jsonb_agg(e), '[]') from jsonb_array_elements(private.evidence_json(wanted)) e
        where not ai or e ->> 'part_id' is null or exists (select 1 from public.parts p
          where p.owner_id = owner and p.id = substr(e ->> 'part_id', 6)::bigint and p.superseded_at is null)));
    end if;
    if item is not null and include ? 'history' then
      item := item || jsonb_build_object('history', (
        select coalesce(jsonb_agg((to_jsonb(v) - '{owner_id,memory_id,approved,wording}'::text[])
          || jsonb_build_object('id', v.memory_id, 'reason', case when not ai then v.reason end)
          order by v.version), '[]')
        from (select * from public.memory_versions x where x.owner_id = owner and x.memory_id = wanted
            and (not ai or (x.approved and x.status <> 'proposed'))
          order by x.version desc limit 20) v));
    end if;

  elsif wanted like 'note\_%' then
    select jsonb_build_object('type', 'note', 'id', n.id, 'kind', n.kind, 'title', n.title,
        'body', substr(n.body, from_char + 1, budget), 'day', n.day, 'record_id', n.record_id,
        'project_id', n.project_id, 'version', n.version, 'written_by', n.written_by, 'created_at', n.created_at,
        'updated_at', n.updated_at),
      case when char_length(n.body) > from_char + budget then (from_char + budget)::text end
      into item, next_cursor
      from public.notes n where n.owner_id = owner and n.id = wanted and n.superseded_at is null;
    if item is not null and include ? 'history' then
      -- The newest versions whose bodies fit in what the body left of max_chars.
      item := item || jsonb_build_object('history', (
        select coalesce(jsonb_agg(jsonb_build_object('version', v.version, 'title', v.title, 'body', v.body,
          'written_by', v.written_by, 'run_id', v.run_id, 'created_at', v.created_at) order by v.version), '[]')
        from (select x.*, sum(char_length(x.body)) over (order by x.version desc) as total
          from public.note_versions x where x.owner_id = owner and x.note_id = wanted
          order by x.version desc limit 20) v
        where v.total <= budget - char_length(item ->> 'body')));
    end if;

  elsif wanted like 'rec\_%' then
    select jsonb_build_object('type', 'record', 'id', r.id, 'source', s.kind, 'kind', r.kind, 'origin', r.origin,
        'title', r.title, 'project_id', r.project_id, 'url', case when length(r.url) <= 2000 then r.url end,
        'participants', to_jsonb(r.participants[1:50]), 'started_at', r.started_at, 'ended_at', r.ended_at)
      into item
      from public.records r join public.sources s on s.id = r.source_id
      where r.owner_id = owner and r.id = wanted;
    if item is not null then
      -- In the order said where every part has a time, else by position. A page holds up to max_chars of text
      -- in at most 200 parts; the part that crosses the limit is split.
      with ordered as (
        select p.*, row_number() over (order by case when p.all_timed then p.said_at end, p.position, p.id) as n
        from (select x.*, bool_and(x.said_at is not null) over () as all_timed from public.parts x
          where x.owner_id = owner and x.record_id = wanted and x.superseded_at is null) p
      ), start as (
        select case when from_part is null then 1 else (select n from ordered where id = from_part) end as n
      ), sized as (
        select o.*, case when o.id = from_part then from_char else 0 end as skip
        from ordered o, start where o.n >= start.n and o.n < start.n + 201
      ), filled as (
        select s.*, coalesce(sum(char_length(s.text) - s.skip) over (order by s.n
          rows between unbounded preceding and 1 preceding), 0) as before,
          row_number() over (order by s.n) as place
        from sized s
      ), page as (
        select f.*, char_length(f.text) - f.skip > budget - f.before as continues
        from filled f where f.place <= 200 and (f.before < budget or f.place = 1)
      )
      select
        (select coalesce(jsonb_agg(jsonb_build_object('part_id', 'part_' || p.id,
          'speaker', coalesce(nullif(p.speaker, ''), p.role), 'at', p.said_at,
          'text', substr(p.text, p.skip + 1, (budget - p.before)::int), 'continues', p.continues) order by p.n), '[]')
          from page p),
        coalesce(
          (select p.id || '.' || (p.skip + budget - p.before) from page p where p.continues),
          (select f.id || '.0' from filled f where f.n > (select max(n) from page) order by f.n limit 1)),
        (select s.n is null from start s)
      into parts, next_cursor, stale;
      if stale then
        raise sqlstate 'PT400' using message = 'Unknown cursor. Fetch again without it.';
      end if;
      item := item || jsonb_build_object('parts', parts);
    end if;
  end if;

  if item is null then
    raise sqlstate 'PT404' using message = 'No item with that id.';
  end if;
  return jsonb_build_object('item', item, 'next_cursor', next_cursor);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

-- Runs as the caller: everything it reads, an AI client may read. Active memories only, never evidence. Each is
-- kept to one line, so none can pose as another.
create function public.get_context(input jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  wanted text := input ->> 'project';
  chosen text;
  -- An estimate, not a count: a token is about four bytes of English and fewer of most other scripts, so three keeps within the budget.
  budget int;
  result text;
begin
  budget := 3 * least(greatest(coalesce((input ->> 'max_tokens')::int, 800), 200), 2000);
  if wanted is not null then
    select p.id into chosen from public.projects p where p.id = wanted or lower(p.name) = lower(wanted)
      order by p.id = wanted desc, p.created_at, p.id limit 1;
    if chosen is null then
      raise sqlstate 'PT400' using message = 'No project with that name or id. Leave project out.';
    end if;
  end if;

  with lines as (
    select regexp_replace('- ' || m.kind || ': ' || m.statement
        || coalesce(' [about ' || nullif(m.about, '') || ']', '')
        || coalesce(' [when ' || nullif(m.applies_when, '') || ']', '')
        || coalesce(' [project ' || p.name || ']', '') || ' (' || m.id || ' v' || m.version || ')',
        '[\s\u0085\u2028\u2029]+', ' ', 'g') as line,
      row_number() over (order by array_position(array['instruction', 'preference', 'decision', 'fact'], m.kind),
        (m.project_id is not distinct from chosen) desc, m.updated_at desc, m.id) as n
    from public.memories m left join public.projects p on p.id = m.project_id
    where m.status = 'active' and (chosen is null or m.project_id is null or m.project_id = chosen)
      -- An inference counts once two separate records support its wording.
      and (m.basis <> 'inferred' or (select count(distinct e.record_id)
        from public.memory_versions c
        join public.memory_versions v on v.memory_id = c.memory_id and v.wording = c.wording
        join public.memory_evidence e on e.memory_id = v.memory_id and e.version = v.version
        join public.parts q on q.id = e.part_id and q.superseded_at is null
        where c.memory_id = m.id and c.version = m.version) >= 2)
  )
  select string_agg(line, E'\n' order by n) into result
    from (select line, n, sum(octet_length(line) + 1) over (order by n) as total from lines) x
    where x.total <= budget;

  return jsonb_build_object('text', coalesce(result, 'Nothing saved yet.'));
exception when data_exception then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

grant execute on function public.fetch(jsonb), public.get_context(jsonb) to authenticated;
