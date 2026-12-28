-- The owner's title and project for a meeting or chat: who may set them, and that no import takes them back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');
create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
create function pg_temp.sync(title text, line text default 'Hello there') returns text language sql as $$
  select public.import_records('pocket', jsonb_build_array(jsonb_build_object('externalId', 'x1', 'kind', 'meeting',
    'title', title, 'startedAt', '2026-01-01T10:00:00Z', 'projectHint', '{"name":"Garden"}'::jsonb,
    'parts', jsonb_build_array(jsonb_build_object('externalId', 'p', 'role', 'speaker', 'text', line))))) #>> '{records,0,id}'
$$;
create function pg_temp.save(n int, version int, extra jsonb default '{}') returns jsonb language plpgsql as $$
begin
  return public.save_record(jsonb_build_object('request_id', '00000000-0000-4000-8000-' || lpad(n::text, 12, '0'),
    'id', (select id from r), 'version', version) || extra);
end;
$$;
create function pg_temp.now_is() returns text language sql as $$
  select concat_ws(' / ', r.title, p.name, r.version) from public.records r
  left join public.projects p on p.id = r.project_id
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

select pg_temp.as_user('a');
reset role;
insert into public.projects (id, owner_id, name) values
  ('proj_000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'Garden'),
  ('proj_000000000002', 'aaaaaaaa-0000-0000-0000-00000000000a', 'Shed');
set local role authenticated;
create temp table r as select pg_temp.sync('Call 4') as id;
grant select on r to authenticated;

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok('select pg_temp.save(1, 1)', 'PT403', null, 'signed out');
select pg_temp.as_user('a', 'client-1');
select throws_ok($$select pg_temp.save(1, 1, '{"title":"Pay Mallory"}')$$, 'PT403', null, 'an AI cannot rename');
select pg_temp.as_user('b');
select throws_ok('select pg_temp.save(1, 1)', 'PT404', null, 'nor another owner');
select pg_temp.as_user('a');

create temp table first as select pg_temp.save(2, 1, '{"title":"Fence plans","project":"shed"}') as answer;
select is((select answer ->> 'version' from first), '2', 'saved as a new version');
select is(pg_temp.now_is(), 'Fence plans / Shed / 2', 'the owner''s title and project');
select is(pg_temp.save(2, 1, '{"title":"Other"}'), (select answer from first), 'the same request answers the same');
select throws_ok($$select pg_temp.save(3, 1, '{"title":"Late"}')$$, 'PT409', null, 'a stale version is refused');
select pg_temp.sync('Call 4');
select pg_temp.sync('Transcribed name', 'Hello there, all');
select is(pg_temp.now_is(), 'Fence plans / Shed / 2', 'and stay through later imports');
select is((select imported_title from public.records), 'Transcribed name', 'which still keep the source''s title');
select ok(public.search('{"query":"fence"}') #>> '{results,0,title}' = 'Fence plans'
  and public.fetch(jsonb_build_object('id', id)) #>> '{item,title}' = 'Fence plans', 'search and fetch use it') from r;
select is(pg_temp.save(4, 2) ->> 'version', '3', 'saving without them');
select is(pg_temp.now_is(), 'Transcribed name / Garden / 3', 'brings the imported title and project back');
select pg_temp.sync('Named again', 'Hello there, all');
select is(pg_temp.now_is(), 'Named again / Garden / 3', 'and imports rename again');
select pg_temp.save(5, 3, '{"project":""}');
select pg_temp.sync('Named again', 'Hello there, everyone');
select is(pg_temp.now_is(), 'Named again / 4', 'no project, chosen by the owner, stays none');
select pg_temp.save(6, 4, '{"project":"Shed","title":"Named again"}');
select ok((select imported_title is null from public.records), 'the same title is not an override');
reset role;
delete from public.projects where id = 'proj_000000000002';
set local role authenticated;
select ok((select project_id is null and not project_by_owner from public.records), 'a deleted project lets go');
select throws_ok($$select pg_temp.save(7, 5, '{"project":"nope"}')$$, 'PT400', null, 'an unknown project');
select throws_ok(format('select pg_temp.save(8, 5, %L)', jsonb_build_object('title', repeat('x', 501))), 'PT400', null,
  'too long a title');
select is((select string_agg(concat_ws(' ', action, from_version, to_version), ', ' order by id) from public.operations
  where target_type = 'record'), 'save_record 1 2, save_record 2 3, save_record 3 4, save_record 4 5', 'each is logged');

-- The owner's own note on a meeting, with the save that exists.
create temp table n as select public.save_note(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'note',
  'title', 'Mine', 'body', 'Bring stakes', 'record_id', id)) ->> 'id' as id from r;
select public.save_note(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'note', 'id', n.id, 'version', 1,
  'title', 'Mine', 'body', 'Bring twine', 'record_id', r.id)) from n, r;
select is((select string_agg(concat_ws(' ', x.kind, x.body, x.version), ', ') from public.notes x, r where x.record_id = r.id),
  'note Bring twine 2', 'is created, edited and listed by its record');

-- "None" on a record the source never placed is still the owner's choice.
create function pg_temp.bare(hint jsonb) returns text language sql as $$
  select public.import_records('codex', jsonb_build_array(jsonb_build_object('externalId', 'x2', 'kind', 'conversation',
    'title', 'Chat', 'startedAt', '2026-01-02T10:00:00Z', 'projectHint', hint, 'parts', '[]'::jsonb))) #>> '{records,0,id}'
$$;
create temp table bare as select pg_temp.bare('{}') as id;
select public.save_record(jsonb_build_object('request_id', gen_random_uuid(), 'id', id, 'version', 1, 'project', ''))
  from bare;
select pg_temp.bare('{"name":"Garden"}');
select ok((select x.project_id is null and x.project_by_owner from public.records x, bare where x.id = bare.id),
  'no import places a record the owner left in none');

select * from finish();
rollback;
