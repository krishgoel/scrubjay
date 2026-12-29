-- Read from the catalog, so a table or function added later is covered without editing this file.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

-- Stand-ins for what a later migration adds: the default privileges must leave them closed.
create table public.later_table (id bigint generated always as identity);
create table private.later_table (id bigint);
create function public.later_function() returns int language sql as 'select 1';
create function private.later_function() returns int language sql as 'select 1';

create temp view relations as
  select c.oid, c.relkind, format('%I.%I', n.nspname, c.relname) as name
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S');
create temp view functions as
  select p.oid, p.oid::regprocedure::text as name
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private');

select is_empty(
  $$select r.name from relations r join pg_class c on c.oid = r.oid
    where r.relkind in ('r', 'p') and r.name not like '%.later_table'
      and not (c.relrowsecurity and c.relforcerowsecurity)$$,
  'every table has row level security enabled and forced');
select is_empty(
  $$select name from relations where case when relkind = 'S'
      then has_sequence_privilege('anon', oid, 'USAGE, SELECT, UPDATE')
      else has_table_privilege('anon', oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
        or has_any_column_privilege('anon', oid, 'SELECT, INSERT, UPDATE, REFERENCES') end$$,
  'anon has no privilege on any table, view or sequence');
-- The one exception: PostgREST calls it before every request, anonymous ones included, and it only refuses.
select is_empty($$select name from functions where has_function_privilege('anon', oid, 'EXECUTE')
    and name <> 'check_request()'$$,
  'anon cannot execute any other function');
select is_empty(
  $$select nspname from pg_namespace where nspname in ('public', 'private')
      and has_schema_privilege('anon', oid, 'USAGE, CREATE')$$,
  'anon cannot use either schema');
select is_empty(
  $$select name from relations where relkind <> 'S'
      and has_table_privilege('authenticated', oid, 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')$$,
  'no session can truncate, reference, trigger or maintain anything');
select is_empty(
  $$select name from relations where name like '%.later_table%'
      and case when relkind = 'S' then has_sequence_privilege('authenticated', oid, 'USAGE, SELECT, UPDATE')
      else has_table_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE, DELETE') end$$,
  'a new table starts closed to sessions');
select is_empty(
  $$select name from functions where name like '%later_function%' and has_function_privilege('authenticated', oid, 'EXECUTE')$$,
  'a new function starts closed to sessions');

select is_empty(
  $$select r.name from relations r join pg_class c on c.oid = r.oid cross join (values ('anon'), ('authenticated')) s(role)
    where r.relkind in ('v', 'm')
      and (has_table_privilege(s.role, r.oid, 'SELECT, INSERT, UPDATE, DELETE')
        or has_any_column_privilege(s.role, r.oid, 'SELECT, INSERT, UPDATE'))
      and not coalesce((select option_value::boolean from pg_options_to_table(c.reloptions)
        where option_name = 'security_invoker'), false)$$,
  'no session reaches a view that skips the caller''s row level security');
-- A security definer function bypasses row level security, so each one a session may call is listed here.
select is_empty(
  $$select f.name from functions f join pg_proc p on p.oid = f.oid
    where p.prosecdef and f.name <> all (array['import_records(text,jsonb,jsonb)', 'search(jsonb)', 'remember(jsonb)',
      'revise_memory(jsonb)', 'write_note(jsonb)', 'private.ai_can_read(text)', 'approve_memory(text,integer,integer)',
      'get_pending(jsonb)', 'submit_run(jsonb)',
      'save_memory(jsonb)', 'save_note(jsonb)', 'save_project(jsonb)', 'forget_memory(text,integer)', 'undo_run(text)',
      'is_connected()', '"fetch"(jsonb)', 'library_size()', 'save_record(jsonb)', 'activity(jsonb)', 'sources_summary(jsonb)'])
      and (has_function_privilege('anon', f.oid, 'EXECUTE') or has_function_privilege('authenticated', f.oid, 'EXECUTE'))$$,
  'sessions call no unlisted security definer function');
select is_empty(
  $$select f.name from functions f join pg_proc p on p.oid = f.oid
    where p.prosecdef and not coalesce(p.proconfig @> array['search_path=""'], false)$$,
  'every security definer function has an empty search_path');
select is_empty(
  $$select r.name || '.' || a.attname from relations r join pg_attribute a on a.attrelid = r.oid
    where r.relkind <> 'S' and a.attname in ('id', 'owner_id', 'created_at') and not a.attisdropped
      and has_column_privilege('authenticated', r.oid, a.attnum, 'INSERT, UPDATE')$$,
  'no session chooses an id, an owner or a creation time');
select is_empty(
  $$select name from relations where name like 'private.%' and relkind <> 'S'
      and (has_table_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE, DELETE')
        or has_any_column_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE'))$$,
  'no session can read or change private tables, the allowed subjects included');

select * from finish();
rollback;
