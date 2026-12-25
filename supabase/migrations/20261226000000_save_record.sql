-- The owner's title and project for a record. `title` and `project_id` stay the ones in force, so no reader
-- changes; what the source says is kept beside them while the owner's differ, and imports write there.
alter table public.records
  add column version int not null default 1,
  add column imported_title text, -- set while `title` is the owner's
  add column project_by_owner boolean not null default false,
  add column imported_project_id text; -- no foreign key: only read back if the project still exists

-- Every write but the owner's save, which is the one that changes `version`.
create function private.keep_owner_choice() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.imported_title is not null and new.title is distinct from old.title then
    new.imported_title := new.title;
    new.title := old.title;
  end if;
  if old.project_by_owner and new.project_id is distinct from old.project_id then
    if old.project_id is not null and not exists (select 1 from public.projects p where p.id = old.project_id) then
      new.project_by_owner := false; -- the owner deleted it
    else
      new.imported_project_id := new.project_id;
      new.project_id := old.project_id;
    end if;
  end if;
  return new;
end;
$$;
create trigger keep_owner_choice before update of title, project_id on public.records for each row
  when (new.version = old.version) execute function private.keep_owner_choice();

-- App only. No title, or the source's own, gives the source's. No project leaves it to the source; an empty one
-- is the owner saying none.
create function public.save_record(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  request uuid;
  done jsonb;
  stored public.records;
  typed text;
  source_title text;
  source_project text;
  chosen text;
  own boolean;
begin
  request := input ->> 'request_id';
  done := private.answered(owner, request);
  if done is not null then
    return done;
  end if;
  -- An import under way has already read the record.
  perform private.hold_imports(owner);
  select * into stored from public.records r where r.owner_id = owner and r.id = input ->> 'id' for update;
  if stored.id is null then
    raise sqlstate 'PT404' using message = 'No record with that id.';
  end if;
  if stored.version is distinct from (input ->> 'version')::int then
    raise sqlstate 'PT409' using message = 'That record has changed.';
  end if;
  typed := nullif(btrim(input ->> 'title'), '');
  if char_length(typed) > 500 then
    raise sqlstate 'PT400' using message = 'A title holds at most 500 characters.';
  end if;
  source_title := coalesce(stored.imported_title, stored.title);
  select p.id into source_project from public.projects p where p.owner_id = owner
    and p.id = case when stored.project_by_owner then stored.imported_project_id else stored.project_id end;
  chosen := private.project_id(owner, nullif(input ->> 'project', ''));
  own := coalesce(input ->> 'project' = '' or (input ->> 'project' is not null and chosen is distinct from source_project),
    false);
  update public.records r set title = coalesce(typed, source_title),
    imported_title = case when typed <> source_title then source_title end,
    project_id = case when own then chosen else source_project end,
    project_by_owner = own, imported_project_id = case when own then source_project end,
    version = r.version + 1, updated_at = now()
  where r.id = stored.id;
  insert into public.operations (owner_id, actor, action, target_type, target_id, from_version, to_version)
  values (owner, 'owner', 'save_record', 'record', stored.id, stored.version, stored.version + 1);
  return private.answer(owner, request, jsonb_build_object('id', stored.id, 'version', stored.version + 1));
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'That could not be saved. Check what you typed.';
end;
$$;
grant execute on function public.save_record(jsonb) to authenticated;
