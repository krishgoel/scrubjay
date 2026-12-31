begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into private.allowed_subjects values ('legacy-subject');
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'old@example.com'),
  ('cccccccc-0000-0000-0000-00000000000c', 'unlinked@example.com');
insert into auth.identities (user_id, provider, provider_id, identity_data)
values ('aaaaaaaa-0000-0000-0000-00000000000a', 'custom:openai', 'legacy-subject', '{}');

create function pg_temp.google_signup(verified boolean) returns text language sql as $$
  select coalesce(private.reject_uninvited_signup(jsonb_build_object('user', jsonb_build_object(
    'app_metadata', jsonb_build_object('provider', 'google'),
    'user_metadata', jsonb_build_object('sub', 'new-google', 'email_verified', verified)
  ))) #>> '{error,http_code}', 'allowed')
$$;

select is(pg_temp.google_signup(true), '403', 'Google enrollment is off by default');
insert into private.hosted_google_signup default values;
select is(pg_temp.google_signup(true), 'allowed', 'an enabled deployment accepts a verified Google signup');
select is(pg_temp.google_signup(false), '403', 'unverified Google identities cannot enroll');
select throws_ok(
  $$insert into auth.identities (user_id, provider, provider_id, identity_data)
    values ('aaaaaaaa-0000-0000-0000-00000000000a', 'google', 'old-google', '{"email":"old@example.com","email_verified":true}')$$,
  '42501', 'This account is not allowed here.', 'a matching email cannot attach Google to a legacy library');
select throws_ok(
  $$insert into auth.identities (user_id, provider, provider_id, identity_data)
    values ('cccccccc-0000-0000-0000-00000000000c', 'google', 'unlinked-google', '{"email_verified":true}')$$,
  '42501', 'This account is not allowed here.', 'a legacy account without an identity is not a new signup');
insert into auth.users (id, email, raw_app_meta_data) values
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'new@example.com', '{"provider":"google"}');
select lives_ok(
  $$insert into auth.identities (user_id, provider, provider_id, identity_data)
    values ('bbbbbbbb-0000-0000-0000-00000000000b', 'google', 'new-google', '{"email":"new@example.com","email_verified":true}')$$,
  'a fresh verified Google account can sign up');
insert into private.approved_google_links (owner_id, subject)
values ('aaaaaaaa-0000-0000-0000-00000000000a', 'old-google');
insert into auth.users (id, email, raw_app_meta_data) values
  ('dddddddd-0000-0000-0000-00000000000d', 'changed@example.com', '{"provider":"google"}');
select throws_ok(
  $$insert into auth.identities (user_id, provider, provider_id, identity_data)
    values ('dddddddd-0000-0000-0000-00000000000d', 'google', 'old-google', '{"email_verified":true}')$$,
  '42501', 'This account is not allowed here.', 'a reserved Google subject cannot be assigned to a fresh owner');
select lives_ok(
  $$insert into auth.identities (user_id, provider, provider_id, identity_data)
    values ('aaaaaaaa-0000-0000-0000-00000000000a', 'google', 'old-google', '{"email":"old@example.com","email_verified":true}')$$,
  'an explicitly approved subject can use its existing owner id');
select throws_ok(
  $$update auth.identities set provider_id = 'different-google' where provider_id = 'new-google'$$,
  '42501', 'This account is not allowed here.', 'an established Google identity cannot change its subject');
select * from finish();
rollback;
