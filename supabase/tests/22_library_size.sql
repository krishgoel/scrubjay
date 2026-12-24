-- How full the hosted database is: the owner's app may ask, nobody else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

create function pg_temp.as_user(client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', 'aaaaaaaa-0000-0000-0000-00000000000a', 'role', 'authenticated', 'client_id', client))::text, true)
$$;
grant execute on all functions in schema pg_temp to authenticated;
select ok(not has_function_privilege('anon', 'public.library_size()', 'execute'), 'no session without a sign-in');
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok('select public.library_size()', 'PT403', null, 'signed out');
select pg_temp.as_user('client-1');
select throws_ok('select public.library_size()', 'PT403', null, 'an AI may not ask');
select pg_temp.as_user();
select ok((public.library_size() ->> 'bytes')::bigint > 1000000, 'the app gets the size in bytes');

select * from finish();
rollback;
