-- The app's Activity list: who may read it, what is an entry, and pages that neither skip nor repeat.
begin;
create extension if not exists pgtap with schema extensions;
select plan(23);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');
create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
select pg_temp.as_user('a');
insert into public.projects (id, name) values ('proj_000000000001', 'Garden');
insert into public.sources (id, kind) values ('src_000000000001', 'pocket');
insert into public.records (id, source_id, external_id, kind, title, started_at, origin, project_id) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'meeting', 'Fence', '2026-01-02T10:00Z', 'main', 'proj_000000000001'),
  ('rec_000000000002', 'src_000000000001', 'x2', 'conversation', 'Chat', '2026-01-03T10:00Z', 'main', null),
  ('rec_000000000003', 'src_000000000001', 'x3', 'conversation', 'Routine', '2026-01-04T10:00Z', 'routine', null);
insert into public.memories (id, kind, statement, basis, status, written_by, project_id) values
  ('mem_000000000001', 'fact', 'The gate is blue', 'stated', 'active', 'owner', 'proj_000000000001'),
  ('mem_000000000002', 'instruction', 'Ask first', 'stated', 'proposed', 'c1', null),
  ('mem_000000000003', 'fact', 'Forgotten', 'stated', 'active', 'owner', null);
insert into public.memory_versions (memory_id, version, kind, statement, basis, status, written_by)
  select id, v, kind, statement, basis, status, written_by from public.memories, generate_series(1, 4) v;
insert into public.notes (id, kind, title, body, record_id, written_by) values
  ('note_000000000001', 'note', 'Mine', 'b', 'rec_000000000001', 'owner'),
  ('note_000000000002', 'summary', 'Summary', 'b', 'rec_000000000001', 'routine'),
  ('note_000000000003', 'note', 'Imported', 'b', null, 'import');
insert into public.runs (id, actor) values ('run_000000000001', 'c1');
create function pg_temp.op(at text, target text, action text, v int, actor text default 'owner', run text default null)
returns void language sql as $$
  insert into public.operations (created_at, target_id, target_type, action, to_version, actor, run_id)
  values (at::timestamptz, target, case left(target, 3) when 'mem' then 'memory' when 'not' then 'note' else 'record' end,
    action, v, actor, run)
$$;
-- Added and edited within minutes, then edited much later; a suggestion by a run, approved.
select pg_temp.op('2026-02-01T10:00Z', 'mem_000000000001', 'remember', 1);
select pg_temp.op('2026-02-01T10:08Z', 'mem_000000000001', 'replace', 2);
select pg_temp.op('2026-02-01T10:09Z', 'mem_000000000001', 'support', 3, 'c1');
select pg_temp.op('2026-02-01T11:00Z', 'mem_000000000001', 'replace', 4);
select pg_temp.op('2026-02-02T10:00Z', 'mem_000000000002', 'remember', 1, 'c1', 'run_000000000001');
select pg_temp.op('2026-02-02T11:00Z', 'mem_000000000002', 'approve', 2);
select pg_temp.op('2026-02-03T10:00Z', 'mem_000000000003', 'remember', 1);
select pg_temp.op('2026-02-04T10:00Z', 'note_000000000001', 'write_note', 1);
select pg_temp.op('2026-02-04T10:05Z', 'note_000000000001', 'write_note', 2);
select pg_temp.op('2026-02-05T10:00Z', 'note_000000000002', 'write_note', 1, 'c1', 'run_000000000001');
select pg_temp.op('2026-02-06T10:00Z', 'note_000000000001', 'undo', 3);
delete from public.operations where target_id = 'mem_000000000003';
delete from public.memories where id = 'mem_000000000003';

create function pg_temp.page(extra jsonb default '{}') returns jsonb language sql as $$ select public.activity(extra) $$;
create function pg_temp.said(page jsonb) returns text language sql as $$
  select string_agg(concat_ws(' ', e ->> 'id', e ->> 'what', e ->> 'by'), ', ' order by n)
  from jsonb_array_elements(page -> 'entries') with ordinality x(e, n)
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok('select pg_temp.page()', 'PT403', null, 'signed out');
select pg_temp.as_user('a', 'c1');
select throws_ok('select pg_temp.page()', 'PT403', null, 'an AI may not read it');
select pg_temp.as_user('b');
select is(pg_temp.page() -> 'entries', '[]'::jsonb, 'another owner sees nothing');
select throws_ok($$select pg_temp.page('{"project":"proj_000000000001"}')$$, 'PT400', null, 'nor their project');
select pg_temp.as_user('a');

select is(pg_temp.said(pg_temp.page()), 'note_000000000001 added owner, mem_000000000002 approved owner, '
  'mem_000000000002 suggested routine, mem_000000000001 edited owner, mem_000000000001 added owner, '
  'rec_000000000002, rec_000000000001', 'newest first, one entry for quick changes, none for support, a summary, '
  'the routine''s chats, undo or what was forgotten');
select is(pg_temp.page() #>> '{entries,4,at}', '2026-02-01T10:00:00+00:00', 'an entry keeps the time it began');
select is(pg_temp.page() #> '{entries,6}', '{"type":"record","at":"2026-01-02T10:00:00+00:00","id":"rec_000000000001",
  "kind":"meeting","title":"Fence","source":"pocket","started_at":"2026-01-02T10:00:00+00:00","ended_at":null}'::jsonb,
  'a meeting');
select is(pg_temp.page() #> '{entries,3}', '{"type":"memory","at":"2026-02-01T11:00:00+00:00","id":"mem_000000000001",
  "statement":"The gate is blue","what":"edited","by":"owner"}'::jsonb, 'a memory');
select is(pg_temp.page() #> '{entries,0}', '{"type":"note","at":"2026-02-04T10:00:00+00:00","id":"note_000000000001",
  "title":"Mine","what":"added","by":"owner","record_id":"rec_000000000001"}'::jsonb, 'a meeting note');
select is(pg_temp.said(pg_temp.page('{"project":"garden"}')), 'note_000000000001 added owner, '
  'mem_000000000001 edited owner, mem_000000000001 added owner, rec_000000000001', 'one project');

-- Pages of two, with rows arriving in between.
create temp table seen (n int, id text);
create temp table c (cursor text);
create function pg_temp.walk() returns void language plpgsql as $$
declare
  page jsonb;
  cursor text := (select c.cursor from c);
begin
  page := public.activity(jsonb_strip_nulls(jsonb_build_object('limit', 2, 'cursor', cursor)));
  insert into seen select (select count(*) from seen) + n, e ->> 'id'
    from jsonb_array_elements(page -> 'entries') with ordinality x(e, n);
  delete from c;
  insert into c values (page ->> 'next_cursor');
end;
$$;
grant execute on function pg_temp.walk() to authenticated;
select pg_temp.walk();
reset role;
select pg_temp.op('2026-03-01T10:00Z', 'mem_000000000001', 'withdraw', 4);
-- Extends a group already listed: it must not move or show twice.
select pg_temp.op('2026-02-04T10:12Z', 'note_000000000001', 'write_note', 3);
set local role authenticated;
select pg_temp.walk();
select pg_temp.walk();
select pg_temp.walk();
select is((select string_agg(id, ',' order by n) from seen), 'note_000000000001,mem_000000000002,mem_000000000002,'
  'mem_000000000001,mem_000000000001,rec_000000000002,rec_000000000001', 'nothing skipped or repeated');
select is((select cursor from c), null, 'and the walk ends');
select is(pg_temp.said(pg_temp.page('{"limit":1}')), 'mem_000000000001 withdrawn owner', 'the new row is on top');
select is(jsonb_array_length(pg_temp.page('{"limit":1000}') -> 'entries'), 8, 'all of them');
select throws_ok($$select pg_temp.page('{"cursor":"nonsense"}')$$, 'PT400', null, 'a bad cursor');
select throws_ok($$select pg_temp.page('{"cursor":"yesterday|x"}')$$, 'PT400', null, 'a bad time in one');
select throws_ok($$select pg_temp.page('{"limit":"many"}')$$, 'PT400', null, 'a bad limit');

reset role;
insert into public.records (owner_id, source_id, external_id, kind, started_at)
  select 'aaaaaaaa-0000-0000-0000-00000000000a', 'src_000000000001', 'many' || i, 'conversation', now()
  from generate_series(1, 60) i;
set local role authenticated;
select is(jsonb_array_length(pg_temp.page('{"limit":1000}') -> 'entries'), 50, 'never more than 50');

-- An edit after an approval is an edit, and ten minutes on the dot is still one entry.
reset role;
delete from public.operations;
select pg_temp.op('2030-04-01T10:00Z', 'mem_000000000002', 'approve', 2);
select pg_temp.op('2030-04-01T10:05Z', 'mem_000000000002', 'replace', 3);
set local role authenticated;
select is(pg_temp.said(pg_temp.page('{"limit":50}') || jsonb_build_object('entries',
  jsonb_path_query_array(pg_temp.page() -> 'entries', '$[*] ? (@.type == "memory")'))), 'mem_000000000002 edited owner',
  'the edit is what was done last');
reset role;
delete from public.operations;
select pg_temp.op('2030-04-01T10:00Z', 'mem_000000000001', 'remember', 1);
select pg_temp.op('2030-04-01T10:10Z', 'mem_000000000001', 'withdraw', 2);
set local role authenticated;
select is(pg_temp.said(jsonb_build_object('entries',
  jsonb_path_query_array(pg_temp.page() -> 'entries', '$[*] ? (@.type == "memory")'))), 'mem_000000000001 withdrawn owner',
  'one entry at the boundary');

-- An approved withdrawal says so.
reset role;
delete from public.operations;
insert into public.memory_versions (memory_id, version, kind, statement, basis, status, written_by)
  select id, 5, kind, statement, basis, 'withdrawn', 'owner' from public.memories where id = 'mem_000000000002';
select pg_temp.op('2030-05-01T10:00Z', 'mem_000000000002', 'approve', 5);
set local role authenticated;
select is(pg_temp.said(jsonb_build_object('entries',
  jsonb_path_query_array(pg_temp.page() -> 'entries', '$[*] ? (@.type == "memory")'))), 'mem_000000000002 withdrawn owner',
  'an approval that leaves it withdrawn');

-- What was undone is not listed, and undoing between two pages moves nothing: each run's changes are its own.
reset role;
delete from public.operations;
delete from public.records;
delete from public.notes;
insert into public.runs (id, actor) values ('run_000000000002', 'c1');
select pg_temp.op('2030-06-01T10:00Z', 'mem_000000000001', 'replace', 2, 'c1', 'run_000000000001');
select pg_temp.op('2030-06-01T10:05Z', 'mem_000000000001', 'replace', 3, 'c1', 'run_000000000002');
select pg_temp.op('2030-06-01T10:03Z', 'mem_000000000002', 'approve', 2);
set local role authenticated;
create temp table first as select public.activity('{"limit":1}') as page;
reset role;
update public.operations set undone_at = now() where run_id = 'run_000000000001';
set local role authenticated;
select is(pg_temp.said(page) || ' | ' || pg_temp.said(public.activity(jsonb_build_object('cursor', page ->> 'next_cursor'))),
  'mem_000000000001 edited routine | mem_000000000002 approved owner', 'nothing skipped or repeated') from first;
select is(pg_temp.said(pg_temp.page()), 'mem_000000000001 edited routine, mem_000000000002 approved owner',
  'and the undone change is gone');

select * from finish();
rollback;
