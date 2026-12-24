begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

-- The payload's shape at sign-up: the server sets app_metadata; identities is still empty.
create function pg_temp.hook(provider text, metadata jsonb) returns text language sql as $$
  select coalesce(private.reject_uninvited_signup(jsonb_build_object('user', jsonb_build_object(
    'app_metadata', jsonb_build_object('provider', provider, 'providers', jsonb_build_array(provider)),
    'user_metadata', metadata,
    'identities', '[]'::jsonb
  ))) #>> '{error,http_code}', 'allowed')
$$;

delete from private.allowed_subjects;
select is(pg_temp.hook('custom:openai', '{"sub":"subject-owner"}'), '403', 'an empty table lets nobody in');

insert into private.allowed_subjects values ('subject-owner');
select is(pg_temp.hook('custom:openai', '{"sub":"subject-owner"}'), 'allowed', 'the allowed OpenAI subject gets in');
select is(pg_temp.hook('custom:openai', '{"sub":"subject-stranger"}'), '403', 'another subject is rejected');
select is(pg_temp.hook('custom:openai', '{"provider_id":"subject-owner"}'), '403', 'a missing sub is rejected');
select is(pg_temp.hook('custom:other', '{"sub":"subject-owner"}'), '403', 'another provider is rejected');
select is(
  pg_temp.hook('email', '{"sub":"subject-owner","provider":"custom:openai","app_metadata":{"provider":"custom:openai"}}'),
  '403', 'an email sign-up that claims the subject in its own metadata is rejected');
select is(private.reject_uninvited_signup('{}') #>> '{error,http_code}', '403', 'an empty payload is rejected');

set local role anon;
select throws_ok($$select private.reject_uninvited_signup('{}')$$, '42501', null, 'anon cannot run the hook');
set local role authenticated;
select throws_ok($$insert into private.allowed_subjects values ('mallory')$$, '42501', null, 'a session cannot allow itself');
reset role;
select ok(has_function_privilege('supabase_auth_admin', 'private.reject_uninvited_signup(jsonb)', 'execute')
  and has_schema_privilege('supabase_auth_admin', 'private', 'usage'), 'the auth server can run the hook');

select * from finish();
rollback;
