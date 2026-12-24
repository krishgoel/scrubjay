-- The app's own saves: `save_memory`, `save_note`, `save_project`. Only the owner's app may call them.

-- The answer to each save, so one sent again after a lost answer is not made twice.
create table private.requests (
  owner_id uuid not null references auth.users (id) on delete cascade,
  request_id uuid not null,
  answer jsonb not null,
  primary key (owner_id, request_id)
);
alter table private.requests enable row level security;
alter table private.requests force row level security;

-- Takes the owner's write lock and then looks, before any version or name is checked. A refused save rolls back,
-- so only an answer is ever kept.
create function private.answered(owner uuid, request uuid) returns jsonb
language plpgsql set search_path = ''
as $$
begin
  if request is null then
    raise sqlstate 'PT400' using message = 'A save needs a request id.';
  end if;
  perform private.lock_writes(owner);
  return (select r.answer from private.requests r where r.owner_id = owner and r.request_id = request);
end;
$$;

create function private.answer(owner uuid, request uuid, answer jsonb) returns jsonb
language sql set search_path = ''
as $$
  insert into private.requests (owner_id, request_id, answer) values (owner, request, answer) returning answer
$$;

-- An edit replaces every field: one left out is cleared. What the owner typed is in force at once.
create function public.save_memory(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  request uuid;
  done jsonb;
  memory public.memories;
begin
  request := input ->> 'request_id';
  done := private.answered(owner, request);
  if done is not null then
    return done;
  end if;
  if input ->> 'id' is null then
    insert into public.memories (owner_id, kind, statement, about, project_id, applies_when, basis, status,
      valid_from, written_by)
    values (owner, input ->> 'kind', btrim(input ->> 'statement'), input ->> 'about',
      private.project_id(owner, input ->> 'project'), input ->> 'applies_when', 'entered', 'active',
      (input ->> 'valid_from')::date, 'owner')
    returning * into memory;
    perform private.log_memory(memory, 'remember', null, null, null);
  else
    select * into memory from public.memories m where m.owner_id = owner and m.id = input ->> 'id' for update;
    if memory.id is null then
      raise sqlstate 'PT404' using message = 'No memory with that id.';
    end if;
    if memory.version is distinct from (input ->> 'version')::int then
      raise sqlstate 'PT409' using message = 'That memory has changed.';
    end if;
    if memory.status = 'proposed' then
      raise sqlstate 'PT400' using message = 'This is a proposal. Approve or reject it.';
    end if;
    update public.memories m set kind = input ->> 'kind', statement = btrim(input ->> 'statement'),
      about = input ->> 'about', project_id = private.project_id(owner, input ->> 'project'),
      applies_when = input ->> 'applies_when', basis = 'entered', status = 'active',
      valid_from = (input ->> 'valid_from')::date, version = m.version + 1, written_by = 'owner', updated_at = now()
    where m.id = memory.id
    returning * into memory;
    perform private.log_memory(memory, 'replace', memory.version - 1, null, null);
  end if;
  return private.answer(owner, request, jsonb_build_object('id', memory.id, 'version', memory.version));
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'That could not be saved. Check what you typed.';
end;
$$;

create function public.save_note(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  request uuid;
  done jsonb;
  stored public.notes;
  next public.notes;
  record text;
  project text;
begin
  request := input ->> 'request_id';
  done := private.answered(owner, request);
  if done is not null then
    return done;
  end if;
  record := input ->> 'record_id';
  project := private.project_id(owner, input ->> 'project');
  if record is not null and not exists (select 1 from public.records r where r.owner_id = owner and r.id = record) then
    raise sqlstate 'PT404' using message = 'No record with that id.';
  end if;
  if input ->> 'id' is null then
    if exists (select 1 from public.notes n where n.owner_id = owner and n.day = (input ->> 'day')::date) then
      raise sqlstate 'PT422' using message = 'That day already has a daily note.';
    end if;
    insert into public.notes (owner_id, kind, title, body, day, record_id, project_id, written_by)
    values (owner, input ->> 'kind', input ->> 'title', input ->> 'body', (input ->> 'day')::date, record, project,
      'owner')
    returning * into next;
  else
    select * into stored from public.notes n where n.owner_id = owner and n.id = input ->> 'id' for update;
    if stored.id is null then
      raise sqlstate 'PT404' using message = 'No note with that id.';
    end if;
    if stored.version is distinct from (input ->> 'version')::int then
      raise sqlstate 'PT409' using message = 'That note has changed.';
    end if;
    if stored.kind is distinct from input ->> 'kind' or stored.day is distinct from (input ->> 'day')::date then
      raise sqlstate 'PT400' using message = 'An edit cannot change the kind or the day of a note.';
    end if;
    update public.notes n set title = input ->> 'title', body = input ->> 'body', record_id = record,
      record_external_id = case when record is null and stored.record_id is null then stored.record_external_id end,
      project_id = project, version = n.version + 1, written_by = 'owner',
      superseded_at = null, updated_at = now()
    where n.id = stored.id
    returning * into next;
  end if;
  insert into public.note_versions (owner_id, note_id, version, title, body, written_by)
  values (owner, next.id, next.version, next.title, next.body, 'owner');
  insert into public.operations (owner_id, actor, action, target_type, target_id, from_version, to_version)
  values (owner, 'owner', 'write_note', 'note', next.id, stored.version, next.version);
  return private.answer(owner, request, jsonb_build_object('id', next.id, 'version', next.version));
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'That could not be saved. Check what you typed.';
end;
$$;

-- A project has no version, so the last save wins and the only clash is its name.
create function public.save_project(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  request uuid;
  done jsonb;
  saved text := input ->> 'id';
  paths text[];
begin
  request := input ->> 'request_id';
  done := private.answered(owner, request);
  if done is not null then
    return done;
  end if;
  paths := array(select jsonb_array_elements_text(input -> 'folders'));
  if saved is not null and not exists (select 1 from public.projects p where p.owner_id = owner and p.id = saved) then
    raise sqlstate 'PT404' using message = 'No project with that id.';
  end if;
  if exists (select 1 from public.projects p where p.owner_id = owner and lower(p.name) = lower(input ->> 'name')
    and p.id is distinct from saved) then
    raise sqlstate 'PT409' using message = 'A project already has that name.';
  end if;
  if saved is null then
    insert into public.projects (owner_id, name, folders) values (owner, input ->> 'name', paths)
    returning id into saved;
  else
    update public.projects p set name = input ->> 'name', folders = paths where p.owner_id = owner and p.id = saved;
  end if;
  return private.answer(owner, request, jsonb_build_object('id', saved));
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'That could not be saved. Check what you typed.';
end;
$$;

grant execute on function public.save_memory(jsonb), public.save_note(jsonb), public.save_project(jsonb)
  to authenticated;
