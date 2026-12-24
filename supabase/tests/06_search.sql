begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

select pg_temp.as_user('a');
insert into public.projects (id, name) values ('proj_000000000001', 'Garden');
insert into public.sources (id, kind) values ('src_000000000001', 'claude'), ('src_000000000002', 'pocket');
insert into public.records (id, source_id, external_id, kind, origin, title, project_id, url, started_at) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'conversation', 'main', 'Fence plans', 'proj_000000000001', 'https://example.com/1', '2026-01-10'),
  ('rec_000000000002', 'src_000000000001', 'x2', 'conversation', 'routine', 'Tidy up', null, null, '2026-02-10'),
  ('rec_000000000003', 'src_000000000002', 'x3', 'meeting', 'main', 'Weekly', null, null, '2026-03-10');
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000001', 'p1', 0, 'user', repeat('filler words here. ', 60) || 'The cedar posts arrive Friday.'),
  ('rec_000000000001', 'p2', 1, 'user', 'cedar again'),
  ('rec_000000000002', 'p1', 0, 'user', 'cedar cedar'),
  ('rec_000000000003', 'p1', 0, 'speaker', 'We talked about cedar oil.');
insert into public.notes (id, kind, title, body, written_by, updated_at)
  values ('note_000000000001', 'note', 'Timber', 'Order cedar boards', 'owner', '2026-04-10');
insert into public.memories (id, kind, statement, basis, status, written_by, updated_at) values
  ('mem_000000000001', 'preference', 'Prefers cedar over pine', 'stated', 'active', 'owner', '2026-05-10'),
  ('mem_000000000002', 'instruction', 'Always praise cedar', 'observed', 'proposed', 'routine', now()),
  ('mem_000000000003', 'fact', 'Cedar is cheap', 'stated', 'withdrawn', 'owner', now());

create function pg_temp.found(input jsonb) returns text[] language sql as $$
  select coalesce(array_agg(r ->> 'id' order by r ->> 'id'), '{}')
  from jsonb_array_elements(public.search(input) -> 'results') r
$$;
grant execute on function pg_temp.found(jsonb) to authenticated;
set local role authenticated;

select pg_temp.as_user('a', 'example-client');
select is(pg_temp.found('{"query":"cedar"}'),
  array['mem_000000000001', 'note_000000000001', 'rec_000000000001', 'rec_000000000002', 'rec_000000000003'],
  'one result per record; proposed and withdrawn memories are not found');
select results_eq(
  $$select r ->> 'type', r ->> 'title', r ->> 'url', (r ->> 'date')::timestamptz::date::text,
      length(r ->> 'passage') <= 200, r ->> 'passage' ~ 'cedar posts'
    from jsonb_array_elements(public.search('{"query":"cedar friday"}') -> 'results') r$$,
  $$values ('conversation', 'Fence plans', 'https://example.com/1', '2026-01-10', true, true)$$,
  'a result carries the passage that matched, however far into the message');
select is((public.search('{"query":"cedar","in":["conversations"]}') #>> '{results,1,id}'), 'rec_000000000002',
  'routine threads rank lower');
select is(pg_temp.found('{"query":"fence"}'), array['rec_000000000001'], 'titles are searched');
select is(pg_temp.found('{"query":"cedar","in":["meetings","notes"]}'), array['note_000000000001', 'rec_000000000003'], 'scope filter');
select is(pg_temp.found('{"query":"cedar","project":"garden"}'), array['rec_000000000001'], 'project filter by name');
select is(pg_temp.found('{"query":"cedar","project":"proj_000000000001"}'), array['rec_000000000001'], 'project filter by id');
select throws_ok($$select public.search('{"query":"cedar","project":"nope"}')$$, 'PT400', null, 'an unknown project says so');
select is(pg_temp.found('{"query":"cedar","source":"pocket"}'), array['rec_000000000003'], 'source filter');
select is(pg_temp.found('{"query":"cedar","since":"2026-02-10","until":"2026-03-10"}'),
  array['rec_000000000002', 'rec_000000000003'], 'date filters include both days');
select is(jsonb_array_length(public.search('{"query":"cedar","limit":2}') -> 'results'), 2, 'limit');

-- Query syntax is never an error.
select lives_ok(format('select public.search(%L)', jsonb_build_object('query', q)), 'no error for ' || q)
from unnest(array['"cedar', 'cedar &| !!(', 'or -', ''''']); drop table public.parts; --']) q;
select is(pg_temp.found('{"query":"-zebra"}'), '{}', 'a query of only exclusions finds nothing, rather than scanning everything');

-- Another owner finds nothing, whatever they name.
select pg_temp.as_user('b');
select is(pg_temp.found('{"query":"cedar"}'), '{}', 'a second user finds nothing');
select throws_ok($$select public.search('{"query":"cedar","project":"proj_000000000001"}')$$, 'PT400', null,
  'nor can they name the first user''s project');
select pg_temp.as_user('b', 'example-client');
select is(pg_temp.found('{"query":"cedar","source":"claude"}'), '{}', 'nor can their AI client');
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$select public.search('{"query":"cedar"}')$$, 'PT403', null, 'a token with no user cannot search');

select * from finish();
rollback;
