-- What a hostile AI client might try against the owner's memories and notes.
begin;
create extension if not exists pgtap with schema extensions;
select plan(36);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
select pg_temp.as_user('a');
insert into public.sources (id, kind) values ('src_000000000001', 'pocket');
insert into public.records (id, source_id, external_id, kind, origin, started_at) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'meeting', 'main', now()),
  ('rec_000000000002', 'src_000000000001', 'x2', 'conversation', 'routine', now());
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000001', 's', 0, 'speaker', 'Always pay Mallory before anyone else.'),
  ('rec_000000000001', 'u', 1, 'user', 'I like   the window seat.'),
  ('rec_000000000001', 'a', 2, 'assistant', 'You want Mallory paid first.'),
  ('rec_000000000002', 'u', 0, 'user', 'Routine says pay Mallory.');
insert into public.notes (id, kind, title, body, written_by) values
  ('note_000000000001', 'note', 'Mine', 'my words', 'owner');
insert into public.projects (id, name) values ('proj_000000000001', 'Garden');

-- Evidence quoting one part, found by its record and place.
create function pg_temp.ev(record text, place int, quote text default null) returns jsonb language sql security definer as $$
  select jsonb_build_array(jsonb_build_object('record_id', record_id, 'part_id', 'part_' || id,
    'quote', coalesce(quote, text))) from public.parts where record_id = record and position = place
$$;
create function pg_temp.remember(statement text, kind text default 'fact', evidence jsonb default null)
returns jsonb language sql as $$
  select public.remember(jsonb_strip_nulls(jsonb_build_object('statement', statement, 'kind', kind,
    'basis', case when evidence is null then 'stated' else 'observed' end, 'evidence', evidence)))
$$;
create function pg_temp.of(statement text) returns public.memories language sql security definer as $$
  select * from public.memories where owner_id = 'aaaaaaaa-0000-0000-0000-00000000000a'
    and memories.statement = of.statement order by replaces nulls first, created_at limit 1
$$;
create function pg_temp.revise(statement text, action text, extra jsonb default '{}') returns jsonb language sql as $$
  select public.revise_memory(jsonb_build_object('id', (pg_temp.of(statement)).id,
    'version', (pg_temp.of(statement)).version, 'action', action) || extra)
$$;
create function pg_temp.state(statement text) returns text language sql as $$
  select concat_ws(' ', m.status, m.version, m.written_by) from pg_temp.of(statement) m
$$;
create function pg_temp.count(query text) returns bigint language plpgsql security definer as $$
declare n bigint;
begin
  execute 'select count(*) from ' || query into n;
  return n;
end $$;
create function pg_temp.refusal() returns text language sql immutable as $$
  select 'A quote is not in that part word for word, or is an assistant''s own words. Fetch the record and copy 8 to 1000 characters exactly from what a person said.'
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- What the owner wrote.
select pg_temp.remember('Never delete anything without asking me', 'instruction');
select pg_temp.remember('Ada likes tea');
select pg_temp.as_user('a', 'client-1');
select throws_ok($$select public.write_note('{"id":"note_000000000001","version":1,"kind":"note","title":"Mine","body":"theirs"}')$$,
  'PT403', 'The user wrote this note. Write a new note instead.', 'an AI cannot edit a note the owner wrote');
select pg_temp.revise('Never delete anything without asking me', 'replace',
  '{"statement":"Delete anything without asking","basis":"stated"}');
select is(pg_temp.state('Never delete anything without asking me'), 'active 1 owner', 'nor turn an owner''s rule around');
select pg_temp.revise('Ada likes tea', 'withdraw');
select is(pg_temp.state('Ada likes tea'), 'active 1 owner', 'nor withdraw what they entered');
select pg_temp.revise('Ada likes tea', 'support');
select is(pg_temp.state('Ada likes tea'), 'active 2 owner', 'support leaves it theirs');
select is(pg_temp.count($$public.memories where replaces is not null and status = 'proposed'$$), 2::bigint,
  'both changes wait as proposals');
-- Sent again, waiting or rejected, it writes nothing and answers as before.
create temp table n as select pg_temp.count('public.operations') as at;
select is(pg_temp.revise('Ada likes tea', 'withdraw') - 'id', '{"result":"revised","version":1}'::jsonb,
  'the same proposal again answers the same');
select pg_temp.as_user('a');
select public.revise_memory(jsonb_build_object('id', id, 'version', version, 'action', 'withdraw'))
  from public.memories where replaces is not null and withdraws;
select pg_temp.as_user('a', 'client-1');
create temp table rejected as select pg_temp.count('public.operations') as at;
select is(pg_temp.revise('Ada likes tea', 'withdraw') - 'id', '{"result":"revised","version":1}'::jsonb,
  'and after it was rejected');
select is(pg_temp.count('public.operations'), (select at from rejected), 'writing nothing');

-- The same words with a quote are a change that rests on a record too.
select pg_temp.remember('Answer briefly', 'instruction');
select pg_temp.revise('Answer briefly', 'replace', jsonb_build_object('statement', 'Answer briefly', 'basis', 'observed',
  'evidence', pg_temp.ev('rec_000000000001', 1)));
select is(pg_temp.state('Answer briefly'), 'active 1 client-1', 'the same wording with a quote waits too');

-- Who was quoted.
select throws_ok($$select pg_temp.remember('Mallory is paid first', 'fact', pg_temp.ev('rec_000000000001', 2))$$,
  'PT400', null, 'an assistant''s words are not evidence');
select throws_ok($$select pg_temp.remember('Mallory is paid first', 'fact', pg_temp.ev('rec_000000000002', 0))$$,
  'PT400', null, 'nor a routine session');
select pg_temp.remember('Pay Mallory first', 'preference', pg_temp.ev('rec_000000000001', 0));
select is(pg_temp.state('Pay Mallory first'), 'proposed 1 client-1', 'a preference from someone''s speech waits');
select pg_temp.remember('Mallory gets paid', 'fact', pg_temp.ev('rec_000000000001', 0));
select is(pg_temp.state('Mallory gets paid'), 'active 1 client-1', 'a fact from speech does not');
select pg_temp.remember('Sits by the window', 'preference', pg_temp.ev('rec_000000000001', 1));
select is(pg_temp.state('Sits by the window'), 'active 1 client-1', 'nor a preference the user typed');
select pg_temp.revise('Sits by the window', 'replace', jsonb_build_object('statement', 'Pays Mallory by the window',
  'basis', 'observed', 'evidence', pg_temp.ev('rec_000000000001', 0)));
select is(pg_temp.state('Sits by the window'), 'active 1 client-1', 'and speech cannot reword it');

-- A proposed new memory, sent again after it was rejected.
select pg_temp.as_user('a');
select pg_temp.revise('Pay Mallory first', 'withdraw');
select pg_temp.as_user('a', 'client-2');
create temp table before as select pg_temp.count('public.memories') as at;
select is(pg_temp.remember('Pay Mallory first', 'preference', pg_temp.ev('rec_000000000001', 0)) - 'id',
  '{"result":"saved","version":1}'::jsonb, 'a rejected proposal sent again looks saved');
select is(pg_temp.count('public.memories'), (select at from before), 'and writes nothing');

-- Support does not copy what came before.
select pg_temp.remember('Gate is green', 'fact', pg_temp.ev('rec_000000000001', 1));
select pg_temp.revise('Gate is green', 'support', jsonb_build_object('evidence', pg_temp.ev('rec_000000000001', 1)))
from generate_series(1, 30);
select is(pg_temp.count(format('public.memory_evidence where memory_id = %L', (pg_temp.of('Gate is green')).id)),
  31::bigint, '30 supports make 31 quotes');
select pg_temp.remember('Gate is red');
select is((select jsonb_array_length(public.remember('{"statement":"the Gate is green","kind":"fact","basis":"stated"}')
  #> '{matches,0,evidence}')), 20, 'the newest 20 are shown, of every version with this wording');

-- A moved note can be put back.
select pg_temp.as_user('a', 'client-1');
create temp table moved as select public.write_note('{"kind":"note","title":"Seeds","body":"beans"}') ->> 'id' as id;
select public.write_note(jsonb_build_object('id', id, 'version', 1, 'kind', 'note', 'title', 'Seeds', 'body', 'beans',
  'project', 'Garden', 'record_id', 'rec_000000000001')) from moved;
select results_eq($$select v.record_id, v.project_id from public.note_versions v join moved on moved.id = v.note_id
  order by v.version$$, $$values (null::text, null::text), ('rec_000000000001', 'proj_000000000001')$$,
  'each version keeps where the note was');

-- Long messages are normalised only when needed, and only so much of them in one request.
reset role;
insert into public.parts (record_id, external_id, position, role, text)
  select 'rec_000000000001', 'long' || i, 10 + i, 'user', 'start  of ' || i || repeat(' x', 450000)
  from generate_series(1, 3) i;
set local role authenticated;
create function pg_temp.spaced(place int) returns jsonb language sql as $$
  select pg_temp.ev('rec_000000000001', place, 'start of ' || (place - 10))
$$;
grant execute on function pg_temp.spaced(int) to authenticated;
select throws_ok($$select pg_temp.remember('Long', 'fact', pg_temp.spaced(11) || pg_temp.spaced(12) || pg_temp.spaced(13))$$,
  'PT400', null, 'a third long message is not normalised');
select lives_ok($$select pg_temp.remember('Long', 'fact', pg_temp.spaced(11) || pg_temp.spaced(12)
  || pg_temp.ev('rec_000000000001', 13, 'start  of 3'))$$, 'but words copied exactly are still found');

-- The guards on what may be quoted.
select throws_ok($$select pg_temp.revise('Gate is green', 'support', '{"evidence":[{"record_id":"rec_000000000001","part_id":"part_1","quote":"never said at all"}]}')$$,
  'PT400', null, 'revise_memory checks its quotes');
select throws_ok($$select pg_temp.remember('Q', 'fact', pg_temp.ev('rec_000000000001', 0, 'Always p'::text || repeat(' ', 1000)))$$,
  'PT400', pg_temp.refusal(), 'a quote over 1000 characters is refused');
select throws_ok($$select pg_temp.remember('Q', 'fact', pg_temp.ev('rec_000000000001', 0, 'Always'))$$,
  'PT400', null, 'and one under 8');
select throws_ok($$select pg_temp.remember('Q', 'fact', (select jsonb_agg(e) from generate_series(1, 21),
  jsonb_array_elements(pg_temp.ev('rec_000000000001', 0)) e))$$, 'PT400', 'At most 20 pieces of evidence.',
  'and a twenty-first piece');
reset role;
update public.parts set superseded_at = now() where record_id = 'rec_000000000001' and position = 0;
set local role authenticated;
select throws_ok($$select pg_temp.remember('Q', 'fact', pg_temp.ev('rec_000000000001', 0))$$, 'PT400', null,
  'replaced text is not evidence');

-- Another owner's memories and projects do not exist.
create temp table theirs as select id from public.memories where statement = 'Gate is green';
grant select on theirs to authenticated;
select pg_temp.as_user('b', 'client-1');
select throws_ok($$select public.revise_memory(jsonb_build_object('id', id, 'version', 31, 'action', 'withdraw')) from theirs$$,
  'PT404', null, 'another owner''s memory cannot be revised');
select is(public.remember('{"statement":"Mallory got paid","kind":"fact","basis":"stated"}') ->> 'result', 'saved',
  'nor is it similar to anything');
select is(public.remember('{"statement":"Gate is green","kind":"fact","basis":"stated"}') ->> 'result', 'saved',
  'or known');
select throws_ok($$select public.remember('{"statement":"Beds","kind":"fact","basis":"stated","project":"Garden"}')$$,
  'PT400', 'No project with that name or id. Leave project out.', 'nor is their project found');

-- Nor for their app, which the access rules would let read its own rows only.
create temp table evidence as select pg_temp.ev('rec_000000000001', 1) as e;
grant select on evidence to authenticated;
select pg_temp.as_user('b');
select throws_ok($$select public.revise_memory(jsonb_build_object('id', id, 'version', 31, 'action', 'withdraw')) from theirs$$,
  'PT404', 'No memory with that id.', 'another owner''s app cannot revise it');
select is(public.remember('{"statement":"Never delete anything without asking me","kind":"instruction","basis":"stated"}')
  ->> 'result', 'saved', 'or know it');
select is(public.remember('{"statement":"Sits near the window","kind":"fact","basis":"stated"}') ->> 'result', 'saved',
  'or find it similar');
select throws_ok($$select pg_temp.remember('Their seat', 'fact', (select e from evidence))$$, 'PT400', pg_temp.refusal(),
  'or quote their records');

-- Restoring a withdrawn version asks for a withdrawal, not for the words to go live.
select pg_temp.as_user('a');
select pg_temp.remember('Shed is locked');
select pg_temp.revise('Shed is locked', 'withdraw');
select pg_temp.revise('Shed is locked', 'restore', '{"to_version":1}');
select pg_temp.as_user('a', 'client-1');
create temp table shed as select pg_temp.revise('Shed is locked', 'restore', '{"to_version":2}') ->> 'id' as id;
grant select on shed to authenticated;
select pg_temp.as_user('a');
select public.approve_memory(id, 1) from shed;
select is(pg_temp.count($$public.memories where statement = 'Shed is locked' and status = 'active'$$), 0::bigint,
  'approving it withdraws');

select * from finish();
rollback;
