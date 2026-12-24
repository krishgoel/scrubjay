-- The app's `forget_memory` and `undo_run`. Both bypass row level security, so every row they reach starts
-- from a filter on the owner. Approving a proposal is already `approve_memory`.

-- What was answered, so that asking again after a lost answer gets the same one. Ids and counts, never text.
create table private.done (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id text not null,
  answer jsonb not null,
  primary key (owner_id, id)
);
alter table private.done enable row level security;
alter table private.done force row level security;

-- Import links a waiting note to its record without a new version, so its earlier versions get the link too: undo
-- would otherwise take it away. A write that links a note is a new version.
create function private.link_note_versions() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.note_versions v set record_id = new.record_id where v.note_id = new.id and v.record_id is null;
  return null;
end;
$$;
create trigger link_note_versions after update of record_id on public.notes for each row
  when (old.record_id is null and new.record_id is not null and new.version = old.version)
  execute function private.link_note_versions();
-- Links import made before this.
update public.note_versions v set record_id = n.record_id from public.notes n
  where n.id = v.note_id and v.record_id is null and n.source_id is not null
    and not exists (select 1 from public.note_versions r where r.note_id = n.id and r.run_id is not null);

-- Deletes the memory, its history, its evidence and its log. What it replaced, all the way back, is its history
-- and goes too, unless another approved memory replaces that as well. So do the changes to any of these that
-- were not approved as new words, which repeat theirs. One approved in the memory's place stays.
create function public.forget_memory(memory_id text, version int) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  stored public.memories;
  answer jsonb;
  gone text[];
begin
  perform private.lock_writes(owner);
  select d.answer into answer from private.done d where d.owner_id = owner and d.id = forget_memory.memory_id;
  if answer is not null then
    return answer;
  end if;
  select * into stored from public.memories m where m.owner_id = owner and m.id = forget_memory.memory_id
    for update;
  if stored.id is null then
    raise sqlstate 'PT404' using message = 'No memory with that id.';
  end if;
  if stored.version is distinct from forget_memory.version then
    raise sqlstate 'PT409' using message = 'That memory has changed.';
  end if;
  -- A link counts once approved: a proposal never takes what it wanted to change with it.
  with recursive chain (id) as (
    select stored.id
    union
    select o.id from chain c
      join public.memories m on m.id = c.id
      join public.memories o on o.id = m.replaces and o.owner_id = owner and o.status = 'replaced'
    where exists (select 1 from public.operations a
        where a.owner_id = owner and a.target_id = m.id and a.action = 'approve')
      and not exists (select 1 from public.memories x
        join public.operations a on a.owner_id = x.owner_id and a.target_id = x.id and a.action = 'approve'
        where x.owner_id = owner and x.replaces = o.id and x.id <> m.id)
  )
  select array_agg(m.id) into gone from public.memories m
    where m.owner_id = owner and (m.id in (select c.id from chain c) or (m.replaces in (select c.id from chain c)
      and not exists (select 1 from public.memory_versions v where v.memory_id = m.id and v.approved)));
  delete from public.operations o where o.owner_id = owner and o.target_type = 'memory' and o.target_id = any (gone);
  delete from public.memories m where m.owner_id = owner and m.id = any (gone);
  answer := jsonb_build_object('id', stored.id);
  insert into private.done (owner_id, id, answer) values (owner, stored.id, answer);
  return answer;
end;
$$;

-- Takes back what a run did to each thing it touched, unless it has changed since: `left` counts those. What
-- is restored is the version before the run's latest unbroken writes, so words the owner wrote between two of
-- them stay. A memory the run added is withdrawn, a note it added is deleted, and a record it skipped waits
-- again. The run's records that it used stay done.
create function public.undo_run(run_id text) returns jsonb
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
        -- A summary keeps a record: one the run gave a waiting summary cannot be taken back.
        update public.notes n set title = note_was.title, body = note_was.body,
          record_id = case when n.kind = 'summary' then coalesce(note_was.record_id, n.record_id) else note_was.record_id end,
          project_id = (select p.id from public.projects p
            where p.owner_id = owner and p.id = note_was.project_id),
          written_by = note_was.written_by, version = n.version + 1, updated_at = now()
        where n.id = item.id returning * into note;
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

grant execute on function public.forget_memory(text, int), public.undo_run(text) to authenticated;
