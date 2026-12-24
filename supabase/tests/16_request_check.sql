-- What an AI client's token reaches over HTTP. The requests go to the running PostgREST, so this checks the
-- setting as well as the function. Nothing here needs data: a refusal comes before any table is read.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists http with schema extensions;
select plan(19);

-- Signed with the local stack's own secret.
create function pg_temp.token(claims jsonb) returns text language sql as $$
  select body || '.' || rtrim(translate(encode(extensions.hmac(body, current_setting('app.settings.jwt_secret'), 'sha256'),
    'base64'), E'+/\n', '-_'), '=')
  from (select string_agg(rtrim(translate(encode(convert_to(part, 'utf8'), 'base64'), E'+/\n', '-_'), '='), '.' order by n) as body
    from unnest(array['{"alg":"HS256","typ":"JWT"}', (claims || jsonb_build_object('role', 'authenticated',
      'sub', 'aaaaaaaa-0000-0000-0000-00000000000a', 'exp', extract(epoch from now())::int + 600))::text])
      with ordinality u(part, n)) x
$$;
create function pg_temp.ask(method text, path text, claims jsonb default '{"client_id":"client-1"}',
  prefer text[] default '{}', body text default '{"input":{"query":"x"}}') returns extensions.http_response language sql as $$
  select extensions.http((method, 'http://supabase_rest_scrubjay:3000' || path,
    array[extensions.http_header('Authorization', 'Bearer ' || pg_temp.token(claims))]
      || array(select extensions.http_header('Prefer', p) from unnest(prefer) p),
    case when method in ('POST', 'PATCH') then 'application/json' end,
    case when method in ('POST', 'PATCH') then body end)::extensions.http_request)
$$;

-- 18_disconnected.sql covers the approval; here, that PostgREST asks for it.
select ok((select status = 403 and content like '%not connected%' from pg_temp.ask('POST', '/rpc/search')),
  'a tool is refused to an app the owner has not approved');
select is((pg_temp.ask('GET', '/memories', '{}')).status, 200, 'the app reads tables');

-- Each is well formed, so only the check stands in its way.
select is((pg_temp.ask(m, p, body => b)).status, 403, 'refused: ' || m || ' ' || p)
from (values ('GET', '/memories', null), ('GET', '/records?select=id', null), ('GET', '/rpc/search?input=%7B%7D', null),
  ('POST', '/rpc/approve_memory', '{"memory_id":"mem_000000000001","version":1}'),
  ('POST', '/rpc/import_records', '{"source_kind":"codex"}'), ('DELETE', '/projects?id=eq.x', null),
  ('POST', '/projects', '{"name":"x"}'), ('PATCH', '/projects?id=eq.x', '{"name":"x"}')) v(m, p, b);
select is((pg_temp.ask('HEAD', '/memories', prefer => '{count=planned}')).status, 403, 'refused: a planned count');
select is((pg_temp.ask('GET', '/memories', prefer => '{count=exact,count=estimated}')).status, 403,
  'refused: a repeated Prefer header');
-- Odd spellings of an allowed path reach nothing: they are refused or are no such thing.
select ok((pg_temp.ask('POST', p)).status in (403, 404), 'not reached: POST ' || p)
from unnest(array['//rpc/search', '/rpc//search', '/rpc/search/', '/RPC/search', '/rpc/Search']) p;
select ok((select status <> 200 or content not like '%memories%' from pg_temp.ask('GET', '/')),
  'the schema is not described');
select ok((select coalesce(content, '') = '' from pg_temp.ask('OPTIONS', '/memories')), 'and OPTIONS tells nothing');

select * from finish();
rollback;
