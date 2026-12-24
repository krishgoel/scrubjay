-- core's `remember`, `revise_memory` and `write_note`. The functions bypass row level security, so every row
-- they reach starts from a filter on the owner. A message raised as PT4xx is fixed wording for the caller.

-- The limit counts a client's recent writes.
create index operations_actor_idx on public.operations (actor, created_at);

-- Who is writing, from the token alone. A client id can never pass for the owner, an import or the routine.
-- What the owner has not approved may be planted, so no AI reads it, before or after it is rejected. A version
-- is approved if it is active or repeats wording that was. Only this trigger records it.
alter table public.memory_versions add column approved boolean not null default false;
update public.memory_versions v set approved = true where exists (
  select 1 from public.memory_versions a where a.memory_id = v.memory_id and a.version <= v.version
    and a.status = 'active' and (a.statement, a.about, a.applies_when) is not distinct from
      (v.statement, v.about, v.applies_when));

create function private.mark_approved() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.approved := new.approved or new.status = 'active' or exists (
    select 1 from public.memory_versions a where a.memory_id = new.memory_id and a.approved
      and (a.statement, a.about, a.applies_when) is not distinct from (new.statement, new.about, new.applies_when));
  return new;
end;
$$;
create trigger mark_approved before insert on public.memory_versions
  for each row execute function private.mark_approved();

-- The one rule: an AI reads a memory only while its current wording is approved and not waiting. Security
-- definer so the access rules below can ask without reading through each other.
create function private.ai_can_read(memory_id text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memories m
    join public.memory_versions v on v.memory_id = m.id and v.version = m.version
    where m.id = ai_can_read.memory_id and m.owner_id = auth.uid() and m.status <> 'proposed' and v.approved)
$$;
grant execute on function private.ai_can_read(text) to authenticated;

alter policy owner_reads on public.memories
  using (owner_id = (select auth.uid()) and (not (select private.is_ai_client()) or private.ai_can_read(id)));
alter policy owner_reads on public.memory_versions
  using (owner_id = (select auth.uid()) and (not (select private.is_ai_client())
    or (approved and status <> 'proposed' and private.ai_can_read(memory_id))));
alter policy owner_reads on public.memory_evidence
  using (owner_id = (select auth.uid()) and (not (select private.is_ai_client())
    or exists (select 1 from public.memory_versions v
      where v.memory_id = memory_evidence.memory_id and v.version = memory_evidence.version)));

create function private.writer() returns text
language sql stable set search_path = ''
as $$
  select case
    when not private.is_ai_client() then 'owner'
    when coalesce(auth.jwt() ->> 'client_id', '') in ('', 'owner', 'import', 'routine')
      then 'client:' || coalesce(auth.jwt() ->> 'client_id', '')
    else left(auth.jwt() ->> 'client_id', 200)
  end
$$;

-- One write at a time per owner, so checks made before a write still hold when it lands. An AI client may
-- make 600 writes an hour: a routine's run is at most 70, and it starts another while records remain.
create function private.lock_writes(owner uuid) returns void
language plpgsql set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('write:' || owner, 0));
  if private.is_ai_client() and (
    select count(*) from public.operations o
    where o.owner_id = owner and o.actor = private.writer() and o.created_at > now() - interval '1 hour') >= 600 then
    raise sqlstate 'PT429' using message = 'Too many writes. Wait an hour, then retry.';
  end if;
end;
$$;

create function private.project_id(owner uuid, wanted text) returns text
language plpgsql stable set search_path = ''
as $$
declare
  found_id text;
begin
  if wanted is null then
    return null;
  end if;
  select p.id into found_id from public.projects p
    where p.owner_id = owner and (p.id = wanted or lower(p.name) = lower(wanted))
    order by p.id = wanted desc, p.created_at, p.id limit 1;
  if found_id is null then
    raise sqlstate 'PT400' using message = 'No project with that name or id. Leave project out.';
  end if;
  return found_id;
end;
$$;

-- A quote must be in the part word for word; only runs of whitespace may differ. Another owner's part and a
-- missing one are refused the same way.
create function private.check_evidence(owner uuid, evidence jsonb) returns void
language plpgsql stable set search_path = ''
as $$
declare
  item jsonb;
  quoted text;
begin
  if jsonb_array_length(evidence) > 20 then
    raise sqlstate 'PT400' using message = 'At most 20 pieces of evidence.';
  end if;
  for item in select value from jsonb_array_elements(evidence) loop
    quoted := btrim(regexp_replace(item ->> 'quote', '\s+', ' ', 'g'));
    if coalesce(char_length(quoted), 0) < 8 or char_length(item ->> 'quote') > 1000 or not exists (
      select 1 from public.parts p
      where p.owner_id = owner and p.record_id = item ->> 'record_id' and p.superseded_at is null
        and 'part_' || p.id = item ->> 'part_id'
        and strpos(regexp_replace(p.text, '\s+', ' ', 'g'), quoted) > 0
    ) then
      raise sqlstate 'PT400' using
        message = 'A quote is not in that part word for word. Fetch the record and copy 8 to 1000 characters exactly.';
    end if;
  end loop;
end;
$$;

-- Evidence for one version: the quotes, or a note that a client reported it from a live chat.
create function private.add_evidence(memory public.memories, evidence jsonb) returns void
language sql set search_path = ''
as $$
  insert into public.memory_evidence (owner_id, memory_id, version, record_id, part_id, quote, reported_by)
  select memory.owner_id, memory.id, memory.version, e ->> 'record_id', substr(e ->> 'part_id', 6)::bigint,
    e ->> 'quote', private.writer()
  from jsonb_array_elements(coalesce(evidence, '[{}]')) e
$$;

-- What every change to a memory leaves behind.
create function private.log_memory(memory public.memories, action text, from_version int, reason text, run text)
returns void
language sql set search_path = ''
as $$
  insert into public.memory_versions (owner_id, memory_id, version, kind, statement, about, project_id,
    applies_when, basis, status, valid_from, reason, written_by, run_id)
  values (memory.owner_id, memory.id, memory.version, memory.kind, memory.statement, memory.about,
    memory.project_id, memory.applies_when, memory.basis, memory.status, memory.valid_from, reason,
    memory.written_by, run);
  insert into public.operations (owner_id, run_id, actor, action, target_type, target_id, from_version, to_version)
  values (memory.owner_id, run, private.writer(), action, 'memory', memory.id, from_version, memory.version);
$$;

-- The quotes behind the current wording; those of earlier wordings would read as support for this one.
create function private.evidence_json(memory_id text) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('record_id', e.record_id, 'part_id', 'part_' || e.part_id,
    'quote', e.quote, 'version', e.version, 'reported_at', e.reported_at, 'reported_by', e.reported_by)), '[]')
  from (select v.* from public.memory_evidence v
    join public.memories m on m.id = v.memory_id and m.version = v.version
    where v.memory_id = evidence_json.memory_id order by v.id desc limit 20) e
$$;

create function private.words(statement text) returns text[]
language sql immutable set search_path = ''
as $$ select tsvector_to_array(to_tsvector('simple', statement)) $$;

-- `writer` is 'routine' inside a run, else the caller.
create function private.remember(owner uuid, input jsonb, writer text, run text) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  wanted text := btrim(regexp_replace(input ->> 'statement', '\s+', ' ', 'g'));
  evidence jsonb := input -> 'evidence';
  memory public.memories;
  matches jsonb;
begin
  if coalesce(input ->> 'basis', '') not in ('stated', 'observed', 'inferred', 'entered')
    or (input ->> 'basis' = 'entered' and private.is_ai_client()) then
    raise sqlstate 'PT400' using message = 'basis must be stated, observed or inferred.';
  end if;
  if input ->> 'basis' in ('observed', 'inferred') and coalesce(jsonb_array_length(evidence), 0) = 0 then
    raise sqlstate 'PT400' using message = 'Add evidence, or use basis stated if the user said it.';
  end if;
  if jsonb_array_length(evidence) = 0 then
    evidence := null;
  end if;
  perform private.check_evidence(owner, coalesce(evidence, '[]'));

  select * into memory from public.memories m
    where m.owner_id = owner and m.status in ('active', 'proposed')
      and lower(regexp_replace(m.statement, '\s+', ' ', 'g')) = lower(wanted)
      and m.project_id is not distinct from private.project_id(owner, input ->> 'project')
      and (not private.is_ai_client() or private.ai_can_read(m.id))
    order by m.created_at limit 1;
  if memory.id is not null then
    return jsonb_build_object('result', 'already_known', 'id', memory.id, 'version', memory.version);
  end if;

  -- Similar: at least half of the distinct words of the two statements together are in both. High enough
  -- that sharing a name is not enough, low enough to catch one swapped word in a short sentence.
  select jsonb_agg((to_jsonb(s.m) - 'owner_id') || jsonb_build_object('evidence', private.evidence_json((s.m).id))
      order by s.score desc) into matches
  from (
    select m, shared::numeric / (cardinality(private.words(m.statement)) + cardinality(private.words(wanted))
      - shared) as score
    from public.memories m
    cross join lateral (select count(*) as shared from unnest(private.words(m.statement)) w
      where w = any (private.words(wanted))) c
    where m.owner_id = owner and m.status in ('active', 'proposed') and shared > 0
      and (not private.is_ai_client() or private.ai_can_read(m.id))
      and not coalesce(input -> 'distinct_from', '[]') ? m.id
    order by score desc limit 5
  ) s where s.score >= 0.5;
  if matches is not null then
    return jsonb_build_object('result', 'similar_exists', 'matches', matches);
  end if;

  insert into public.memories (owner_id, kind, statement, about, project_id, applies_when, basis, status,
    valid_from, written_by)
  values (owner, input ->> 'kind', wanted, input ->> 'about', private.project_id(owner, input ->> 'project'),
    input ->> 'applies_when', input ->> 'basis',
    -- Words from a record are data, so an instruction drawn from one waits for the owner.
    case when input ->> 'kind' = 'instruction' and evidence is not null and private.is_ai_client()
      then 'proposed' else 'active' end,
    (input ->> 'valid_from')::date, writer)
  returning * into memory;
  perform private.log_memory(memory, 'remember', null, null, run);
  perform private.add_evidence(memory, evidence);
  return jsonb_build_object('result', 'saved', 'id', memory.id, 'version', memory.version);
end;
$$;

create function private.revise_memory(owner uuid, input jsonb, writer text, run text) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  action text := input ->> 'action';
  evidence jsonb := input -> 'evidence';
  stored public.memories;
  next public.memories;
  earlier public.memory_versions;
  -- The version whose quotes still stand behind the wording: none after new wording.
  quotes_from int;
begin
  select * into stored from public.memories m where m.owner_id = owner and m.id = input ->> 'id' for update;
  -- A memory an AI cannot read does not exist for it.
  if stored.id is null or (private.is_ai_client() and not private.ai_can_read(stored.id)) then
    raise sqlstate 'PT404' using message = 'No memory with that id.';
  end if;
  if stored.version is distinct from (input ->> 'version')::int then
    return jsonb_build_object('result', 'conflict', 'current', to_jsonb(stored) - 'owner_id');
  end if;
  if jsonb_array_length(evidence) = 0 then
    evidence := null;
  end if;
  perform private.check_evidence(owner, coalesce(evidence, '[]'));
  next := stored;
  quotes_from := case action when 'replace' then null when 'restore' then (input ->> 'to_version')::int
    else stored.version end;

  if action = 'replace' then
    if input ->> 'statement' is null or coalesce(input ->> 'basis', '') not in ('stated', 'observed', 'inferred')
      or (input ->> 'basis' <> 'stated' and evidence is null) then
      raise sqlstate 'PT400' using message = 'replace needs statement and basis, and evidence unless stated.';
    end if;
    next.statement := btrim(input ->> 'statement');
    next.basis := input ->> 'basis';
    next.status := 'active';
  elsif action = 'withdraw' then
    next.status := 'withdrawn';
  elsif action = 'restore' then
    select * into earlier from public.memory_versions v
      where v.owner_id = owner and v.memory_id = stored.id and v.version = (input ->> 'to_version')::int
        and (not private.is_ai_client() or (v.approved and v.status <> 'proposed'));
    if earlier.memory_id is null then
      raise sqlstate 'PT400' using message = 'No such earlier version. Fetch the history and pick one.';
    end if;
    next.kind := earlier.kind;
    next.statement := earlier.statement;
    next.about := earlier.about;
    next.project_id := (select p.id from public.projects p where p.owner_id = owner and p.id = earlier.project_id);
    next.applies_when := earlier.applies_when;
    next.basis := earlier.basis;
    next.status := earlier.status;
    next.valid_from := earlier.valid_from;
  elsif action is distinct from 'support' then
    raise sqlstate 'PT400' using message = 'action must be replace, support, withdraw or restore.';
  end if;

  -- An AI never turns an instruction on. It stays active only if it already was and nothing from a record
  -- is being put into it.
  if private.is_ai_client() and next.kind = 'instruction' and next.status = 'active'
    and (stored.status <> 'active' or (action = 'replace' and evidence is not null)) then
    next.status := 'proposed';
  end if;
  next.version := stored.version + 1;
  next.written_by := writer;

  update public.memories m set kind = next.kind, statement = next.statement, about = next.about,
    project_id = next.project_id, applies_when = next.applies_when, basis = next.basis, status = next.status,
    valid_from = next.valid_from, version = next.version, written_by = next.written_by, updated_at = now()
  where m.id = stored.id;
  perform private.log_memory(next, action, stored.version, input ->> 'reason', run);
  insert into public.memory_evidence (owner_id, memory_id, version, record_id, part_id, quote, reported_by, reported_at)
  select e.owner_id, e.memory_id, next.version, e.record_id, e.part_id, e.quote, e.reported_by, e.reported_at
  from public.memory_evidence e where e.memory_id = stored.id and e.version = quotes_from order by e.id;
  if action in ('replace', 'support') then
    perform private.add_evidence(next, evidence);
  end if;
  return jsonb_build_object('result', 'revised', 'id', next.id, 'version', next.version);
end;
$$;

create function private.write_note(owner uuid, input jsonb, writer text, run text) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  stored public.notes;
  next public.notes;
  record text := input ->> 'record_id';
  project text := private.project_id(owner, input ->> 'project');
begin
  if record is not null and not exists (select 1 from public.records r where r.owner_id = owner and r.id = record) then
    raise sqlstate 'PT404' using message = 'No record with that id.';
  end if;

  if input ->> 'id' is null then
    if (input ->> 'kind' = 'summary' and record is null)
      or (input ->> 'kind' = 'daily') <> (input ->> 'day' is not null) then
      raise sqlstate 'PT400' using message = 'A summary needs record_id; only a daily note takes day.';
    end if;
    if exists (select 1 from public.notes n where n.owner_id = owner and n.day = (input ->> 'day')::date) then
      raise sqlstate 'PT409' using
        message = 'That day already has a daily note. Find it with search, then edit it by id and version.';
    end if;
    insert into public.notes (owner_id, kind, title, body, day, record_id, project_id, written_by)
    values (owner, input ->> 'kind', input ->> 'title', input ->> 'body', (input ->> 'day')::date, record, project,
      writer)
    returning * into next;
  else
    select * into stored from public.notes n where n.owner_id = owner and n.id = input ->> 'id' for update;
    if stored.id is null then
      raise sqlstate 'PT404' using message = 'No note with that id.';
    end if;
    if stored.version is distinct from (input ->> 'version')::int then
      raise sqlstate 'PT409' using message = 'That note has changed. Fetch it, then retry with its current version.';
    end if;
    if stored.kind is distinct from input ->> 'kind' then
      raise sqlstate 'PT400' using message = 'An edit cannot change the kind of a note.';
    end if;
    if stored.day is distinct from (input ->> 'day')::date then
      raise sqlstate 'PT400' using message = 'An edit cannot change the day of a daily note.';
    end if;
    update public.notes n set title = input ->> 'title', body = input ->> 'body',
      record_id = coalesce(record, n.record_id),
      record_external_id = case when record is null then n.record_external_id end,
      project_id = coalesce(project, n.project_id), version = n.version + 1, written_by = writer,
      superseded_at = null, updated_at = now()
    where n.id = stored.id
    returning * into next;
  end if;

  insert into public.note_versions (owner_id, note_id, version, title, body, written_by, run_id)
  values (owner, next.id, next.version, next.title, next.body, writer, run);
  insert into public.operations (owner_id, run_id, actor, action, target_type, target_id, from_version, to_version)
  values (owner, run, private.writer(), 'write_note', 'note', next.id, stored.version, next.version);
  return jsonb_build_object('id', next.id, 'version', next.version);
end;
$$;

-- The tools themselves: check the caller, take the write lock and turn a malformed argument into plain words.
create function public.remember(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(false);
begin
  perform private.lock_writes(owner);
  return private.remember(owner, input, private.writer(), null);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

create function public.revise_memory(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(false);
begin
  perform private.lock_writes(owner);
  return private.revise_memory(owner, input, private.writer(), null);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

create function public.write_note(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(false);
begin
  perform private.lock_writes(owner);
  return private.write_note(owner, input, private.writer(), null);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

grant execute on function public.remember(jsonb), public.revise_memory(jsonb), public.write_note(jsonb)
  to authenticated;

-- core's `search` answers a bad argument as the writes do. Left to Postgres, the error would log the value. The
-- search itself moves out of reach and is called from here.
alter function public.search(jsonb) set schema private;
revoke execute on function private.search(jsonb) from authenticated;

create function public.search(input jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  return private.search(input);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;
grant execute on function public.search(jsonb) to authenticated;
