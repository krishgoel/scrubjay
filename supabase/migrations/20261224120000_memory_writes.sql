-- core's `remember`, `revise_memory` and `write_note`, the app's `approve_memory`, and what an AI client may
-- call. The functions bypass row level security, so every row they reach starts from a filter on the owner. A
-- message raised as PT4xx is fixed wording for the caller.

-- The limit counts a client's recent writes.
create index operations_actor_idx on public.operations (actor, created_at);

-- A change to a memory that needs the owner is a proposal beside it, linked by `replaces`. The memory is
-- untouched until the owner approves, so rejecting one is nothing but withdrawing it.
alter table public.memories
  add column replaces text,
  add column replaces_version int,
  add column withdraws boolean not null default false, -- approving it withdraws `replaces`
  add foreign key (replaces, owner_id) references public.memories (id, owner_id) on delete set null (replaces),
  add constraint memories_proposal_check check (
    (replaces is null or replaces_version is not null) and (not withdraws or status <> 'active'));
create index memories_replaces_idx on public.memories (replaces) where replaces is not null;

-- What the owner has not approved may be planted, so no AI reads it, before or after it is rejected. A version
-- is approved if it is active or repeats wording that was. `wording` is the version where its words first
-- appeared: the quotes behind a version are those of the versions with the same one, up to it, so no change
-- has to copy them. Only this trigger records either.
alter table public.memory_versions
  add column approved boolean not null default false,
  add column wording int;
update public.memory_versions v set
  approved = exists (select 1 from public.memory_versions a where a.memory_id = v.memory_id
    and a.version <= v.version and a.status = 'active' and (a.statement, a.about, a.applies_when)
      is not distinct from (v.statement, v.about, v.applies_when)),
  wording = (select min(a.version) from public.memory_versions a where a.memory_id = v.memory_id
    and (a.statement, a.about, a.applies_when) is not distinct from (v.statement, v.about, v.applies_when));
alter table public.memory_versions alter column wording set not null;

create function private.mark_version() returns trigger
language plpgsql set search_path = ''
as $$
begin
  select new.approved or new.status = 'active' or coalesce(bool_or(a.approved), false),
      coalesce(min(a.wording), new.version)
    into new.approved, new.wording
    from public.memory_versions a where a.memory_id = new.memory_id
      and (a.statement, a.about, a.applies_when) is not distinct from (new.statement, new.about, new.applies_when);
  return new;
end;
$$;
create trigger mark_version before insert on public.memory_versions
  for each row execute function private.mark_version();

-- Where a note was at each version, so a move can be undone. Only this trigger fills them.
alter table public.note_versions add column record_id text, add column project_id text;
update public.note_versions v set record_id = n.record_id, project_id = n.project_id
  from public.notes n where n.id = v.note_id;

create function private.place_note_version() returns trigger
language plpgsql set search_path = ''
as $$
begin
  select n.record_id, n.project_id into new.record_id, new.project_id from public.notes n where n.id = new.note_id;
  return new;
end;
$$;
create trigger place_note_version before insert on public.note_versions
  for each row execute function private.place_note_version();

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

-- Who is writing, from the token alone. A client id can never pass for the owner, an import or the routine.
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

-- Which of these quotes are in their part word for word, where only runs of whitespace may differ, and whether
-- the part is someone speaking, who may not be the owner. What an assistant wrote and what a routine session
-- holds are never evidence. Called once a request and before any lock: normalising a long message is slow, so
-- it is done only for a quote that is not there as written, once a part, and for 2 MB of text at most.
create function private.verified(owner uuid, quotes jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  part record;
  item jsonb;
  body text;
  plain text;
  quoted text;
  budget int := 2000000;
  good jsonb := '[]';
begin
  for part in
    select p.role, p.text, q.items
    from (
      select v ->> 'record_id' as record_id, v ->> 'part_id' as part_id, jsonb_agg(v) as items
      from (select value as v from jsonb_array_elements(coalesce(quotes, '[]')) limit 1000) x
      where char_length(v ->> 'quote') <= 1000
      group by 1, 2
    ) q
    join public.parts p on p.record_id = q.record_id and 'part_' || p.id = q.part_id
    join public.records r on r.id = p.record_id
    where p.owner_id = owner and p.superseded_at is null and p.role <> 'assistant' and r.origin <> 'routine'
  loop
    body := part.text || '';
    plain := null;
    for item in select value from jsonb_array_elements(part.items) loop
      quoted := btrim(regexp_replace(item ->> 'quote', '\s+', ' ', 'g'));
      continue when coalesce(char_length(quoted), 0) < 8;
      if strpos(body, item ->> 'quote') = 0 then
        if plain is null then
          continue when char_length(body) > budget;
          budget := budget - char_length(body);
          plain := regexp_replace(body, '\s+', ' ', 'g');
        end if;
        continue when strpos(plain, quoted) = 0;
      end if;
      good := good || jsonb_build_object('record_id', item -> 'record_id', 'part_id', item -> 'part_id',
        'quote', item -> 'quote', 'speaker', part.role = 'speaker');
    end loop;
  end loop;
  return good;
end;
$$;

-- Refuses evidence with a quote that was not verified. True if there is some and all of it is speech.
create function private.check_evidence(evidence jsonb, good jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  item jsonb;
  speaker boolean;
  speech boolean := jsonb_array_length(coalesce(evidence, '[]')) > 0;
begin
  if jsonb_array_length(evidence) > 20 then
    raise sqlstate 'PT400' using message = 'At most 20 pieces of evidence.';
  end if;
  for item in select value from jsonb_array_elements(coalesce(evidence, '[]')) loop
    speaker := null;
    select (g ->> 'speaker')::boolean into speaker from jsonb_array_elements(good) g
      where g ->> 'record_id' = item ->> 'record_id' and g ->> 'part_id' = item ->> 'part_id'
        and g ->> 'quote' = item ->> 'quote' limit 1;
    if speaker is null then
      raise sqlstate 'PT400' using message = 'A quote is not in that part word for word, or is an assistant''s '
        'own words. Fetch the record and copy 8 to 1000 characters exactly from what a person said.';
    end if;
    speech := speech and speaker;
  end loop;
  return speech;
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

-- What every change to a memory leaves behind. `by` wrote this version, where the memory keeps another writer.
create function private.log_memory(memory public.memories, action text, from_version int, reason text, run text,
  by text default null)
returns void
language sql set search_path = ''
as $$
  insert into public.memory_versions (owner_id, memory_id, version, kind, statement, about, project_id,
    applies_when, basis, status, valid_from, reason, written_by, run_id)
  values (memory.owner_id, memory.id, memory.version, memory.kind, memory.statement, memory.about,
    memory.project_id, memory.applies_when, memory.basis, memory.status, memory.valid_from, reason,
    coalesce(by, memory.written_by), run);
  insert into public.operations (owner_id, run_id, actor, action, target_type, target_id, from_version, to_version)
  values (memory.owner_id, run, private.writer(), action, 'memory', memory.id, from_version, memory.version);
$$;

-- The newest quotes behind the wording of one version of a memory; those of other wordings would read as
-- support for this one.
create function private.quotes(memory text, at_version int) returns setof public.memory_evidence
language sql stable set search_path = ''
as $$
  select e.* from public.memory_versions c
  join public.memory_versions v on v.memory_id = c.memory_id and v.wording = c.wording and v.version <= c.version
  join public.memory_evidence e on e.memory_id = v.memory_id and e.version = v.version
  where c.memory_id = memory and c.version = at_version
  order by e.id desc limit 20
$$;

create function private.evidence_json(memory_id text) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('record_id', e.record_id, 'part_id', 'part_' || e.part_id,
    'quote', e.quote, 'version', e.version, 'reported_at', e.reported_at, 'reported_by', e.reported_by)), '[]')
  from public.memories m cross join lateral private.quotes(m.id, m.version) e
  where m.id = evidence_json.memory_id
$$;

-- A memory as a tool returns it: the columns behind proposals are the app's.
create function private.memory_json(memory public.memories) returns jsonb
language sql stable set search_path = ''
as $$ select to_jsonb(memory) - '{owner_id,replaces,replaces_version,withdraws}'::text[] $$;

create function private.words(statement text) returns text[]
language sql immutable set search_path = ''
as $$ select tsvector_to_array(to_tsvector('simple', statement)) $$;

-- `writer` is 'routine' inside a run, else the caller. `good` is the quotes already verified.
create function private.remember(owner uuid, input jsonb, writer text, run text, good jsonb) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  wanted text := btrim(regexp_replace(input ->> 'statement', '\s+', ' ', 'g'));
  evidence jsonb := input -> 'evidence';
  memory public.memories;
  matches jsonb;
  speech boolean;
  waits boolean;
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
  speech := private.check_evidence(evidence, good);
  -- Words from a record are data, so an instruction drawn from one waits for the owner, as does any from a run.
  -- Someone's speech is not the owner's preference either.
  waits := private.is_ai_client() and (
    (input ->> 'kind' = 'instruction' and (run is not null or evidence is not null))
    or (input ->> 'kind' = 'preference' and speech));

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
  select jsonb_agg(private.memory_json(s.m) || jsonb_build_object('evidence', private.evidence_json((s.m).id))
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

  -- Proposed before, whether it still waits or was rejected: nothing is written, and the answer is the one a
  -- new proposal gets.
  if waits then
    select * into memory from public.memories m
      where m.owner_id = owner and m.replaces is null and m.status in ('proposed', 'withdrawn')
        and not exists (select 1 from public.memory_versions v where v.memory_id = m.id and v.approved)
        and m.kind = input ->> 'kind' and lower(m.statement) = lower(wanted)
        and m.applies_when is not distinct from input ->> 'applies_when'
        and m.project_id is not distinct from private.project_id(owner, input ->> 'project')
      order by m.created_at limit 1;
    if memory.id is not null then
      return jsonb_build_object('result', 'saved', 'id', memory.id, 'version', 1);
    end if;
  end if;

  insert into public.memories (owner_id, kind, statement, about, project_id, applies_when, basis, status,
    valid_from, written_by)
  values (owner, input ->> 'kind', wanted, input ->> 'about', private.project_id(owner, input ->> 'project'),
    input ->> 'applies_when', input ->> 'basis', case when waits then 'proposed' else 'active' end,
    (input ->> 'valid_from')::date, writer)
  returning * into memory;
  perform private.log_memory(memory, 'remember', null, null, run);
  perform private.add_evidence(memory, evidence);
  return jsonb_build_object('result', 'saved', 'id', memory.id, 'version', memory.version);
end;
$$;

create function private.revise_memory(owner uuid, input jsonb, writer text, run text, good jsonb) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  action text := input ->> 'action';
  evidence jsonb := input -> 'evidence';
  stored public.memories;
  next public.memories;
  earlier public.memory_versions;
  waiting public.memories;
  speech boolean;
  -- The version whose quotes stand behind a withdrawal or a restore.
  quoted_at int;
begin
  select * into stored from public.memories m where m.owner_id = owner and m.id = input ->> 'id' for update;
  -- A memory an AI cannot read does not exist for it.
  if stored.id is null or (private.is_ai_client() and not private.ai_can_read(stored.id)) then
    raise sqlstate 'PT404' using message = 'No memory with that id.';
  end if;
  if stored.version is distinct from (input ->> 'version')::int then
    return jsonb_build_object('result', 'conflict', 'current', private.memory_json(stored));
  end if;
  if stored.replaces is not null and stored.status = 'proposed' and action is distinct from 'withdraw' then
    raise sqlstate 'PT400' using message = 'This is a proposal. Approve or reject it.';
  end if;
  if jsonb_array_length(evidence) = 0 then
    evidence := null;
  end if;
  speech := private.check_evidence(evidence, good);
  next := stored;
  quoted_at := stored.version;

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
    quoted_at := earlier.version;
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

  -- Support changes nothing the owner reads, so it does not make the memory the client's.
  if action <> 'support' then
    next.written_by := writer;
  end if;

  -- What an AI may not change by itself waits beside the memory, or any AI could change it for all the others:
  -- what the owner wrote, entered or approved; an instruction, where the change rests on a record or comes from
  -- a run; and a preference or instruction that rests only on someone's speech.
  if private.is_ai_client() and action <> 'support' and (
    stored.written_by = 'owner'
    or ('instruction' in (stored.kind, next.kind) and (run is not null or evidence is not null
      or (action = 'restore' and exists (select 1 from private.quotes(stored.id, quoted_at) e
        where e.record_id is not null))))
    or (next.kind in ('preference', 'instruction') and speech)) then
    -- Proposed before, whether it still waits or was rejected, and the memory is as it was then: nothing is
    -- written, and the answer is the one a new proposal gets.
    select m.* into waiting from public.memories m
      join public.memory_versions was on was.memory_id = m.replaces and was.version = m.replaces_version
      where m.owner_id = owner and m.replaces = stored.id and m.status in ('proposed', 'withdrawn')
        and not exists (select 1 from public.operations o
          where o.owner_id = owner and o.target_id = m.id and o.action = 'approve')
        and m.withdraws = (next.status in ('withdrawn', 'replaced'))
        and (m.kind, m.statement, m.about, m.project_id, m.applies_when)
          is not distinct from (next.kind, next.statement, next.about, next.project_id, next.applies_when)
        and (was.kind, was.statement, was.about, was.project_id, was.applies_when, was.status)
          is not distinct from (stored.kind, stored.statement, stored.about, stored.project_id,
            stored.applies_when, stored.status)
      order by m.created_at limit 1;
    if waiting.id is not null then
      return jsonb_build_object('result', 'revised', 'id', waiting.id, 'version', 1);
    end if;
    insert into public.memories (owner_id, kind, statement, about, project_id, applies_when, basis, status,
      valid_from, written_by, replaces, replaces_version, withdraws)
    values (owner, next.kind, next.statement, next.about, next.project_id, next.applies_when, next.basis,
      'proposed', next.valid_from, writer, stored.id, stored.version, next.status in ('withdrawn', 'replaced'))
    returning * into next;
    perform private.log_memory(next, 'remember', null, input ->> 'reason', run);
    -- A new wording brings only its own quotes; a withdrawal or a restore shows what is behind the old one.
    if action <> 'replace' then
      insert into public.memory_evidence (owner_id, memory_id, version, record_id, part_id, quote, reported_by,
        reported_at)
      select e.owner_id, next.id, next.version, e.record_id, e.part_id, e.quote, e.reported_by, e.reported_at
      from private.quotes(stored.id, quoted_at) e order by e.id;
    end if;
    if action = 'replace' or evidence is not null then
      perform private.add_evidence(next, evidence);
    end if;
  else
    next.version := stored.version + 1;
    update public.memories m set kind = next.kind, statement = next.statement, about = next.about,
      project_id = next.project_id, applies_when = next.applies_when, basis = next.basis, status = next.status,
      valid_from = next.valid_from, version = next.version, written_by = next.written_by, updated_at = now()
    where m.id = stored.id;
    perform private.log_memory(next, action, stored.version, input ->> 'reason', run, writer);
    if action in ('replace', 'support') then
      perform private.add_evidence(next, evidence);
    end if;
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
    if private.is_ai_client() and stored.written_by = 'owner' then
      raise sqlstate 'PT403' using message = 'The user wrote this note. Write a new note instead.';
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

-- The tools themselves: check the caller, verify any quotes, take the write lock and turn a malformed argument
-- into plain words.
create function public.remember(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(false);
  good jsonb;
begin
  good := private.verified(owner, input -> 'evidence');
  perform private.lock_writes(owner);
  return private.remember(owner, input, private.writer(), null, good);
exception when data_exception or integrity_constraint_violation or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'Check the arguments against the tool''s input schema.';
end;
$$;

create function public.revise_memory(input jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(false);
  good jsonb;
begin
  good := private.verified(owner, input -> 'evidence');
  perform private.lock_writes(owner);
  return private.revise_memory(owner, input, private.writer(), null, good);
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

-- The owner's decision on a memory: a new version with that status, written by the owner. `linked` keeps the
-- link to what it replaces.
create function private.settle(memory public.memories, decided text, action text, linked boolean)
returns public.memories
language plpgsql set search_path = ''
as $$
declare
  settled public.memories;
begin
  update public.memories m set status = decided, version = m.version + 1, written_by = 'owner', updated_at = now(),
    replaces = case when linked then m.replaces end
  where m.id = memory.id
  returning * into settled;
  perform private.log_memory(settled, action, memory.version, null, null);
  return settled;
end;
$$;

-- App only. `replaces_version` is the version of the original the owner was shown, if not the one proposed
-- against. `replaced` is the memory the approval took out of force, and repeating it gives the same answer.
create function public.approve_memory(memory_id text, version int, replaces_version int default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  proposal public.memories;
  original public.memories;
  sibling public.memories;
  was public.memory_versions;
  settles boolean := false;
begin
  perform private.lock_writes(owner);
  select * into proposal from public.memories m where m.owner_id = owner and m.id = approve_memory.memory_id
    for update;
  if proposal.id is null then
    raise sqlstate 'PT404' using message = 'No memory with that id.';
  end if;
  if exists (select 1 from public.operations o where o.owner_id = owner and o.target_id = proposal.id
    and o.action = 'approve' and o.from_version = approve_memory.version) then
    return jsonb_build_object('id', proposal.id, 'version', approve_memory.version + 1,
      'replaced', proposal.replaces);
  end if;
  if proposal.version is distinct from approve_memory.version or proposal.status <> 'proposed' then
    raise sqlstate 'PT409' using message = 'That memory has changed. Look again, then approve.';
  end if;

  if proposal.replaces is not null then
    select * into original from public.memories m where m.id = proposal.replaces for update;
    select * into was from public.memory_versions v where v.memory_id = original.id
      and v.version = coalesce(approve_memory.replaces_version, proposal.replaces_version);
    -- Support changes no wording, so it does not count.
    if (original.kind, original.statement, original.about, original.project_id, original.applies_when,
        original.status, original.valid_from)
      is distinct from (was.kind, was.statement, was.about, was.project_id, was.applies_when, was.status,
        was.valid_from) then
      raise sqlstate 'PT422' using message = 'What it would replace has changed since. Look again.';
    end if;
    -- One no longer in force is left as it is.
    settles := original.status in ('active', 'proposed');
    if settles then
      perform private.settle(original, case when proposal.withdraws then 'withdrawn' else 'replaced' end,
        'supersede', true);
      for sibling in select * from public.memories m
        where m.replaces = original.id and m.status = 'proposed' and m.id <> proposal.id for update loop
        perform private.settle(sibling, 'withdrawn', 'withdraw', true);
      end loop;
    end if;
  end if;
  proposal := private.settle(proposal, case when proposal.withdraws then 'withdrawn' else 'active' end,
    'approve', settles);
  return jsonb_build_object('id', proposal.id, 'version', proposal.version, 'replaced', proposal.replaces);
end;
$$;
grant execute on function public.approve_memory(text, int, int) to authenticated;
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

-- An AI client's token may call the tools the MCP server calls, as it calls them, and nothing else: no table,
-- no other function, no GraphQL. PostgREST runs this before every request. Access rules cannot do this alone:
-- a count taken from the planner reports rows they hide. They stay underneath as the second layer.
create function public.check_request() returns void
language plpgsql set search_path = ''
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ? 'client_id', false)
    and not (
      coalesce(current_setting('request.method', true), '') = 'POST'
      and coalesce(current_setting('request.path', true), '') = any (array[
        '/rpc/get_context', '/rpc/search', '/rpc/fetch', '/rpc/remember', '/rpc/revise_memory',
        '/rpc/write_note', '/rpc/get_pending', '/rpc/submit_run'])
    ) then
    raise sqlstate 'PT403' using message = 'An AI client can only use Scrubjay''s tools.';
  end if;
end;
$$;
revoke execute on function public.check_request() from public;
grant execute on function public.check_request() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'public.check_request';
notify pgrst, 'reload config';
