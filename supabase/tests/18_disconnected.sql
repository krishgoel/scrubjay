-- An AI client's token works only while the owner's consent for that client stands, so Disconnect is immediate
-- and a code held back through it is worth nothing. Asked of the function PostgREST runs before every request.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');
insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, token_endpoint_auth_method)
values ('cccccccc-0000-0000-0000-00000000000c', 'dynamic', 'http://localhost/cb', 'authorization_code', 'none');

create function pg_temp.ask(claims jsonb default '{}') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', 'aaaaaaaa-0000-0000-0000-00000000000a',
    'role', 'authenticated', 'client_id', 'cccccccc-0000-0000-0000-00000000000c') || claims)::text, true);
  perform set_config('request.method', 'POST', true);
  perform set_config('request.path', '/rpc/search', true);
  perform public.check_request();
end;
$$;
create function pg_temp.consent(who text) returns void language sql security definer as $$
  insert into auth.oauth_consents (id, user_id, client_id, scopes)
  values (gen_random_uuid(), (repeat(who, 8) || '-0000-0000-0000-00000000000' || who)::uuid,
    'cccccccc-0000-0000-0000-00000000000c', 'email')
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

select throws_ok('select pg_temp.ask()', 'PT403', null, 'never approved');
select pg_temp.consent('b');
select throws_ok('select pg_temp.ask()', 'PT403', null, 'another owner''s approval of the same app is not this one''s');
select pg_temp.consent('a');
select lives_ok('select pg_temp.ask()', 'approved');
reset role;
update auth.oauth_consents set revoked_at = now() where user_id = 'aaaaaaaa-0000-0000-0000-00000000000a';
set local role authenticated;
select throws_ok('select pg_temp.ask()', 'PT403', null, 'disconnected');
reset role;
update auth.oauth_consents set revoked_at = null, granted_at = now();
set local role authenticated;
select lives_ok('select pg_temp.ask()', 'and approved again');

select throws_ok(format('select pg_temp.ask(%L)', c), 'PT403', null, 'refused: ' || c::text)
from unnest(array['{"client_id":""}', '{"client_id":"not-a-uuid"}', '{"client_id":null}', '{"client_id":7}',
  '{"sub":"nobody"}']::jsonb[]) c;
select lives_ok($$select set_config('request.jwt.claims',
  '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true), public.check_request()$$,
  'the owner''s own token needs no approval');
select ok(not has_table_privilege('authenticated', 'auth.oauth_consents', 'select'),
  'and no session reads the approvals');

select * from finish();
rollback;
