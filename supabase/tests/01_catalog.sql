-- Read from the catalog, so a table or function added later is covered without editing this file.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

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
select is_empty($$select name from functions where has_function_privilege('anon', oid, 'EXECUTE')$$,
  'anon cannot execute any function');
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

select * from finish();
rollback;
