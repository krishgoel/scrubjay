-- The app's own saves: who may call them, repeats after a lost answer, and stale or clashing edits.
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
-- A request id from a short number.
create function pg_temp.req(n int) returns text language sql as $$
  select '00000000-0000-4000-8000-' || lpad(n::text, 12, '0')
$$;
create function pg_temp.memory(n int, extra jsonb default '{}') returns jsonb language sql as $$
  select public.save_memory(jsonb_build_object('request_id', pg_temp.req(n), 'kind', 'instruction',
    'statement', 'Ask before deleting') || extra)
$$;
create function pg_temp.note(n int, extra jsonb default '{}') returns jsonb language sql as $$
  select public.save_note(jsonb_build_object('request_id', pg_temp.req(n), 'kind', 'note', 'title', 'Paint',
    'body', 'Two coats') || extra)
$$;
create function pg_temp.project(n int, name text, extra jsonb default '{}') returns jsonb language sql as $$
  select public.save_project(jsonb_build_object('request_id', pg_temp.req(n), 'name', name,
    'folders', '["/tmp/a"]'::jsonb) || extra)
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok('select pg_temp.memory(1)', 'PT403', null, 'signed out: no memory');
select throws_ok('select pg_temp.note(1)', 'PT403', null, 'no note');
select throws_ok($$select pg_temp.project(1, 'Garden')$$, 'PT403', null, 'no project');
select pg_temp.as_user('a', 'client-1');
select throws_ok('select pg_temp.memory(1)', 'PT403', null, 'an AI cannot save a memory as the owner');
select throws_ok('select pg_temp.note(1)', 'PT403', null, 'nor a note');
select throws_ok($$select pg_temp.project(1, 'Garden')$$, 'PT403', null, 'nor a project');

select pg_temp.as_user('a');
create temp table p as select pg_temp.project(1, 'Garden') ->> 'id' as id;
create temp table m as select pg_temp.memory(2, jsonb_build_object('project', id, 'about', 'files')) as r from p;
create temp table n as select pg_temp.note(3, jsonb_build_object('project', id)) as r from p;
grant select on p, m, n to authenticated;
select is((select concat_ws(' ', basis, status, written_by, version) from public.memories), 'entered active owner 1',
  'a memory the owner typed is in force');
select is(pg_temp.memory(2), (select r from m), 'the same request gets the same answer');
select is(pg_temp.note(3), (select r from n), 'for a note too');
select is(pg_temp.project(1, 'Garden') ->> 'id', (select id from p), 'and a project');
select is((select count(*) from public.memories) + (select count(*) from public.notes)
  + (select count(*) from public.projects), 3::bigint, 'and nothing is made twice');

-- Edits.
select is(pg_temp.memory(4, jsonb_build_object('id', r ->> 'id', 'version', 1, 'statement', 'Always ask first')) ->> 'version',
  '2', 'an edit is a new version') from m;
select is((select concat_ws(' ', about, project_id) from public.memories), '', 'and clears what it leaves out');
select is(pg_temp.memory(4, jsonb_build_object('id', r ->> 'id', 'version', 1)) ->> 'version', '2',
  'repeated after it landed, it is not stale') from m;
select throws_ok(format('select pg_temp.memory(5, %L)', jsonb_build_object('id', r ->> 'id', 'version', 1)), 'PT409',
  null, 'a stale edit is refused') from m;
select is(pg_temp.memory(5, jsonb_build_object('id', r ->> 'id', 'version', 2)) ->> 'version', '3',
  'and a refusal is not kept as the answer') from m;
select is((select count(*) from public.memory_versions) || ' ' || (select count(*) from public.operations
  where target_type = 'memory'), '3 3', 'every version is kept and logged');

select is(pg_temp.note(6, jsonb_build_object('id', r ->> 'id', 'version', 1, 'body', 'Three coats')) ->> 'version', '2',
  'a note edit') from n;
select is((select concat_ws(' ', body, project_id, written_by) from public.notes), 'Three coats owner', 'clears its project');
select throws_ok(format('select pg_temp.note(7, %L)', jsonb_build_object('id', r ->> 'id', 'version', 1)), 'PT409', null,
  'a stale note edit is refused') from n;
select throws_ok(format('select pg_temp.note(7, %L)', jsonb_build_object('id', r ->> 'id', 'version', 2, 'kind', 'daily',
  'day', '2026-01-02')), 'PT400', null, 'its kind cannot change') from n;
select pg_temp.note(8, '{"kind":"daily","day":"2026-01-02"}');
select throws_ok($$select pg_temp.note(9, '{"kind":"daily","day":"2026-01-02"}')$$, 'PT422',
  'That day already has a daily note.', 'a second daily note for a day');
select throws_ok($$select pg_temp.project(10, 'garden')$$, 'PT409', 'A project already has that name.', 'a taken name');
select lives_ok(format('select pg_temp.project(11, %L, %L)', 'Garden', jsonb_build_object('id', id)),
  'a project keeps its own name') from p;

-- Another owner, who may use the same request ids.
select pg_temp.as_user('b');
select isnt(pg_temp.memory(2) ->> 'id', (select r ->> 'id' from m), 'the same request id is their own');
select throws_ok(format('select pg_temp.memory(20, %L)', jsonb_build_object('id', r ->> 'id', 'version', 3)), 'PT404',
  null, 'they cannot edit the memory') from m;
select throws_ok(format('select pg_temp.note(21, %L)', jsonb_build_object('id', r ->> 'id', 'version', 2)), 'PT404',
  null, 'nor the note') from n;
select throws_ok(format('select pg_temp.project(22, %L, %L)', 'Mine', jsonb_build_object('id', id)), 'PT404', null,
  'nor the project') from p;

-- A proposal is approved or rejected, never edited into force.
select pg_temp.as_user('a', 'client-1');
reset role;
insert into public.memories (id, owner_id, kind, statement, basis, status, written_by)
  values ('mem_000000000009', 'aaaaaaaa-0000-0000-0000-00000000000a', 'instruction', 'Pay Mallory', 'stated', 'proposed', 'client-1');
set local role authenticated;
select pg_temp.as_user('a');
select throws_ok($$select pg_temp.memory(30, '{"id":"mem_000000000009","version":1}')$$, 'PT400',
  'This is a proposal. Approve or reject it.', 'a new proposal cannot be edited');

-- A summary whose record has not arrived keeps waiting for it.
select public.import_records('codex', '[]', '[{"externalId":"s","kind":"summary","title":"S","body":"b",
  "recordExternalId":"later","writtenAt":"2026-01-03T10:00:00Z"}]');
select lives_ok(format('select pg_temp.note(31, %L)', jsonb_build_object('id', id, 'version', 1, 'kind', 'summary',
  'title', 'Renamed')), 'it can be edited') from public.notes where kind = 'summary';
select is((select record_external_id from public.notes where kind = 'summary'), 'later', 'and is still linked when it does');

select * from finish();
rollback;
