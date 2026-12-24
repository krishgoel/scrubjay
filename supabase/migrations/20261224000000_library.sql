-- The library: what was said (projects, sources, records, parts), what was written about it (notes), what is
-- remembered (memories) and what the routine did (runs, operations). Every row has an owner; anon has nothing.

-- Close everything first. Function EXECUTE is granted to PUBLIC globally, so it takes a revoke with no schema.
revoke all on schema public from public, anon;
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke all on tables from public, anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from public, anon, authenticated;
grant usage on schema public to authenticated;

create schema private;
revoke all on schema private from public, anon, authenticated;

-- AI clients' tokens carry a client_id claim; the app's own session never does.
create function private.is_ai_client() returns boolean
language sql stable set search_path = ''
as $$ select coalesce((select auth.jwt()) ? 'client_id', false) $$;
grant execute on function private.is_ai_client() to authenticated;

-- convert_to is only marked stable, but the database encoding never changes.
create function private.sha256_utf8(value text) returns bytea
language sql immutable strict set search_path = ''
as $$ select sha256(convert_to(value, 'UTF8')) $$;

create table public.projects (
  id text primary key default 'proj_' || left(replace(gen_random_uuid()::text, '-', ''), 12)
    check (id ~ '^proj_[0-9a-f]{12}$'),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  folders text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);

create table public.sources (
  id text primary key default 'src_' || left(replace(gen_random_uuid()::text, '-', ''), 12)
    check (id ~ '^src_[0-9a-f]{12}$'),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null
    check (kind in ('littlebird', 'chatgpt', 'claude', 'grok', 'claude_code', 'codex', 'pocket', 'wispr')),
  bookmark jsonb,
  last_synced_at timestamptz,
  last_error text check (char_length(last_error) <= 500),
  paused boolean not null default false,
  unique (owner_id, kind),
  unique (id, owner_id)
);

create table public.records (
  id text primary key default 'rec_' || left(replace(gen_random_uuid()::text, '-', ''), 12)
    check (id ~ '^rec_[0-9a-f]{12}$'),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source_id text not null,
  external_id text not null check (char_length(external_id) between 1 and 300),
  kind text not null check (kind in ('meeting', 'conversation')),
  origin text not null default 'main' check (origin in ('main', 'routine', 'meeting')),
  title text not null default '' check (char_length(title) <= 500),
  project_id text,
  url text check (url ~* '^https?://'),
  participants text[] not null default '{}',
  started_at timestamptz not null,
  ended_at timestamptz,
  content_changed_at timestamptz not null default now(),
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_id, external_id),
  unique (id, owner_id),
  -- No cascade: removing a source must not silently remove what was imported from it.
  foreign key (source_id, owner_id) references public.sources (id, owner_id),
  foreign key (project_id, owner_id) references public.projects (id, owner_id) on delete set null (project_id)
);

create table public.parts (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  record_id text not null,
  external_id text not null check (char_length(external_id) between 1 and 300),
  position int not null,
  role text not null check (role in ('user', 'assistant', 'speaker')),
  speaker text check (char_length(speaker) <= 200),
  said_at timestamptz,
  text text not null check (char_length(text) <= 1000000),
  content_hash bytea not null generated always as (private.sha256_utf8(text)) stored,
  unique (record_id, external_id),
  unique (id, record_id, owner_id),
  foreign key (record_id, owner_id) references public.records (id, owner_id) on delete cascade
);

create table public.runs (
  id text primary key default 'run_' || left(replace(gen_random_uuid()::text, '-', ''), 12)
    check (id ~ '^run_[0-9a-f]{12}$'),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  actor text not null check (char_length(actor) between 1 and 200),
  status text not null default 'open' check (status in ('open', 'done', 'undone')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (id, owner_id)
);

create table public.notes (
  id text primary key default 'note_' || left(replace(gen_random_uuid()::text, '-', ''), 12)
    check (id ~ '^note_[0-9a-f]{12}$'),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('summary', 'daily', 'note')),
  title text not null check (char_length(title) between 1 and 300),
  body text not null default '' check (char_length(body) <= 20000),
  day date,
  record_id text,
  project_id text,
  source_id text, -- with external_id, set on an imported note
  external_id text check (char_length(external_id) between 1 and 300),
  version int not null default 1 check (version >= 1),
  written_by text not null check (char_length(written_by) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((source_id is null) = (external_id is null)),
  check (kind <> 'daily' or source_id is null),
  check ((kind = 'daily') = (day is not null)),
  check (kind <> 'summary' or record_id is not null),
  unique (owner_id, day),
  unique (source_id, external_id),
  unique (id, owner_id),
  foreign key (source_id, owner_id) references public.sources (id, owner_id),
  foreign key (record_id, owner_id) references public.records (id, owner_id) on delete cascade,
  foreign key (project_id, owner_id) references public.projects (id, owner_id) on delete set null (project_id)
);

create table public.note_versions (
  note_id text not null,
  version int not null check (version >= 1),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  body text not null check (char_length(body) <= 20000),
  written_by text not null check (char_length(written_by) between 1 and 200),
  run_id text,
  created_at timestamptz not null default now(),
  primary key (note_id, version),
  foreign key (note_id, owner_id) references public.notes (id, owner_id) on delete cascade,
  foreign key (run_id, owner_id) references public.runs (id, owner_id)
);

create table public.memories (
  id text primary key default 'mem_' || left(replace(gen_random_uuid()::text, '-', ''), 12)
    check (id ~ '^mem_[0-9a-f]{12}$'),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('preference', 'fact', 'decision', 'instruction')),
  statement text not null check (char_length(statement) between 1 and 300),
  about text check (char_length(about) <= 100),
  project_id text,
  applies_when text check (char_length(applies_when) <= 200),
  basis text not null check (basis in ('entered', 'stated', 'observed', 'inferred')),
  status text not null check (status in ('active', 'proposed', 'replaced', 'withdrawn')),
  valid_from date,
  version int not null default 1 check (version >= 1),
  written_by text not null check (char_length(written_by) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (project_id, owner_id) references public.projects (id, owner_id) on delete set null (project_id)
);

create table public.memory_versions (
  memory_id text not null,
  version int not null check (version >= 1),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('preference', 'fact', 'decision', 'instruction')),
  statement text not null check (char_length(statement) between 1 and 300),
  about text check (char_length(about) <= 100),
  project_id text, -- no foreign key: deleting a project must not rewrite history
  applies_when text check (char_length(applies_when) <= 200),
  basis text not null check (basis in ('entered', 'stated', 'observed', 'inferred')),
  status text not null check (status in ('active', 'proposed', 'replaced', 'withdrawn')),
  valid_from date,
  reason text check (char_length(reason) <= 500),
  written_by text not null check (char_length(written_by) between 1 and 200),
  run_id text,
  created_at timestamptz not null default now(),
  primary key (memory_id, version),
  foreign key (memory_id, owner_id) references public.memories (id, owner_id) on delete cascade,
  foreign key (run_id, owner_id) references public.runs (id, owner_id)
);

create table public.memory_evidence (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  memory_id text not null,
  version int not null check (version >= 1),
  record_id text,
  part_id bigint,
  quote text check (char_length(quote) <= 1000),
  reported_by text check (char_length(reported_by) <= 200),
  reported_at timestamptz not null default now(),
  -- Either a quote from a part, or something a client reported from a live chat.
  check (
    num_nonnulls(record_id, part_id, quote) = 3
    or (num_nonnulls(record_id, part_id, quote) = 0 and reported_by is not null)
  ),
  foreign key (memory_id, owner_id) references public.memories (id, owner_id) on delete cascade,
  foreign key (memory_id, version) references public.memory_versions (memory_id, version) on delete cascade,
  -- The record is part of the key, so the part must belong to it.
  foreign key (part_id, record_id, owner_id) references public.parts (id, record_id, owner_id) on delete cascade
);

create table public.operations (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  run_id text,
  actor text not null check (char_length(actor) between 1 and 200),
  action text not null check (char_length(action) between 1 and 40),
  target_type text not null check (target_type in ('note', 'memory')),
  target_id text not null,
  from_version int, -- null: the operation created the target
  to_version int not null,
  undone_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (run_id, owner_id) references public.runs (id, owner_id)
);

create index records_project_id_idx on public.records (project_id);
create index notes_record_id_idx on public.notes (record_id);
create index notes_project_id_idx on public.notes (project_id);
create index memories_project_id_idx on public.memories (project_id);
create index memory_evidence_memory_id_idx on public.memory_evidence (memory_id, version);
create index memory_evidence_part_id_idx on public.memory_evidence (part_id);
create index operations_run_id_idx on public.operations (run_id);

-- Full-text search. 'simple' because the text mixes Hindi and English. A query must repeat the expression
-- exactly to use the index. A tsvector tops out at 1 MB, so only the start of a very long part is indexed.
create index parts_search_idx on public.parts using gin (to_tsvector('simple', left(text, 100000)));
create index records_search_idx on public.records using gin (to_tsvector('simple', title));
create index notes_search_idx on public.notes using gin (to_tsvector('simple', title || ' ' || body));
create index memories_search_idx on public.memories using gin (to_tsvector('simple', statement));

do $$
declare
  app_table text;
begin
  foreach app_table in array array['projects', 'sources', 'records', 'parts', 'runs', 'notes', 'note_versions',
    'memories', 'memory_versions', 'memory_evidence', 'operations'] loop
    execute format('alter table public.%I enable row level security', app_table);
    execute format('alter table public.%I force row level security', app_table);
    execute format('grant select on public.%I to authenticated', app_table);
  end loop;

  -- Readable by the owner, through the app or an AI client.
  foreach app_table in array array['projects', 'records', 'parts', 'notes', 'note_versions', 'memories',
    'memory_versions', 'memory_evidence'] loop
    execute format('create policy owner_reads on public.%I for select to authenticated
      using (owner_id = (select auth.uid()))', app_table);
  end loop;

  -- Readable by the app only.
  foreach app_table in array array['sources', 'runs', 'operations'] loop
    execute format('create policy app_reads on public.%I for select to authenticated
      using (owner_id = (select auth.uid()) and not (select private.is_ai_client()))', app_table);
  end loop;

  -- The only tables written directly, and only by the app. Everything else goes through checked functions.
  foreach app_table in array array['projects', 'sources'] loop
    execute format('create policy app_inserts on public.%I for insert to authenticated
      with check (owner_id = (select auth.uid()) and not (select private.is_ai_client()))', app_table);
    execute format('create policy app_updates on public.%I for update to authenticated
      using (owner_id = (select auth.uid()) and not (select private.is_ai_client()))
      with check (owner_id = (select auth.uid()) and not (select private.is_ai_client()))', app_table);
    execute format('create policy app_deletes on public.%I for delete to authenticated
      using (owner_id = (select auth.uid()) and not (select private.is_ai_client()))', app_table);
    execute format('grant delete on public.%I to authenticated', app_table);
  end loop;
end;
$$;

-- Column grants: ids, owners and creation times come from the database.
grant insert (name, folders), update (name, folders) on public.projects to authenticated;
grant insert (kind, bookmark, last_synced_at, last_error, paused),
  update (kind, bookmark, last_synced_at, last_error, paused) on public.sources to authenticated;

-- Sign-up hook. Only the OpenAI accounts listed here can create a user; an empty table lets nobody in.
create table private.allowed_subjects (
  subject text primary key
);
alter table private.allowed_subjects enable row level security;
alter table private.allowed_subjects force row level security;

-- The server sets app_metadata.provider. user_metadata is caller-controlled on an email sign-up, so its sub
-- counts only once the provider says it came from OpenAI. identities is still empty at this point.
create function private.reject_uninvited_signup(event jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  if event #>> '{user,app_metadata,provider}' = 'custom:openai' and exists (
    select 1 from private.allowed_subjects where subject = event #>> '{user,user_metadata,sub}'
  ) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'This account is not allowed here.'));
end;
$$;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.reject_uninvited_signup(jsonb) to supabase_auth_admin;

-- The auth server adds a sign-in to an existing account with the same email without calling the hook,
-- so every identity is checked too.
create function private.reject_uninvited_identity() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.provider = 'custom:openai'
    and exists (select 1 from private.allowed_subjects where subject = new.provider_id) then
    return new;
  end if;
  raise exception using errcode = '42501', message = 'This account is not allowed here.';
end;
$$;
create trigger reject_uninvited_identity before insert or update of provider, provider_id, user_id on auth.identities
  for each row execute function private.reject_uninvited_identity();
