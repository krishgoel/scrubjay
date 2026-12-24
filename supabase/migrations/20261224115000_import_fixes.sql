-- Fixes to imports: who said a message survives a cut-off copy, cut-off copies are recognised however they end,
-- blank note bodies and repeated records settle, and an empty recording can be renamed.

-- A message as compared, never as stored: one kind of line ending, no spaces or ellipses at either end and no
-- trailing dots.
create function private.comparable(message text) returns text
language sql immutable set search_path = ''
as $$
  select btrim(rtrim(replace(replace(message, E'\r\n', E'\n'), E'\r', E'\n'), E' \t\n.…' || chr(160)),
    E' \t\n…' || chr(160))
$$;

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

  -- A record listed twice is one record, or each listing would undo the last on every run: its messages together,
  -- its earliest start and latest end, and for the rest the last value that says something.
  if (select count(*) <> count(distinct r ->> 'externalId') from jsonb_array_elements(records) r) then
    with listed as (
      select value as record, ordinality as n, value ->> 'externalId' as id
      from jsonb_array_elements(records) with ordinality
    )
    select jsonb_agg(
      (select jsonb_object_agg(e.key, e.value order by l.n) from listed l, jsonb_each(l.record) e
        where l.id = g.id and e.value not in ('null', '""'))
      || jsonb_build_object(
        'parts', (select coalesce(jsonb_agg(p.value order by l.n, p.ordinality), '[]')
          from listed l, jsonb_array_elements(l.record -> 'parts') with ordinality p where l.id = g.id),
        'participants', (select coalesce(jsonb_agg(p), '[]')
          from listed l, jsonb_array_elements(coalesce(l.record -> 'participants', '[]')) p where l.id = g.id),
        'startedAt', (select min((l.record ->> 'startedAt')::timestamptz) from listed l where l.id = g.id),
        'endedAt', (select max((l.record ->> 'endedAt')::timestamptz) from listed l where l.id = g.id))
      order by g.first)
    into records
    from (select id, min(n) as first from listed group by id) g;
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
      or ((whole or (last_position = -1 and jsonb_array_length(item -> 'parts') = 0))
        and (item ->> 'startedAt')::timestamptz = stored.started_at)) then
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

    -- Copies of one message in a batch are one only if they have one role and each is the beginning of the longest.
    if exists (
      select 1 from (
        select private.comparable(p ->> 'text') as text,
          first_value(private.comparable(p ->> 'text')) over (partition by p ->> 'externalId'
            order by length(private.comparable(p ->> 'text')) desc nulls last) as longest,
          min(p ->> 'role') over (partition by p ->> 'externalId') as first_role,
          max(p ->> 'role') over (partition by p ->> 'externalId') as last_role
        from jsonb_array_elements(coalesce(held, item -> 'parts')) p) c
      where not starts_with(c.longest, c.text) or c.first_role <> c.last_role) then
      raise sqlstate 'PT400' using message = 'A record holds two different messages with one id.';
    end if;

    with incoming as (
      select p.value ->> 'externalId' as external_id,
        row_number() over (order by min(p.ordinality)) - 1 as batch_position,
        (array_agg(p.value ->> 'role' order by p.ordinality desc))[1] as role,
        (array_agg(p.value ->> 'speaker' order by length(private.comparable(p.value ->> 'text')) desc nulls last,
          (p.value ->> 'speaker' <> '') desc nulls last, p.ordinality desc))[1] as speaker,
        (array_agg((p.value ->> 'saidAt')::timestamptz
          order by p.value ->> 'saidAt' is null, p.ordinality desc))[1] as said_at,
        (array_agg(p.value ->> 'text'
          order by length(private.comparable(p.value ->> 'text')) desc nulls last, p.ordinality desc))[1] as text
      from jsonb_array_elements(coalesce(held, item -> 'parts')) with ordinality p
      group by 1
    ), matched as (
      -- A cut-off copy, blank included, changes neither the words nor who said them: parts keep no history.
      select i.external_id, i.batch_position, case when c.cut then p.role else i.role end as role,
        case when c.cut then p.speaker when i.role <> p.role then i.speaker
          else coalesce(nullif(i.speaker, ''), p.speaker, i.speaker) end as speaker,
        case when c.cut then p.said_at else coalesce(i.said_at, p.said_at) end as said_at,
        case when c.cut then p.text else i.text end as text,
        p.id is null as is_new, p.position as old_position, p.role as old_role, p.speaker as old_speaker,
        p.said_at as old_said_at, p.text as old_text, p.superseded_at as old_superseded_at
      from incoming i left join public.parts p on p.record_id = stored.id and p.external_id = i.external_id
        cross join lateral (select coalesce(i.text <> p.text
          and starts_with(private.comparable(p.text), private.comparable(i.text)), false) as cut) c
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
    next_note.body := coalesce(case when btrim(item ->> 'body', E' \t\r\n' || chr(160)) <> '' then item ->> 'body' end,
      stored_note.body, item ->> 'body', '');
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
