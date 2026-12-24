begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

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

-- The hook only sees new users. Linking a sign-in to an existing account (same email) skips it,
-- so the identity itself is checked. (The auth server writes as supabase_auth_admin, which a test
-- cannot become; the trigger fires for every role.)
insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'owner@example.com');
create function pg_temp.link(provider text, subject text) returns text language sql as $$
  select format('insert into auth.identities (user_id, provider, provider_id, identity_data) values (%L, %L, %L, %L)',
    'aaaaaaaa-0000-0000-0000-00000000000a', provider, subject,
    jsonb_build_object('sub', subject, 'email', 'owner@example.com'))
$$;
select throws_ok(pg_temp.link('custom:openai', 'subject-stranger'), '42501', 'This account is not allowed here.',
  'a stranger with the owner''s email cannot join the account');
select throws_ok(pg_temp.link('custom:other', 'subject-owner'), '42501', 'This account is not allowed here.',
  'another provider cannot join the account');
select throws_ok(pg_temp.link('email', 'aaaaaaaa-0000-0000-0000-00000000000a'), '42501', 'This account is not allowed here.',
  'an email identity cannot join the account');
select lives_ok(pg_temp.link('custom:openai', 'subject-owner'), 'the owner''s OpenAI identity is accepted');
select throws_ok($$update auth.identities set provider_id = 'subject-stranger'$$, '42501', 'This account is not allowed here.',
  'an identity cannot be changed to another subject');
select throws_ok($$update auth.identities set provider = 'custom:other'$$, '42501', 'This account is not allowed here.',
  'an identity cannot be changed to another provider');
delete from private.allowed_subjects;
select lives_ok($$update auth.identities set last_sign_in_at = now()$$, 'a later sign-in can still be recorded');
select throws_ok($$update auth.identities set user_id = user_id$$, '42501', 'This account is not allowed here.',
  'an identity that is no longer allowed cannot be moved');
set local role authenticated;
select throws_ok('select * from private.allowed_subjects', '42501', null, 'a session cannot read who is allowed');
reset role;

select * from finish();
rollback;
