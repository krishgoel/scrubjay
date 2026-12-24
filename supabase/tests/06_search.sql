begin;
create extension if not exists pgtap with schema extensions;
select plan(34);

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
-- A word only in a title, only in a note and only in a memory.
select is(pg_temp.found(jsonb_build_object('query', q)), '{}', 'nor by ' || q) from unnest(array['fence', 'timber', 'pine']) q;
select throws_ok($$select public.search('{"query":"cedar","project":"proj_000000000001"}')$$, 'PT400', null,
  'nor can they name the first user''s project');
select pg_temp.as_user('b', 'example-client');
select is(pg_temp.found('{"query":"cedar","source":"claude"}'), '{}', 'nor can their AI client');
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$select public.search('{"query":"cedar"}')$$, 'PT403', null, 'a token with no user cannot search');

-- Phrases are checked, and negated ones only exclude what holds them.
reset role;
select pg_temp.as_user('a');
insert into public.records (id, source_id, external_id, kind, origin, started_at) values
  ('rec_00000000000a', 'src_000000000001', 'old', 'conversation', 'main', '2025-01-01'),
  ('rec_00000000000b', 'src_000000000001', 'main', 'conversation', 'main', '2025-06-01'),
  ('rec_00000000000c', 'src_000000000001', 'chores', 'conversation', 'routine', '2026-06-01');
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_00000000000a', 'near', 0, 'user', 'a follow-up about the heart of the oak'),
  ('rec_00000000000a', 'apart', 1, 'user', 'of all the things, follow me up'),
  ('rec_00000000000b', 'p', 0, 'user', 'walnut walnut');
insert into public.parts (record_id, external_id, position, role, text)
  select 'rec_00000000000c', 'w' || i, i, 'user', 'walnut' from generate_series(1, 500) i;
set local role authenticated;
select results_eq($$select r ->> 'passage' ~ 'heart of the oak' from jsonb_array_elements(
  public.search('{"query":"\"of the\""}') -> 'results') r$$, array[true], 'a phrase matches only adjacent words');
select is(pg_temp.found('{"query":"follow-up"}'), array['rec_00000000000a'], 'a hyphenated word matches');
select is(pg_temp.found('{"query":"things -\"of the\""}'), array['rec_00000000000a'],
  'a negated phrase keeps messages with the words apart');
select is(pg_temp.found('{"query":"heart -\"of the\""}'), '{}', 'and drops those with the phrase');
select ok('rec_00000000000b' = any(pg_temp.found('{"query":"walnut"}')),
  'routine threads do not push the main conversation out of the newest matches');
select is(jsonb_array_length(public.search('{"query":"walnut","limit":500}') -> 'results'), 2, 'one result per record');
reset role;
insert into public.memories (kind, statement, basis, status, written_by)
  select 'fact', 'maple ' || i, 'stated', 'active', 'owner' from generate_series(1, 25) i;
-- Long messages that hold the words but not the phrase. Checking every one takes far longer than the limit.
insert into public.parts (record_id, external_id, position, role, text)
  select 'rec_00000000000a', 'long' || i, i, 'user', 'birch ' || repeat('of x the y ', 9000)
  from generate_series(1, 300) i;
insert into public.parts (record_id, external_id, position, role, text)
  select 'rec_00000000000b', 'short' || i, i, 'user', 'birch of x the y' from generate_series(1, 500) i;
set local role authenticated;
select is(jsonb_array_length(public.search('{"query":"maple","limit":500}') -> 'results'), 20, 'at most 20 results');
set local statement_timeout = '1500ms';
select is(pg_temp.found('{"query":"birch \"of the\""}'), '{}', 'a phrase search checks only the newest matches');
set local statement_timeout = 0;

reset role;
insert into public.parts (record_id, external_id, position, role, text)
  values ('rec_00000000000a', 'emoji', 900, 'user', 'cypress ' || repeat('🌲 ', 150));
set local role authenticated;
-- core counts a passage as JavaScript does, where an emoji is two.
select ok(length(p) + regexp_count(p, '[\U00010000-\U0010FFFF]') between 100 and 200, 'a passage of emoji fits core''s limit')
from (select public.search('{"query":"cypress"}') #>> '{results,0,passage}' as p) x;

-- Right after a first import the statistics say nothing, or that the table is empty. Run last: it clears it.
reset role;
delete from public.parts;
analyze public.parts;
insert into public.records (id, source_id, external_id, kind, started_at)
  select 'rec_1' || lpad(i::text, 11, '0'), 'src_000000000001', 'bulk' || i, 'conversation', '2024-01-01'
  from generate_series(1, 2000) i;
insert into public.parts (record_id, external_id, position, role, text)
  select 'rec_1' || lpad((1 + i % 2000)::text, 11, '0'), 'bulk' || i, i, 'user', 'the rowan ' || i
  from generate_series(1, 20000) i;
set local role authenticated;
set local statement_timeout = '600ms';
select is(jsonb_array_length(public.search('{"query":"the"}') -> 'results'), 8, 'fast while the table is recorded as empty');
reset role;
analyze public.parts;
analyze public.records;
set local role authenticated;
select is(jsonb_array_length(public.search('{"query":"the"}') -> 'results'), 8, 'and once it has been analyzed');
set local statement_timeout = 0;

select * from finish();
rollback;
