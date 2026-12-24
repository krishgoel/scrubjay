-- Left from the review of memory writes and the routine. Each function is as before but for the lines noted.

-- The source filter counts a quote behind the current wording from any version of it, not only the latest.
create or replace function private.search(input jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
set plan_cache_mode = 'force_custom_plan' set enable_seqscan = off set enable_nestloop = off
as $$
declare
  owner uuid := private.caller(false);
  query tsquery := websearch_to_tsquery('simple', left(input ->> 'query', 200));
  scopes jsonb := coalesce(input -> 'in', '["memory", "notes", "meetings", "conversations"]');
  kinds text[] := array_remove(array[case when scopes ? 'meetings' then 'meeting' end,
    case when scopes ? 'conversations' then 'conversation' end], null);
  wanted text := input ->> 'project';
  project text;
  wanted_source text := input ->> 'source';
  since timestamptz := (input ->> 'since')::timestamptz;
  -- Exclusive. A date includes its whole day.
  before timestamptz := (input ->> 'until')::timestamptz
    + case when length(input ->> 'until') = 10 then interval '1 day' else interval '1 microsecond' end;
  -- The index cannot answer a phrase without rebuilding every candidate's words, which times out. So it
  -- matches the words alone, and the phrase is checked on the 500 only. A negated phrase cannot be loosened
  -- that way without losing results, so it is left to that check too.
  loose tsquery;
  results jsonb;
begin
  select string_agg(case when token[1] like '!(%' then '!'' ''' when token[1] like '<%' then '&' else token[1] end,
      '' order by n)::tsquery into loose
    from regexp_matches(query::text,
      $re$(!\((?:'(?:[^']|'')*'|[^')])*\)|'(?:[^']|'')*'|<(?:-|[0-9]+)>|.)$re$, 'g') with ordinality as t(token, n);

  if wanted is not null then
    select p.id into project from public.projects p
      where p.owner_id = owner and (p.id = wanted or lower(p.name) = lower(wanted))
      order by p.id = wanted desc, p.created_at, p.id limit 1;
    if project is null then
      raise sqlstate 'PT400' using message = 'No project with that name or id. Leave project out to search everything.';
    end if;
  end if;
  -- Only exclusions ('-word') would match nearly every row and could not use an index.
  if query is null or querytree(query) in ('', 'T') then
    return '{"results": []}';
  end if;

  with eligible as (
    select r.id, r.kind, r.origin, r.title, r.url, r.started_at
    from public.records r left join public.sources s on s.id = r.source_id
    where r.owner_id = owner and r.kind = any (kinds)
      and (project is null or r.project_id = project)
      and (wanted_source is null or s.kind = wanted_source)
      and (since is null or r.started_at >= since) and (before is null or r.started_at < before)
  ), matched as materialized (
    -- On its own and materialized so only the search index can answer it: given any other condition, the
    -- planner may prefer another index and rebuild every message's words to test them, which takes seconds.
    -- The owner is checked by the joins to `eligible` below, and nothing else leaves this step.
    select p.id, p.record_id from public.parts p
    where to_tsvector('simple', left(p.text, 100000)) @@ loose and p.superseded_at is null
  ), newest as materialized (
    select p.id, p.record_id, p.text
    from (
      select m.id from matched m join eligible e on e.id = m.record_id
      order by e.origin = 'routine', e.started_at desc, m.id desc limit 500
    ) m join public.parts p on p.id = m.id
  ), best as (
    select distinct on (record_id) record_id, text,
      ts_rank(to_tsvector('simple', left(text, 10000)), query, 1) as rank
    from newest
    where loose = query or to_tsvector('simple', left(text, 100000)) @@ query
    order by record_id, rank desc, id
  ), titled as (
    select r.id as record_id, ts_rank(to_tsvector('simple', r.title), query, 1) as rank
    from public.records r join eligible e on e.id = r.id
    where to_tsvector('simple', r.title) @@ query
  ), hits (id, type, title, at, body, url, score) as (
    select e.id, e.kind, e.title, e.started_at,
      coalesce(b.text, (select p.text from public.parts p where p.record_id = e.id and p.superseded_at is null order by p.position, p.id limit 1),
        e.title),
      case when length(e.url) <= 2000 then e.url end,
      (coalesce(b.rank, 0) + 2 * coalesce(t.rank, 0)) * case when e.origin = 'routine' then 0.3 else 1 end
    from best b full join titled t using (record_id) join eligible e on e.id = record_id
    union all
    select n.id, 'note', n.title, coalesce(n.day, n.updated_at), n.title || ' ' || n.body, null,
      ts_rank(to_tsvector('simple', n.title || ' ' || n.body), query, 1)
    from public.notes n
      left join public.records r on r.id = n.record_id
      left join public.sources s on s.id = coalesce(n.source_id, r.source_id)
    where scopes ? 'notes' and n.owner_id = owner and n.superseded_at is null
      and to_tsvector('simple', n.title || ' ' || n.body) @@ query
      and (project is null or coalesce(n.project_id, r.project_id) = project)
      and (wanted_source is null or s.kind = wanted_source)
      and (since is null or coalesce(n.day, n.updated_at) >= since)
      and (before is null or coalesce(n.day, n.updated_at) < before)
    union all
    -- Active only: a proposed instruction must not reach an AI this way.
    select m.id, 'memory', m.statement, coalesce(m.valid_from, m.updated_at), m.statement, null,
      ts_rank(to_tsvector('simple', m.statement), query, 1)
    from public.memories m
    where scopes ? 'memory' and m.owner_id = owner and m.status = 'active'
      and to_tsvector('simple', m.statement) @@ query
      and (project is null or m.project_id = project)
      and (wanted_source is null or exists (
        select 1 from public.memory_versions c
        join public.memory_versions v on v.memory_id = c.memory_id and v.wording = c.wording
        join public.memory_evidence e on e.memory_id = v.memory_id and e.version = v.version
        join public.records r on r.id = e.record_id join public.sources s on s.id = r.source_id
        where c.memory_id = m.id and c.version = m.version and s.kind = wanted_source))
      and (since is null or coalesce(m.valid_from, m.updated_at) >= since)
      and (before is null or coalesce(m.valid_from, m.updated_at) < before)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'title', title, 'date', at,
      -- core counts 200 as JavaScript does, where a character beyond U+FFFF is two.
      'passage', left(passage, 200 - regexp_count(left(passage, 200), '[\U00010000-\U0010FFFF]')),
      'url', url) order by score desc, at desc, id), '[]')
    into results
  from (select * from hits order by score desc, at desc, id
    limit least(greatest(coalesce((input ->> 'limit')::int, 8), 1), 20)) top,
    ts_headline('simple', left(body, 100000), query, 'StartSel="", StopSel="", MaxWords=30, MinWords=12') passage;

  return jsonb_build_object('results', results);
end;
$$;

-- Quotes of standing words come first, then reports without a quote, then quotes of superseded words. The newest
-- of each kind is always among them: an AI is not shown the last kind, and any quote of a record makes a change to
-- an instruction wait.
create or replace function private.quotes(memory text, at_version int) returns setof public.memory_evidence
language sql stable set search_path = ''
as $$
  with behind as (
    select e.id, case when e.record_id is null then 2
        when exists (select 1 from public.parts p where p.id = e.part_id and p.superseded_at is not null) then 3
        else 1 end as sort
    from public.memory_versions c
    join public.memory_versions v on v.memory_id = c.memory_id and v.wording = c.wording and v.version <= c.version
    join public.memory_evidence e on e.memory_id = v.memory_id and e.version = v.version
    where c.memory_id = memory and c.version = at_version
  ), ranked as (
    select b.id, b.sort, row_number() over (partition by b.sort order by b.id desc) as place from behind b
  )
  select e.* from ranked r join public.memory_evidence e on e.id = r.id
  order by r.place = 1 desc, r.sort, e.id desc limit 20
$$;

-- What an edit clears from a note is kept with the version it was, so undo can bring it back.
alter table public.note_versions add column record_external_id text, add column superseded_at timestamptz;

create function private.keep_note_state() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.note_versions v set record_external_id = old.record_external_id, superseded_at = old.superseded_at
  where v.note_id = old.id and v.version = old.version;
  return null;
end;
$$;
create trigger keep_note_state after update of version on public.notes for each row
  when (new.version > old.version) execute function private.keep_note_state();

-- Restores the two columns above.
create or replace function public.undo_run(run_id text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  answer jsonb;
  item record;
  memory public.memories;
  was public.memory_versions;
  note public.notes;
  note_was public.note_versions;
  before int;
  author text;
  used text[];
  undone int := 0;
  stayed int := 0;
begin
  perform private.lock_writes(owner);
  perform private.hold_imports(owner);
  select d.answer into answer from private.done d where d.owner_id = owner and d.id = undo_run.run_id;
  if answer is not null then
    return answer;
  end if;
  if not exists (select 1 from public.runs r where r.owner_id = owner and r.id = undo_run.run_id) then
    raise sqlstate 'PT404' using message = 'No run with that id.';
  end if;

  -- Read first: undoing deletes notes and quotes.
  select array_agg(x.record_id) into used from (
    select v.record_id from public.note_versions v where v.owner_id = owner and v.run_id = undo_run.run_id
    union select e.record_id from public.memory_versions v
      join public.memory_evidence e on e.memory_id = v.memory_id and e.version = v.version
      where v.owner_id = owner and v.run_id = undo_run.run_id) x
  where x.record_id is not null;

  for item in
    select o.target_type as type, o.target_id as id, max(o.to_version) as last, array_agg(o.to_version) as written
    from public.operations o
    where o.owner_id = owner and o.run_id = undo_run.run_id and o.target_type in ('memory', 'note')
    group by 1, 2
  loop
    before := item.last;
    while before = any (item.written) loop
      before := before - 1;
    end loop;

    if item.type = 'memory' then
      select * into memory from public.memories m where m.owner_id = owner and m.id = item.id for update;
      continue when memory.id is null;
      if memory.version <> item.last then
        stayed := stayed + 1;
        continue;
      end if;
      select * into was from public.memory_versions v
        where v.owner_id = owner and v.memory_id = item.id and v.version = before;
      if was.memory_id is null then
        update public.memories m set status = 'withdrawn', version = m.version + 1, updated_at = now()
        where m.id = item.id returning * into memory;
      else
        -- A version logs who made it, and a support leaves the words whose they were.
        select v.written_by into author from public.memory_versions v
          where v.owner_id = owner and v.memory_id = item.id and v.version <= before
            and not exists (select 1 from public.operations o where o.owner_id = owner and o.target_id = item.id
              and o.to_version = v.version and o.action = 'support')
          order by v.version desc limit 1;
        -- The quotes of the writes being undone go too, or writing the same words again would bring them back.
        delete from public.memory_evidence e
          where e.owner_id = owner and e.memory_id = item.id and e.version > before;
        update public.memories m set kind = was.kind, statement = was.statement, about = was.about,
          project_id = (select p.id from public.projects p where p.owner_id = owner and p.id = was.project_id),
          applies_when = was.applies_when, basis = was.basis, status = was.status, valid_from = was.valid_from,
          written_by = author, version = m.version + 1, updated_at = now()
        where m.id = item.id returning * into memory;
      end if;
      perform private.log_memory(memory, 'undo', item.last, null, null);
    else
      select * into note from public.notes n where n.owner_id = owner and n.id = item.id for update;
      continue when note.id is null;
      if note.version <> item.last then
        stayed := stayed + 1;
        continue;
      end if;
      select * into note_was from public.note_versions v
        where v.owner_id = owner and v.note_id = item.id and v.version = before;
      if note_was.note_id is null then
        delete from public.notes n where n.id = item.id;
      else
        -- A summary needs a record or the name of one it waits for. Older versions kept only the record.
        update public.notes n set title = note_was.title, body = note_was.body,
          record_id = case when n.kind = 'summary' and note_was.record_external_id is null
            then coalesce(note_was.record_id, n.record_id) else note_was.record_id end,
          record_external_id = case when note_was.record_id is null then note_was.record_external_id end,
          superseded_at = note_was.superseded_at,
          project_id = (select p.id from public.projects p
            where p.owner_id = owner and p.id = note_was.project_id),
          written_by = note_was.written_by, version = n.version + 1, updated_at = now()
        where n.id = item.id returning * into note;
        -- The record it waits for may have arrived since: import links only as a record is made.
        update public.notes n set record_id = r.id, record_external_id = null from public.records r
          where n.id = item.id and n.record_id is null and r.owner_id = owner and r.source_id = n.source_id
            and r.external_id = n.record_external_id;
        insert into public.note_versions (owner_id, note_id, version, title, body, written_by)
        values (owner, note.id, note.version, note.title, note.body, note.written_by);
        insert into public.operations (owner_id, actor, action, target_type, target_id, from_version, to_version)
        values (owner, private.writer(), 'undo', 'note', note.id, item.last, note.version);
      end if;
    end if;
    update public.operations o set undone_at = now()
      where o.owner_id = owner and o.run_id = undo_run.run_id and o.target_id = item.id;
    undone := undone + 1;
  end loop;

  -- A record a later run was handed is that run's to decide.
  for item in
    select o.id as operation, r.id, r.run_id = o.run_id as held
    from public.operations o join public.records r on r.id = o.target_id and r.owner_id = o.owner_id
    where o.owner_id = owner and o.run_id = undo_run.run_id and o.action = 'skip'
      and r.id <> all (coalesce(used, '{}'))
  loop
    -- One with no run has a new message, and waits already.
    if item.held is false then
      stayed := stayed + 1;
      continue;
    end if;
    update public.records r set processed_at = null, run_id = null where r.id = item.id;
    update public.operations o set undone_at = now() where o.id = item.operation;
    undone := undone + 1;
  end loop;

  update public.runs r set status = 'undone', batch = null, finished_at = coalesce(r.finished_at, now())
    where r.id = undo_run.run_id;
  answer := jsonb_build_object('run_id', undo_run.run_id, 'undone', undone, 'left', stayed);
  insert into private.done (owner_id, id, answer) values (owner, undo_run.run_id, answer);
  return answer;
end;
$$;

-- Says how many did not fit, and fills the room with shorter ones.
create or replace function public.get_context(input jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  wanted text := input ->> 'project';
  chosen text;
  -- An estimate, not a count: a token is about four bytes of English and fewer of most other scripts, so three keeps within the budget.
  budget int;
  result text;
  every text[];
  kept text[] := '{}';
  line text;
  used int := 0;
  missing int;
begin
  budget := 3 * least(greatest(coalesce((input ->> 'max_tokens')::int, 800), 200), 2000);
  if wanted is not null then
    select p.id into chosen from public.projects p where p.id = wanted or lower(p.name) = lower(wanted)
      order by p.id = wanted desc, p.created_at, p.id limit 1;
    if chosen is null then
      raise sqlstate 'PT400' using message = 'No project with that name or id. Leave project out.';
    end if;
  end if;

  select array_agg(x.line order by x.n) into every from (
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
  ) x;

  -- Room is kept for the closing line only when something will be left out. One too long to fit does not stop
  -- the shorter ones after it.
  if (select sum(octet_length(l) + 1) from unnest(every) l) > budget then
    budget := budget - 100;
  end if;
  foreach line in array coalesce(every, '{}') loop
    if used + octet_length(line) + 1 <= budget then
      kept := kept || line;
      used := used + octet_length(line) + 1;
    end if;
  end loop;
  missing := cardinality(coalesce(every, '{}')) - cardinality(kept);
  if missing > 0 then
    kept := kept || format('(%s%s did not fit. Ask with a higher max_tokens, or use search.)', missing,
      case when cardinality(kept) > 0 then ' more' end);
  end if;
  result := nullif(array_to_string(kept, E'\n'), '');

  return jsonb_build_object('text', coalesce(result, 'Nothing saved yet.'));
exception when data_exception then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;
