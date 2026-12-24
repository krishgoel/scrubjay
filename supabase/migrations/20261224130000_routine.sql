-- core's `get_pending` and `submit_run`, and what makes a record pending.
--
-- A record is pending while processed_at is null. The first import brings years of history, so a record that
-- happened before its source first delivered anything arrives already processed. After that, only a new record
-- or a new message makes one pending. run_id names the run it was last offered to.
alter table public.records
  add column run_id text,
  add foreign key (run_id, owner_id) references public.runs (id, owner_id);
-- The records a run was handed, so the same batch asked for again gets the same run.
alter table public.runs add column batch text[];
-- A record the routine read and skipped is logged like a write, so the owner sees it and undo can reopen it.
alter table public.operations
  drop constraint operations_target_type_check,
  alter column to_version drop not null,
  add constraint operations_target_type_check check (target_type in ('note', 'memory', 'record')),
  add constraint operations_to_version_check check (to_version is not null or target_type = 'record');
create index records_source_created_idx on public.records (source_id, created_at);
-- Anything imported before this is history.
update public.records set processed_at = now() where processed_at is null;

create function private.mark_history() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.started_at < coalesce(
    (select min(r.created_at) from public.records r where r.source_id = new.source_id), now()) then
    new.processed_at := now();
  end if;
  return new;
end;
$$;
create trigger mark_history before insert on public.records
  for each row execute function private.mark_history();

-- A message said since the source first delivered anything reopens its record, one that began long ago
-- included. An older message is history however late it arrives: a long record comes in batches. A message
-- with no time reopens a record only if the record was there already, and a meeting only if it began since
-- that first delivery: transcribing an old one again brings new lines but nothing new that was said.
create function private.reopen_records() returns trigger
language plpgsql set search_path = ''
as $$
begin
  with reopened as (
    update public.records r set processed_at = null, run_id = null
    where r.id in (
      select n.record_id from added n join public.records x on x.id = n.record_id
      where n.said_at >= (select min(f.created_at) from public.records f where f.source_id = x.source_id)
        or (n.said_at is null and x.created_at < now() and (x.kind = 'conversation'
          or x.started_at >= (select min(f.created_at) from public.records f where f.source_id = x.source_id))))
    returning r.id, r.owner_id
  )
  -- A run that was handed one of these must not be handed out again: its chat read the older words.
  update public.runs u set batch = null from reopened x
    where u.owner_id = x.owner_id and u.status = 'open' and x.id = any (u.batch);
  return null;
end;
$$;
create trigger reopen_records after insert on public.parts referencing new table as added
  for each statement execute function private.reopen_records();

-- Runs are how an AI client does the routine.
create function private.client() returns uuid
language plpgsql stable set search_path = ''
as $$
begin
  if not private.is_ai_client() then
    raise sqlstate 'PT403' using message = 'Only an AI client can run the routine.';
  end if;
  return private.caller(false);
end;
$$;

-- Waits for imports under way and holds off new ones, by the lock each takes on its source before anything
-- else. So a run's records cannot change while it is handed out or closed, and the two cannot deadlock.
create function private.hold_imports(owner uuid) returns void
language sql set search_path = ''
as $$ select 1 from public.sources s where s.owner_id = owner order by s.id for no key update $$;

create function public.get_pending(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.client();
  run text;
  ids text[];
  total bigint;
  records jsonb;
  related jsonb;
begin
  perform private.lock_writes(owner);
  perform private.hold_imports(owner);
  select (array_agg(r.id order by r.started_at, r.id))[1:least(greatest(coalesce((input ->> 'limit')::int, 10), 1), 20)],
      count(*)
    into ids, total
    from public.records r
    where r.owner_id = owner and r.processed_at is null and r.origin <> 'routine'
      and exists (select 1 from public.parts p where p.record_id = r.id and p.superseded_at is null);
  ids := coalesce(ids, '{}');
  -- A batch asked for before gets its run again, so asking in turns for different sizes adds no rows without
  -- end. A different batch is a different run: an earlier chat of the same client may still submit the old one.
  select r.id into run from public.runs r
    where r.owner_id = owner and r.actor = private.writer()
      and r.status = case when total = 0 then 'done' else 'open' end and r.batch = ids
    order by r.started_at desc, r.id limit 1;
  if run is null then
    insert into public.runs (owner_id, actor, status, batch)
      values (owner, private.writer(), case when total = 0 then 'done' else 'open' end, ids)
      returning id into run;
  end if;
  update public.records r set run_id = run where r.owner_id = owner and r.id = any (ids);

  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'source', s.kind, 'kind', r.kind, 'origin', r.origin,
      'title', r.title, 'project_id', r.project_id, 'url', case when length(r.url) <= 2000 then r.url end,
      'participants', to_jsonb(r.participants[1:50]), 'started_at', r.started_at, 'ended_at', r.ended_at,
      'chars', (select coalesce(sum(char_length(p.text)), 0) from public.parts p
        where p.record_id = r.id and p.superseded_at is null)) order by r.started_at, r.id), '[]')
    into records
    from public.records r join public.sources s on s.id = r.source_id
    where r.owner_id = owner and r.id = any (ids);

  -- Active memories at least half of whose words these records use.
  with said as (
    select distinct w from public.parts p
    cross join lateral unnest(tsvector_to_array(to_tsvector('simple', left(p.text, 100000)))) w
    where p.owner_id = owner and p.record_id = any (ids) and p.superseded_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'version', x.version, 'statement', x.statement)), '[]')
    into related
    from (
      select m.id, m.version, m.statement from public.memories m
      cross join lateral (
        select count(said.w)::numeric / greatest(count(*), 1) as share
        from unnest(private.words(m.statement)) u(w) left join said on said.w = u.w) c
      where m.owner_id = owner and m.status = 'active' and c.share >= 0.5
      order by c.share desc, m.updated_at desc limit 30
    ) x;

  return jsonb_build_object('run_id', run, 'records', records, 'related_memories', related,
    'remaining', total - cardinality(ids));
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

-- Whether this run has already put every one of these quotes behind the memory's current wording, so sending
-- them again adds none.
create function private.supported(owner uuid, run text, memory text, evidence jsonb) returns boolean
language sql stable set search_path = ''
as $$
  select not exists (
    select 1 from jsonb_array_elements(evidence) e where not exists (
      select 1 from public.memory_versions v
      join public.memory_evidence x on x.memory_id = v.memory_id and x.version = v.version
      join public.memories m on m.id = v.memory_id
      join public.memory_versions c on c.memory_id = m.id and c.version = m.version and c.wording = v.wording
      where v.owner_id = owner and v.memory_id = memory and v.run_id = run and x.record_id = e ->> 'record_id'
        and 'part_' || x.part_id = e ->> 'part_id' and x.quote = e ->> 'quote'))
$$;

-- One operation or note of a run. A refusal is an answer, not an error, so the others still save.
create function private.run_item(owner uuid, run text, item jsonb, is_note boolean, good jsonb) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  answer jsonb;
  note public.notes;
begin
  if is_note then
    -- The same note sent again by this run, new or an edit of its summary, is the one it already wrote.
    if item ->> 'id' is null then
      select jsonb_build_object('status', 'accepted', 'id', n.id, 'version', n.version) into answer
        from public.note_versions v join public.notes n on n.id = v.note_id
        where v.owner_id = owner and v.run_id = run and n.kind = item ->> 'kind'
          and v.title = item ->> 'title' and v.body = item ->> 'body'
          and v.record_id is not distinct from item ->> 'record_id' and n.day is not distinct from (item ->> 'day')::date
          -- An edited summary keeps its project when none is given.
          and v.project_id is not distinct from coalesce(private.project_id(owner, item ->> 'project'),
            case when n.kind = 'summary' then v.project_id end)
        limit 1;
      if answer is not null then
        return answer;
      end if;
    end if;
    -- A record that grew is summarised again: that edits the routine's earlier summary.
    if item ->> 'kind' = 'summary' and item ->> 'id' is null then
      select * into note from public.notes n
        where n.owner_id = owner and n.record_id = item ->> 'record_id' and n.kind = 'summary'
          and n.written_by = 'routine'
        order by n.updated_at desc limit 1;
      if note.id is not null then
        -- Only a run that still holds the record may replace it. Another may have saved a newer one since.
        if not exists (select 1 from public.records r where r.owner_id = owner and r.id = note.record_id
          and r.run_id = run) then
          return jsonb_build_object('status', 'rejected',
            'reason', 'That record changed or was offered again after this run read it. Call get_pending.');
        end if;
        item := item || jsonb_build_object('id', note.id, 'version', note.version);
      end if;
    end if;
    answer := private.write_note(owner, item, 'routine', run);
  elsif coalesce(jsonb_array_length(item -> 'evidence'), 0) = 0
    and (item ->> 'op' = 'remember' or item ->> 'action' in ('replace', 'support')) then
    return jsonb_build_object('status', 'rejected', 'reason', 'Add evidence: record_id, part_id and exact words.');
  elsif item ->> 'op' = 'remember' then
    answer := private.remember(owner, item, 'routine', run, good);
    if answer ->> 'result' = 'similar_exists' then
      return jsonb_build_object('status', 'rejected', 'reason', 'Similar memories exist: '
        || (select string_agg(m ->> 'id', ', ') from jsonb_array_elements(answer -> 'matches') m)
        || '. Use revise_memory, or list them in distinct_from.');
    elsif answer ->> 'result' = 'already_known' then
      -- Meeting it again is more support for it.
      if not private.supported(owner, run, answer ->> 'id', item -> 'evidence') then
        answer := private.revise_memory(owner, jsonb_build_object('id', answer ->> 'id',
          'version', answer -> 'version', 'action', 'support', 'evidence', item -> 'evidence'), 'routine', run, good);
      end if;
    end if;
  elsif item ->> 'op' = 'revise_memory' then
    if item ->> 'action' = 'support' and private.supported(owner, run, item ->> 'id', item -> 'evidence') then
      return (select jsonb_build_object('status', 'accepted', 'id', m.id, 'version', m.version)
        from public.memories m where m.owner_id = owner and m.id = item ->> 'id');
    end if;
    answer := private.revise_memory(owner, item, 'routine', run, good);
    if answer ->> 'result' = 'conflict' then
      return jsonb_build_object('status', 'rejected',
        'reason', 'That memory changed. Its version is now ' || (answer #>> '{current,version}') || '.');
    end if;
  else
    return jsonb_build_object('status', 'rejected', 'reason', 'op must be remember or revise_memory.');
  end if;
  return jsonb_build_object('status', 'accepted', 'id', answer ->> 'id', 'version', answer -> 'version');
exception
  when sqlstate 'PT400' or sqlstate 'PT403' or sqlstate 'PT404' or sqlstate 'PT409' then
    return jsonb_build_object('status', 'rejected', 'reason', sqlerrm);
  when data_exception or integrity_constraint_violation or program_limit_exceeded then
    return jsonb_build_object('status', 'rejected', 'reason', 'Check the arguments against the tool''s input schema.');
end;
$$;

-- A record is done once something accepted rests on it, a note about it or a quote from it, or the run says it
-- holds nothing. The rest of the batch stays pending, so an empty run or another AI's cannot empty the queue.
create function public.submit_run(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.client();
  run text := input ->> 'run_id';
  item jsonb;
  answer jsonb;
  good jsonb;
  used text[] := '{}';
  operations jsonb := '[]';
  notes jsonb := '[]';
begin
  if jsonb_array_length(coalesce(input -> 'operations', '[]')) > 50
    or jsonb_array_length(coalesce(input -> 'notes', '[]')) > 20
    or jsonb_array_length(coalesce(input -> 'skipped', '[]')) > 20 then
    raise sqlstate 'PT400' using message = 'At most 50 operations, 20 notes and 20 skipped records.';
  end if;
  -- Every quote is checked before anything is locked.
  good := private.verified(owner, (select jsonb_agg(e)
    from jsonb_array_elements(coalesce(input -> 'operations', '[]')) o,
      jsonb_array_elements(case when jsonb_typeof(o -> 'evidence') = 'array' then o -> 'evidence' else '[]' end) e));
  perform private.lock_writes(owner);
  perform private.hold_imports(owner);
  if not exists (select 1 from public.runs r
    where r.owner_id = owner and r.id = run and r.actor = private.writer() and r.status = 'open') then
    raise sqlstate 'PT404' using message = 'No open run with that id. Call get_pending.';
  end if;

  for item in select value from jsonb_array_elements(coalesce(input -> 'operations', '[]')) loop
    answer := private.run_item(owner, run, item, false, good);
    operations := operations || answer;
    if answer ->> 'status' = 'accepted' then
      used := used || array(select e ->> 'record_id' from jsonb_array_elements(
        case when jsonb_typeof(item -> 'evidence') = 'array' then item -> 'evidence' else '[]' end) e);
    end if;
  end loop;
  for item in select value from jsonb_array_elements(coalesce(input -> 'notes', '[]')) loop
    answer := private.run_item(owner, run, item, true, good);
    notes := notes || answer;
    if answer ->> 'status' = 'accepted' then
      used := used || (select n.record_id from public.notes n where n.owner_id = owner and n.id = answer ->> 'id');
    end if;
  end loop;

  insert into public.operations (owner_id, run_id, actor, action, target_type, target_id)
  select owner, run, private.writer(), 'skip', 'record', r.id from public.records r
  where r.owner_id = owner and r.run_id = run and coalesce(input -> 'skipped', '[]') ? r.id
    and not exists (select 1 from public.operations o
      where o.owner_id = owner and o.run_id = run and o.action = 'skip' and o.target_id = r.id);

  if (input ->> 'done')::boolean then
    -- A record that gained a message since get_pending no longer names this run, so it stays pending.
    update public.records r set processed_at = now() where r.owner_id = owner and r.run_id = run and r.id in (
      select unnest(used)
      union select v.record_id from public.note_versions v where v.owner_id = owner and v.run_id = run
      union select e.record_id from public.memory_versions v
        join public.memory_evidence e on e.memory_id = v.memory_id and e.version = v.version
        where v.owner_id = owner and v.run_id = run
      union select o.target_id from public.operations o
        where o.owner_id = owner and o.run_id = run and o.action = 'skip');
    update public.runs r set status = 'done', finished_at = now() where r.id = run;
  end if;
  return jsonb_build_object('operations', operations, 'notes', notes);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

grant execute on function public.get_pending(jsonb), public.submit_run(jsonb) to authenticated;
