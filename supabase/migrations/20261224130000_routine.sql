-- core's `get_pending` and `submit_run`, and what makes a record pending.
--
-- A record is pending while processed_at is null. The first import brings years of history, so a record that
-- happened before its source first delivered anything arrives already processed. After that, only a new record
-- or a new message makes one pending. run_id names the run it was last offered to.
alter table public.records
  add column run_id text,
  add foreign key (run_id, owner_id) references public.runs (id, owner_id);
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
  update public.records r set processed_at = null, run_id = null
  where r.id in (
    select n.record_id from added n join public.records x on x.id = n.record_id
    where n.said_at >= (select min(f.created_at) from public.records f where f.source_id = x.source_id)
      or (n.said_at is null and x.created_at < now() and (x.kind = 'conversation'
        or x.started_at >= (select min(f.created_at) from public.records f where f.source_id = x.source_id))));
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
  -- Asking again with nothing changed adds no rows. A different batch is a new run: an earlier chat of the
  -- same client may still submit the old one, and must not mark what it never saw.
  select r.id into run from public.runs r
    where r.owner_id = owner and r.actor = private.writer()
      and r.status = case when total = 0 then 'done' else 'open' end
      and (total = 0 or ids = array(select x.id from public.records x
        where x.owner_id = owner and x.run_id = r.id order by x.started_at, x.id))
    order by r.started_at desc, r.id limit 1;
  if run is null then
    insert into public.runs (owner_id, actor, status)
      values (owner, private.writer(), case when total = 0 then 'done' else 'open' end)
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

-- One operation or note of a run. A refusal is an answer, not an error, so the others still save.
create function private.run_item(owner uuid, run text, item jsonb, is_note boolean) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  answer jsonb;
  note public.notes;
begin
  if is_note then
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
    answer := private.remember(owner, item, 'routine', run);
    if answer ->> 'result' = 'similar_exists' then
      return jsonb_build_object('status', 'rejected', 'reason', 'Similar memories exist: '
        || (select string_agg(m ->> 'id', ', ') from jsonb_array_elements(answer -> 'matches') m)
        || '. Use revise_memory, or list them in distinct_from.');
    elsif answer ->> 'result' = 'already_known' then
      -- Meeting it again is more support for it.
      answer := private.revise_memory(owner, jsonb_build_object('id', answer ->> 'id',
        'version', answer -> 'version', 'action', 'support', 'evidence', item -> 'evidence'), 'routine', run);
    end if;
  elsif item ->> 'op' = 'revise_memory' then
    answer := private.revise_memory(owner, item, 'routine', run);
    if answer ->> 'result' = 'conflict' then
      return jsonb_build_object('status', 'rejected',
        'reason', 'That memory changed. Its version is now ' || (answer #>> '{current,version}') || '.');
    end if;
  else
    return jsonb_build_object('status', 'rejected', 'reason', 'op must be remember or revise_memory.');
  end if;
  return jsonb_build_object('status', 'accepted', 'id', answer ->> 'id', 'version', answer -> 'version');
exception
  when sqlstate 'PT400' or sqlstate 'PT404' or sqlstate 'PT409' then
    return jsonb_build_object('status', 'rejected', 'reason', sqlerrm);
  when data_exception or integrity_constraint_violation or program_limit_exceeded then
    return jsonb_build_object('status', 'rejected', 'reason', 'Check the arguments against the tool''s input schema.');
end;
$$;

create function public.submit_run(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.client();
  run text := input ->> 'run_id';
  item jsonb;
  operations jsonb := '[]';
  notes jsonb := '[]';
begin
  perform private.lock_writes(owner);
  perform private.hold_imports(owner);
  if not exists (select 1 from public.runs r
    where r.owner_id = owner and r.id = run and r.actor = private.writer() and r.status = 'open') then
    raise sqlstate 'PT404' using message = 'No open run with that id. Call get_pending.';
  end if;
  if jsonb_array_length(coalesce(input -> 'operations', '[]')) > 50
    or jsonb_array_length(coalesce(input -> 'notes', '[]')) > 20 then
    raise sqlstate 'PT400' using message = 'At most 50 operations and 20 notes.';
  end if;

  for item in select value from jsonb_array_elements(coalesce(input -> 'operations', '[]')) loop
    operations := operations || private.run_item(owner, run, item, false);
  end loop;
  for item in select value from jsonb_array_elements(coalesce(input -> 'notes', '[]')) loop
    notes := notes || private.run_item(owner, run, item, true);
  end loop;

  if (input ->> 'done')::boolean then
    -- A record that gained a message since get_pending no longer names this run, so it stays pending.
    update public.records r set processed_at = now() where r.owner_id = owner and r.run_id = run;
    update public.runs r set status = 'done', finished_at = now() where r.id = run;
  end if;
  return jsonb_build_object('operations', operations, 'notes', notes);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

grant execute on function public.get_pending(jsonb), public.submit_run(jsonb) to authenticated;
