-- Forgetting a memory and undoing a routine run: who may, repeats, and what the owner did since.
begin;
create extension if not exists pgtap with schema extensions;
select plan(39);

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
select pg_temp.as_user('a');
insert into public.sources (id, kind) values ('src_000000000001', 'pocket');
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'meeting', now()),
  ('rec_000000000002', 'src_000000000001', 'x2', 'meeting', now());
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000001', 'p', 0, 'speaker', 'The shed gets painted green.'),
  ('rec_000000000002', 'p', 0, 'speaker', 'Nothing worth keeping here.');
create temp table quoted as select jsonb_build_array(jsonb_build_object('record_id', record_id,
  'part_id', 'part_' || id, 'quote', text)) as evidence from public.parts where record_id = 'rec_000000000001';
create temp table m (name text primary key, id text);
create temp table answers (name text primary key, answer jsonb);
grant all on quoted, m, answers to authenticated;

create function pg_temp.id(memory text) returns text language sql as $$ select id from m where name = memory $$;
create function pg_temp.state(memory text) returns text language sql security definer as $$
  select concat_ws(' ', status, version, written_by, statement) from public.memories
  where id = (select id from m where name = memory)
$$;
create function pg_temp.version(memory text) returns int language sql security definer as $$
  select version from public.memories where id = (select id from m where name = memory)
$$;
create function pg_temp.save(name text, statement text) returns void language sql as $$
  insert into m select name, public.save_memory(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'fact',
    'statement', statement)) ->> 'id'
$$;
create function pg_temp.edit(memory text, statement text) returns void language sql as $$
  select public.save_memory(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'fact',
    'statement', statement, 'id', pg_temp.id(memory), 'version', pg_temp.version(memory)))
$$;
create function pg_temp.forget(memory text) returns jsonb language sql as $$
  select public.forget_memory(pg_temp.id(memory), pg_temp.version(memory))
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- A memory with history, evidence and a waiting change to it.
select pg_temp.save('door', 'The gate code is kept in the hall');
select pg_temp.as_user('a', 'client-1');
insert into m select 'change', public.revise_memory(jsonb_build_object('id', pg_temp.id('door'), 'version', 1,
  'action', 'replace', 'statement', 'The gate code is kept in the porch', 'basis', 'observed',
  'evidence', (select evidence from quoted))) ->> 'id';

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$select public.forget_memory('mem_000000000001', 1)$$, 'PT403', null, 'signed out: no forgetting');
select throws_ok($$select public.undo_run('run_000000000001')$$, 'PT403', null, 'nor undoing');
select pg_temp.as_user('a', 'client-1');
select throws_ok('select pg_temp.forget(''door'')', 'PT403', null, 'an AI cannot forget');
select throws_ok($$select public.undo_run('run_000000000001')$$, 'PT403', null, 'nor undo a run');
select pg_temp.as_user('b');
select throws_ok(format('select public.forget_memory(%L, 1)', pg_temp.id('door')), 'PT404', null,
  'another owner cannot forget it');
select pg_temp.as_user('a');
select throws_ok(format('select public.forget_memory(%L, 7)', pg_temp.id('door')), 'PT409', null,
  'a stale version is refused');
select is(pg_temp.forget('door') ->> 'id', pg_temp.id('door'), 'forgotten');
select is(public.forget_memory(pg_temp.id('door'), 1) ->> 'id', pg_temp.id('door'), 'and again gets the same answer');
select pg_temp.as_user('b');
select throws_ok(format('select public.forget_memory(%L, 1)', pg_temp.id('door')), 'PT404', null,
  'the answer is the owner''s alone');
select pg_temp.as_user('a');
reset role;
select is((select count(*) from public.memories) + (select count(*) from public.memory_versions)
  + (select count(*) from public.memory_evidence) + (select count(*) from public.operations), 0::bigint,
  'no row of it, or of the change waiting on it, is left');
set local role authenticated;
select is(public.search('{"query":"gate","in":["memory"]}') -> 'results', '[]'::jsonb, 'and search finds nothing');

-- A run: rewords two memories, adds one, supports one, writes a note and skips a record.
select pg_temp.save('paint', 'The shed is brown');
select pg_temp.save('bins', 'Bins go out on Monday');
select pg_temp.as_user('a', 'client-1');
create temp table run as select public.get_pending('{}') ->> 'run_id' as id;
grant select on run to authenticated;
-- The owner's own memories only get proposals from a run, so these two come from the client.
insert into m select 'fence', public.remember('{"statement":"The fence is oak","kind":"fact","basis":"stated"}') ->> 'id';
insert into m select 'roof', public.remember('{"statement":"The roof is slate","kind":"fact","basis":"stated"}') ->> 'id';
insert into answers select 'run', public.submit_run(jsonb_build_object('run_id', (select id from run), 'done', true,
  'skipped', '["rec_000000000002"]'::jsonb, 'operations', jsonb_build_array(
    jsonb_build_object('op', 'remember', 'statement', 'The shed gets painted green', 'kind', 'fact',
      'basis', 'observed', 'evidence', (select evidence from quoted)),
    jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('fence'), 'version', 1, 'action', 'replace',
      'statement', 'The fence is pine', 'basis', 'observed', 'evidence', (select evidence from quoted)),
    jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('roof'), 'version', 1, 'action', 'support',
      'evidence', (select evidence from quoted))),
  'notes', '[{"kind":"summary","record_id":"rec_000000000001","title":"Shed","body":"Paint it"}]'::jsonb));
insert into m select 'green', answer #>> '{operations,0,id}' from answers;
-- The owner edits one of them afterwards.
select pg_temp.as_user('a');
select pg_temp.edit('fence', 'The fence is larch');

select pg_temp.as_user('b');
select throws_ok(format('select public.undo_run(%L)', id), 'PT404', null, 'another owner cannot undo it') from run;
select pg_temp.as_user('a');
insert into answers select 'undo', public.undo_run(id) from run;
select is((select answer - 'run_id' from answers where name = 'undo'), '{"undone":4,"left":1}'::jsonb,
  'the memory added, the support, the note and the skipped record are undone; the edited one is left');
select is(public.undo_run(id), (select answer from answers where name = 'undo'), 'undoing again answers the same')
  from run;
select is(pg_temp.state('fence'), 'active 3 owner The fence is larch', 'what the owner edited stays');
select is(pg_temp.state('green'), 'withdrawn 2 routine The shed gets painted green', 'what the run added is withdrawn');
select is(pg_temp.state('roof'), 'active 3 client-1 The roof is slate', 'the support is taken back');
reset role;
select is((select count(*) from public.memory_evidence where memory_id = pg_temp.id('roof') and quote is not null),
  0::bigint, 'with its quote');
select is((select count(*) from public.notes), 0::bigint, 'the summary the run wrote is gone');
select is((select string_agg(id || ' ' || (processed_at is null), ', ' order by id) from public.records),
  'rec_000000000001 false, rec_000000000002 true', 'the skipped record waits again, the used one does not');
select is((select status from public.runs where id = (select id from run)), 'undone', 'the run says undone');
select is((select count(*) from public.operations where run_id = (select id from run) and undone_at is null
  and target_id <> pg_temp.id('fence')), 0::bigint, 'and so do its operations, but for the one left');
set local role authenticated;

-- A second run edits what was there before, and the owner edits in the middle of it.
select pg_temp.as_user('a', 'client-1');
create temp table second as select public.get_pending('{}') ->> 'run_id' as id;
grant select on second to authenticated;
select public.submit_run(jsonb_build_object('run_id', id, 'operations', jsonb_build_array(
  jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('roof'), 'version', 3, 'action', 'replace',
    'statement', 'The roof is tile', 'basis', 'observed', 'evidence', (select evidence from quoted))),
  'notes', '[{"kind":"note","title":"Jobs","body":"Paint"}]'::jsonb)) from second;
select pg_temp.as_user('a');
select pg_temp.edit('roof', 'The roof is tin');
select pg_temp.as_user('a', 'client-1');
select public.submit_run(jsonb_build_object('run_id', id, 'operations', jsonb_build_array(
  jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('bins'), 'version', 1, 'action', 'support',
    'evidence', (select evidence from quoted)),
  jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('roof'), 'version', 5, 'action', 'support',
    'evidence', (select evidence from quoted))),
  'notes', (select jsonb_agg(jsonb_build_object('kind', 'note', 'id', n.id, 'version', 1, 'title', 'Jobs',
    'body', 'Paint twice')) from public.notes n))) from second;
select pg_temp.as_user('a');
select is(public.undo_run(id) - 'run_id', '{"undone":3,"left":0}'::jsonb, 'an open run can be undone') from second;
select is(pg_temp.state('roof'), 'active 7 owner The roof is tin', 'back to the words the owner wrote between its writes');
reset role;
-- Version 4 is the run's rewording and 6 its support: only 6 is taken back.
select is((select string_agg(version::text, ',' order by version) from public.memory_evidence
  where memory_id = pg_temp.id('roof') and quote is not null and version > 3), '4', 'with only the later quote');
set local role authenticated;
select is(pg_temp.state('bins'), 'active 3 owner Bins go out on Monday', 'the owner''s memory is as before');
select is((select count(*) from public.notes), 0::bigint, 'a note the run wrote and rewrote is gone');
select pg_temp.as_user('a', 'client-1');
select throws_ok(format('select public.submit_run(%L)', jsonb_build_object('run_id', id)), 'PT404', null,
  'and the run takes nothing more') from second;

-- An earlier version comes back when the run edited what an earlier run wrote.
select pg_temp.as_user('a', 'client-1');
insert into m select 'gate', public.remember('{"statement":"The gate is blue","kind":"fact","basis":"stated"}') ->> 'id';
create temp table third as select public.get_pending('{}') ->> 'run_id' as id;
grant select on third to authenticated;
select public.submit_run(jsonb_build_object('run_id', id, 'operations', jsonb_build_array(
  jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('gate'), 'version', 1, 'action', 'replace',
    'statement', 'The gate is red', 'basis', 'observed', 'evidence', (select evidence from quoted))),
  'notes', '[{"kind":"note","title":"Gate","body":"Red"}]'::jsonb)) from third;
select pg_temp.as_user('a');
select public.save_note(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'note', 'id', n.id, 'version', 1,
  'title', 'Gate', 'body', 'Green, not red')) from public.notes n;
select is(public.undo_run(id) - 'run_id', '{"undone":1,"left":1}'::jsonb, 'a note the owner edited is left') from third;
select is((select body from public.notes), 'Green, not red', 'with the owner''s words');
select is(pg_temp.state('gate'), 'active 3 client-1 The gate is blue', 'the earlier words are back');
select is((select action from public.operations where target_id = pg_temp.id('gate') order by id desc limit 1), 'undo',
  'and the undo is logged');

-- A rewording's quotes go with it, so writing the same words again does not bring them back.
select pg_temp.as_user('a', 'client-1');
insert into m select 'hose', public.remember('{"statement":"The hose is short","kind":"fact","basis":"stated"}') ->> 'id';
reset role;
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000003', 'src_000000000001', 'x3', 'meeting', now());
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000003', 'p', 0, 'speaker', 'The hose reaches the far bed.');
set local role authenticated;
select pg_temp.as_user('a', 'client-1');
create temp table fourth as select public.get_pending('{}') ->> 'run_id' as id;
grant select on fourth to authenticated;
select public.submit_run(jsonb_build_object('run_id', id, 'skipped', '["rec_000000000003"]'::jsonb)) from fourth;
select public.submit_run(jsonb_build_object('run_id', id, 'done', true, 'operations', jsonb_build_array(
  jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('hose'), 'version', 1, 'action', 'replace',
    'statement', 'The hose is long', 'basis', 'observed', 'evidence', (select evidence from quoted))),
  'notes', '[{"kind":"summary","record_id":"rec_000000000003","title":"Hose","body":"Long"}]'::jsonb)) from fourth;
select pg_temp.as_user('a');
select is(public.undo_run(id) - 'run_id', '{"undone":2,"left":0}'::jsonb, 'a skip of a used record counts for nothing')
  from fourth;
reset role;
select ok((select processed_at is not null from public.records where id = 'rec_000000000003'), 'and it stays done');
select is((select count(*) from public.memory_evidence where memory_id = pg_temp.id('hose') and quote is not null),
  0::bigint, 'no quote of the rewording is left');

-- A support logs who supported, not whose words they are. Undo must not hand the owner's words to that client.
select pg_temp.as_user('a');
select pg_temp.save('pump', 'The pump is in the shed');
select pg_temp.as_user('a', 'client-1');
select public.revise_memory(jsonb_build_object('id', pg_temp.id('pump'), 'version', 1, 'action', 'support'));
reset role;
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000004', 'src_000000000001', 'x4', 'meeting', now());
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000004', 'p', 0, 'speaker', 'The pump needs oil.');
set local role authenticated;
select pg_temp.as_user('a', 'client-1');
create temp table fifth as select public.get_pending('{}') ->> 'run_id' as id;
grant select on fifth to authenticated;
select public.submit_run(jsonb_build_object('run_id', id, 'operations', jsonb_build_array(
  jsonb_build_object('op', 'revise_memory', 'id', pg_temp.id('pump'), 'version', 2, 'action', 'support',
    'evidence', (select evidence from quoted))))) from fifth;
select pg_temp.as_user('a');
select public.undo_run(id) from fifth;
select is(pg_temp.state('pump'), 'active 4 owner The pump is in the shed', 'the words are still the owner''s');
select pg_temp.as_user('a', 'client-1');
select public.revise_memory(jsonb_build_object('id', pg_temp.id('pump'), 'version', 4, 'action', 'withdraw'));
select is(pg_temp.state('pump'), 'active 4 owner The pump is in the shed', 'so an AI can still only propose');

-- An imported summary that arrived before its record: import links it later, with no new version.
reset role;
insert into public.notes (id, kind, title, body, source_id, external_id, record_external_id, written_by) values
  ('note_000000000001', 'summary', 'Early', 'As imported', 'src_000000000001', 'n1', 'x6', 'import'),
  ('note_000000000002', 'note', 'Linked', 'As imported', 'src_000000000001', 'n2', 'x6', 'import'),
  ('note_000000000003', 'note', 'Loose', 'As imported', 'src_000000000001', 'n3', null, 'import');
insert into public.note_versions (note_id, version, title, body, written_by)
  select id, 1, title, body, 'import' from public.notes where id like 'note_00000000000_';
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000006', 'src_000000000001', 'x6', 'meeting', now());
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000006', 'p', 0, 'speaker', 'The early one.');
update public.notes set record_id = 'rec_000000000006', record_external_id = null where record_external_id = 'x6';
set local role authenticated;
select pg_temp.as_user('a', 'client-1');
create temp table sixth as select public.get_pending('{}') ->> 'run_id' as id;
grant select on sixth to authenticated;
select public.submit_run(jsonb_build_object('run_id', id, 'notes', '[{"kind":"summary","id":"note_000000000001",
  "version":1,"title":"Early","body":"Rewritten","record_id":"rec_000000000006"},
  {"kind":"note","id":"note_000000000002","version":1,"title":"Linked","body":"Rewritten"},
  {"kind":"note","id":"note_000000000003","version":1,"title":"Loose","body":"Rewritten",
  "record_id":"rec_000000000006"}]'::jsonb)) from sixth;
select pg_temp.as_user('a');
select is(public.undo_run(id) ->> 'undone', '3', 'its edits can be undone') from sixth;
select is((select string_agg(concat_ws(' ', title, body, record_id), ', ' order by id) from public.notes
  where id like 'note_00000000000_'), 'Early As imported rec_000000000006, Linked As imported rec_000000000006, Loose As imported',
  'a link import made stays, one the run made goes');

select * from finish();
rollback;
