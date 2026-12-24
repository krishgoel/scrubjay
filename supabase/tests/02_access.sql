begin;
create extension if not exists pgtap with schema extensions;
select plan(22);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

-- One row of everything, owned by A.
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true);
insert into public.projects (id, name) values ('proj_000000000001', 'Garden');
insert into public.sources (id, kind) values ('src_000000000001', 'claude');
insert into public.records (id, source_id, external_id, kind, project_id, started_at)
  values ('rec_000000000001', 'src_000000000001', 'x1', 'conversation', 'proj_000000000001', now());
insert into public.parts (record_id, external_id, position, role, text) values ('rec_000000000001', 'p1', 0, 'user', 'hello');
insert into public.runs (id, actor, status) values ('run_000000000001', 'routine', 'done');
insert into public.notes (id, kind, title, record_id, written_by) values ('note_000000000001', 'summary', 'Summary', 'rec_000000000001', 'routine');
insert into public.note_versions (note_id, version, title, body, written_by) values ('note_000000000001', 1, 'Summary', '', 'routine');
insert into public.memories (id, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 'fact', 'Water on Fridays', 'stated', 'active', 'owner');
insert into public.memory_versions (memory_id, version, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 1, 'fact', 'Water on Fridays', 'stated', 'active', 'owner');
insert into public.memory_evidence (memory_id, version, reported_by) values ('mem_000000000001', 1, 'owner');
insert into public.operations (run_id, actor, action, target_type, target_id, to_version)
  values ('run_000000000001', 'routine', 'create', 'note', 'note_000000000001', 1);

-- Every table in public, so a new one cannot be forgotten.
create temp table tables as
  select c.oid, c.relname as name from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p');
grant select on tables to authenticated;

create function pg_temp.visible(table_name text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I', table_name) into n;
  return n;
end $$;

-- Statements that got through: anything that touched a row, or a truncate or insert that was not refused.
create function pg_temp.writes_that_work() returns setof text language plpgsql as $$
declare
  statement text;
  n bigint;
begin
  for statement in
    select format('insert into public.%I default values', name) from tables
    union all select format('delete from public.%I', name) from tables
    union all select format('truncate public.%I cascade', name) from tables
    union all select format('update public.%I set %I = %I', t.name, a.attname, a.attname)
      from tables t join pg_attribute a on a.attrelid = t.oid
      where a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity = ''
  loop
    begin
      execute statement;
      get diagnostics n = row_count;
      if n > 0 or statement ~ '^(insert|truncate)' then return next statement; end if;
    exception
      when insufficient_privilege then null;
      when others then return next statement || ' -> ' || sqlerrm;
    end;
  end loop;
end $$;

grant execute on function pg_temp.visible(text), pg_temp.writes_that_work() to authenticated;
set local role authenticated;

-- A's AI client.
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated","client_id":"example-client"}', true);
select results_eq(
  $$select name::text collate "default" from tables where pg_temp.visible(name) > 0 order by 1$$,
  array['memories', 'memory_evidence', 'memory_versions', 'note_versions', 'notes', 'parts', 'projects', 'records'],
  'an AI client reads the library but never sources, runs or operations');
select is_empty('select * from pg_temp.writes_that_work()', 'an AI client cannot update, delete or truncate anything');
select throws_ok($$insert into public.projects (name) values ('x')$$, '42501', null, 'an AI client cannot add a project');
select throws_ok($$insert into public.sources (kind) values ('grok')$$, '42501', null, 'an AI client cannot add a source');

-- The claim being there is what counts, whatever it holds.
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated","client_id":null}', true);
select is_empty('select * from public.sources', 'a null client_id is still an AI client');
select throws_ok($$insert into public.projects (name) values ('x')$$, '42501', null, 'a null client_id cannot write');
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated","client_id":""}', true);
select is_empty('select * from public.sources', 'an empty client_id is still an AI client');
select throws_ok($$insert into public.projects (name) values ('x')$$, '42501', null, 'an empty client_id cannot write');

-- The app's own session.
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true);
select is((select count(*) from tables where pg_temp.visible(name) = 1), (select count(*) from tables), 'the app reads all of its own rows');
select is_empty(
  $q$select s from pg_temp.writes_that_work() s where s !~ $re$public\.(projects|sources)\y$re$$q$,
  'the app cannot write records, parts, notes, memories or their history directly');
select lives_ok($$insert into public.projects (name) values ('Kitchen')$$, 'the app adds a project');
select isnt_empty($$update public.projects set name = 'Shed' where name = 'Kitchen' returning 1$$, 'the app renames a project');
select isnt_empty($$delete from public.projects where name = 'Shed' returning 1$$, 'the app deletes a project');
select lives_ok($$insert into public.sources (kind) values ('grok')$$, 'the app adds a source');
select isnt_empty($$update public.sources set paused = true where kind = 'grok' returning 1$$, 'the app pauses a source');
select isnt_empty($$delete from public.sources where kind = 'grok' returning 1$$, 'the app deletes a source');

-- B, as the app and then as an AI client.
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-0000-0000-00000000000b","role":"authenticated"}', true);
select is_empty($$select name from tables where pg_temp.visible(name) > 0$$, 'a second user sees nothing');
select is_empty('select * from pg_temp.writes_that_work() s where s !~ $re$^insert into public\.(projects|sources) $re$',
  'a second user cannot change the first user''s rows');
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-0000-0000-00000000000b","role":"authenticated","client_id":"example-client"}', true);
select is_empty($$select name from tables where pg_temp.visible(name) > 0$$, 'a second user''s AI client sees nothing');

reset role;
select throws_ok($$update public.records set url = 'javascript:alert(1)'$$, '23514', null, 'a record cannot link to a script');
select throws_ok(
  $$insert into public.records (owner_id, source_id, external_id, kind, started_at)
    values ('bbbbbbbb-0000-0000-0000-00000000000b', 'src_000000000001', 'x2', 'meeting', now())$$,
  '23503', null, 'a row cannot point at another owner''s row');
select lives_ok($$delete from auth.users where id = 'aaaaaaaa-0000-0000-0000-00000000000a'$$, 'deleting an account removes its data');

select * from finish();
rollback;
