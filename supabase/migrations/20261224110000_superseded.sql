-- A meeting transcribed again arrives as a full new set of parts. What the new set lacks is marked superseded
-- and left out of reads, never deleted. The functions below are the earlier ones with that added; `fetch` and
-- `get_pending`, when they come, leave superseded rows out too.
alter table public.parts add column superseded_at timestamptz;
alter table public.notes add column superseded_at timestamptz;

create or replace function public.import_records(source_kind text, records jsonb default '[]', notes jsonb default '[]')
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  source text;
  item jsonb;
  stored public.records;
  next public.records;
  stored_note public.notes;
  next_note public.notes;
  people text[];
  project text;
  complete boolean; -- the batch holds every part already stored for this record
  whole boolean; -- and there is at least one, so this is a full export rather than a piece
  last_position int;
  meeting boolean; -- the batch holds the whole of a stored meeting
  held jsonb; -- every part the batch holds for it, however many times it is listed
  pages jsonb := '[]'; -- which note pages were written, and for which record
  superseded int;
  added int;
  updated int;
  unchanged int;
  content_changed boolean;
  result text;
  record_results jsonb := '[]';
  note_results jsonb := '[]';
begin
  if jsonb_array_length(records) > 100 or jsonb_array_length(notes) > 100
    or (select sum(jsonb_array_length(r -> 'parts')) from jsonb_array_elements(records) r) >
      -- One meeting cannot be split, since what a batch lacks is superseded.
      (case when jsonb_array_length(records) = 1 and records #>> '{0,kind}' = 'meeting' then 20000 else 2000 end)
    or octet_length(records::text) + octet_length(notes::text) > 8000000 then
    raise sqlstate 'PT400' using message = 'Batch too large: at most 100 records, 100 notes, 2000 parts and 8 MB; one meeting alone may hold 20000 parts.';
  end if;

  insert into public.sources (owner_id, kind) values (owner, source_kind) on conflict (owner_id, kind) do nothing;
  -- One import per source at a time, so two batches cannot both add the same record.
  select s.id into source from public.sources s
    where s.owner_id = owner and s.kind = source_kind for no key update;

  for item in select value from jsonb_array_elements(records) loop
    select * into stored from public.records r where r.source_id = source and r.external_id = item ->> 'externalId';
    select p.id into project from public.projects p
      cross join lateral (
        select max(length(rtrim(f, '/'))) as depth from unnest(p.folders) f
        where f <> '' and starts_with(rtrim(item #>> '{projectHint,folder}', '/') || '/', rtrim(f, '/') || '/')) m
      where p.owner_id = owner and (m.depth is not null or lower(p.name) = lower(item #>> '{projectHint,name}'))
      order by m.depth desc nulls last, p.created_at, p.id limit 1;

    if stored.id is null then
      insert into public.records (owner_id, source_id, external_id, kind, origin, title, project_id, url,
        started_at, ended_at)
      values (owner, source, item ->> 'externalId', item ->> 'kind', coalesce(item ->> 'origin', 'main'),
        coalesce(item ->> 'title', ''), project, item ->> 'url', (item ->> 'startedAt')::timestamptz,
        (item ->> 'endedAt')::timestamptz)
      returning * into stored;
      result := 'added';
      update public.notes n set record_id = stored.id, record_external_id = null
        where n.owner_id = owner and n.source_id = source and n.record_external_id = stored.external_id;
    else
      result := 'unchanged';
    end if;

    -- A meeting is transcribed again as a whole new set of parts, so the batch decides what is current. A
    -- conversation can arrive in halves, so nothing of it is ever superseded.
    meeting := coalesce(item ->> 'kind' = 'meeting' and stored.kind = 'meeting'
      and jsonb_array_length(item -> 'parts') > 0, false);
    held := case when meeting then (
      select jsonb_agg(v.value order by r.ordinality, v.ordinality)
      from jsonb_array_elements(records) with ordinality r,
        jsonb_array_elements(r.value -> 'parts') with ordinality v
      where r.value ->> 'externalId' = stored.external_id) end;

    select not exists (
        select 1 from public.parts p where p.record_id = stored.id and p.external_id not in (
          select v ->> 'externalId' from jsonb_array_elements(item -> 'parts') v)),
      coalesce(max(p.position), -1), count(*) > 0
      into complete, last_position, whole
      from public.parts p where p.record_id = stored.id;
    complete := complete or meeting;
    whole := whole and complete;

    -- One conversation can arrive from two files, so the record is merged, not replaced. To settle when the
    -- files disagree, only a full export (or one that starts earlier) replaces the title, and only a full one
    -- the link; a partial export just fills what is empty.
    next := stored;
    next.kind := item ->> 'kind';
    if stored.origin = 'main' then
      next.origin := coalesce(item ->> 'origin', 'main');
    end if;
    if item ->> 'title' <> '' and (stored.title = '' or (item ->> 'startedAt')::timestamptz < stored.started_at
      or (whole and (item ->> 'startedAt')::timestamptz = stored.started_at)) then
      next.title := item ->> 'title';
    end if;
    next.project_id := coalesce(stored.project_id, project);
    next.url := case when whole then coalesce(item ->> 'url', stored.url)
      else coalesce(stored.url, item ->> 'url') end;
    select coalesce(array_agg(distinct v order by v), '{}') into people
      from jsonb_array_elements_text(coalesce(item -> 'participants', '[]')) v where v <> all (stored.participants);
    next.participants := (stored.participants || people)[1:200];
    next.started_at := least(stored.started_at, (item ->> 'startedAt')::timestamptz);
    next.ended_at := greatest(stored.ended_at, (item ->> 'endedAt')::timestamptz);

    -- Copies of one message in a batch are one only if each is the beginning of the longest, which is kept.
    if exists (
      select 1 from (
        select p ->> 'text' as text, first_value(p ->> 'text') over (partition by p ->> 'externalId'
          order by length(p ->> 'text') desc nulls last) as longest
        from jsonb_array_elements(coalesce(held, item -> 'parts')) p) c
      where not starts_with(c.longest, rtrim(c.text, E' \t\r\n'))) then
      raise sqlstate 'PT400' using message = 'A record holds two different messages with one id.';
    end if;

    with incoming as (
      select p.value ->> 'externalId' as external_id,
        row_number() over (order by max(p.ordinality)) - 1 as batch_position,
        (array_agg(p.value ->> 'role' order by p.ordinality desc))[1] as role,
        (array_agg(p.value ->> 'speaker'
          order by (p.value ->> 'speaker' <> '') desc nulls last, p.ordinality desc))[1] as speaker,
        (array_agg((p.value ->> 'saidAt')::timestamptz
          order by p.value ->> 'saidAt' is null, p.ordinality desc))[1] as said_at,
        (array_agg(p.value ->> 'text' order by length(p.value ->> 'text') desc nulls last, p.ordinality desc))[1] as text
      from jsonb_array_elements(coalesce(held, item -> 'parts')) with ordinality p
      group by 1
    ), matched as (
      select i.external_id, i.batch_position, i.role, coalesce(nullif(i.speaker, ''), p.speaker, i.speaker) as speaker,
        coalesce(i.said_at, p.said_at) as said_at,
        -- A cut-off copy, blank or empty included, never replaces the whole message: parts keep no history.
        case when starts_with(p.text, rtrim(i.text, E' \t\r\n')) then p.text else i.text end as text,
        p.id is null as is_new, p.position as old_position, p.role as old_role, p.speaker as old_speaker,
        p.said_at as old_said_at, p.text as old_text, p.superseded_at as old_superseded_at
      from incoming i left join public.parts p on p.record_id = stored.id and p.external_id = i.external_id
    ), placed as (
      select *, case
        when complete then batch_position
        when is_new then last_position + row_number() over (partition by is_new order by batch_position)
        else old_position end as position
      from matched
    ), diff as (
      select *, is_new or old_superseded_at is not null or (role, speaker, said_at, text) is distinct from (old_role, old_speaker, old_said_at, old_text)
        as content, position is distinct from old_position as moved
      from placed
    ), written as (
      -- An upsert, so a changed part keeps its id and the evidence that quotes it.
      insert into public.parts (owner_id, record_id, external_id, position, role, speaker, said_at, text)
      select owner, stored.id, external_id, position, role, speaker, said_at, text from diff where content or moved
      on conflict (record_id, external_id) do update set position = excluded.position, role = excluded.role,
        speaker = excluded.speaker, said_at = excluded.said_at, text = excluded.text, superseded_at = null
    )
    select count(*) filter (where is_new), count(*) filter (where not is_new and (content or moved)),
      count(*) filter (where not (content or moved)), coalesce(bool_or(content), false)
    into added, updated, unchanged, content_changed from diff;

    -- Marked, never deleted: memories keep their quotes.
    superseded := 0;
    if meeting then
      update public.parts p set superseded_at = now()
        where p.record_id = stored.id and p.superseded_at is null
          and p.external_id not in (select h ->> 'externalId' from jsonb_array_elements(held) h);
      get diagnostics superseded = row_count;
      content_changed := content_changed or superseded > 0;
    end if;

    if next is distinct from stored or added + updated + superseded > 0 then
      update public.records r set kind = next.kind, origin = next.origin, title = next.title,
        project_id = next.project_id, url = next.url, participants = next.participants, started_at = next.started_at,
        ended_at = next.ended_at, updated_at = now(),
        content_changed_at = case when content_changed then now() else r.content_changed_at end
      where r.id = stored.id;
      if result = 'unchanged' then
        result := 'updated';
      end if;
    end if;

    record_results := record_results || jsonb_build_object('externalId', stored.external_id, 'id', stored.id,
      'result', result, 'parts', jsonb_build_object('added', added, 'updated', updated, 'unchanged', unchanged,
        'superseded', superseded));
  end loop;

  -- Imported notes are written by 'import'. Once anyone else has written one, the source no longer changes it.
  -- The last copy of a repeated note counts. The row is locked so an edit cannot commit between read and write.
  for item in
    select latest.value from (
      select distinct on (n.value ->> 'externalId') n.value, n.ordinality
      from jsonb_array_elements(notes) with ordinality n
      order by n.value ->> 'externalId', n.ordinality desc
    ) latest order by latest.ordinality
  loop
    select * into stored_note from public.notes n
      where n.source_id = source and n.external_id = item ->> 'externalId' for update;
    next_note := stored_note;
    next_note.superseded_at := null;
    next_note.title := item ->> 'title';
    next_note.body := coalesce(nullif(item ->> 'body', ''), stored_note.body, '');
    select coalesce((select r.id from public.records r
      where r.source_id = source and r.external_id = item ->> 'recordExternalId'), stored_note.record_id)
      into next_note.record_id;
    next_note.record_external_id :=
      case when next_note.record_id is null
        then coalesce(item ->> 'recordExternalId', stored_note.record_external_id) end;
    next_note.kind := item ->> 'kind';

    if stored_note.id is null then
      insert into public.notes (owner_id, kind, title, body, record_id, record_external_id, source_id, external_id,
        written_by, created_at, updated_at)
      values (owner, next_note.kind, next_note.title, next_note.body, next_note.record_id,
        next_note.record_external_id, source, item ->> 'externalId', 'import', (item ->> 'writtenAt')::timestamptz, (item ->> 'writtenAt')::timestamptz)
      returning * into next_note;
      result := 'added';
    elsif stored_note.written_by <> 'import' then
      result := 'kept';
    elsif next_note is distinct from stored_note then
      update public.notes n set kind = next_note.kind, title = next_note.title, body = next_note.body,
        record_id = next_note.record_id, record_external_id = next_note.record_external_id, superseded_at = null, version = n.version + 1, updated_at = now()
      where n.id = stored_note.id
      returning * into next_note;
      result := 'updated';
    else
      result := 'unchanged';
    end if;

    if result in ('added', 'updated') then
      insert into public.note_versions (owner_id, note_id, version, title, body, written_by)
      values (owner, next_note.id, next_note.version, next_note.title, next_note.body, 'import');
    end if;
    pages := pages || jsonb_build_object('record', next_note.record_id,
      'name', regexp_replace(item ->> 'externalId', ':[0-9]+$', ''),
      'page', coalesce(substring(item ->> 'externalId' from ':([0-9]+)$')::numeric, 1));
    note_results := note_results || jsonb_build_object('externalId', item ->> 'externalId',
      'id', coalesce(stored_note.id, next_note.id), 'result', result);
  end loop;

  -- A meeting's long notes are numbered pages: `id`, `id:2`, `id:3`. A batch holds every page there is, so
  -- later ones are superseded, unless the owner or an AI has edited them.
  update public.notes n set superseded_at = now()
  from (
    select w ->> 'record' as record_id, w ->> 'name' as name, max((w ->> 'page')::numeric) as last_page
    from jsonb_array_elements(pages) w group by 1, 2
  ) b, public.records r
  where r.owner_id = owner and r.id = b.record_id and r.kind = 'meeting'
    and n.owner_id = owner and n.source_id = source and n.record_id = r.id
    and n.written_by = 'import' and n.superseded_at is null
    and regexp_replace(n.external_id, ':[0-9]+$', '') = b.name
    and coalesce(substring(n.external_id from ':([0-9]+)$')::numeric, 1) > b.last_page;

  return jsonb_build_object('records', record_results, 'notes', note_results);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400'
    using message = 'A record or note in this batch is invalid. Send them one at a time to find it.';
end;
$$;

-- For a meeting, send every current part even when its hash matches: what a batch lacks is superseded.
create or replace function public.import_state(source_kind text, external_ids text[]) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('externalId', r.external_id, 'id', r.id, 'parts', (
    select coalesce(jsonb_object_agg(p.external_id, encode(p.content_hash, 'hex')), '{}')
    from public.parts p where p.record_id = r.id and p.superseded_at is null))), '[]')
  from public.sources s join public.records r on r.source_id = s.id
  where s.kind = source_kind and r.external_id = any (external_ids)
$$;

create or replace function public.search(input jsonb) returns jsonb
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
        select 1 from public.memory_evidence v
        join public.records r on r.id = v.record_id join public.sources s on s.id = r.source_id
        where v.memory_id = m.id and v.version = m.version and s.kind = wanted_source))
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
