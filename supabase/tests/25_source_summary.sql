-- The per-source summary and the source filter: who may read them, and what is counted.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');
create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
select pg_temp.as_user('a');
insert into public.sources (id, kind, last_synced_at) values
  ('src_000000000001', 'pocket', '2030-01-01T00:00Z'), ('src_000000000002', 'claude', null),
  ('src_000000000003', 'codex', null), ('src_000000000004', 'grok', null);
-- Pocket: an old record changed lately, and two added today, one of them an old meeting.
insert into public.records (id, source_id, external_id, kind, title, origin, started_at, created_at, content_changed_at) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'meeting', 'Old', 'main', '2026-01-02T10:00Z', '2026-01-02T11:00Z', '2026-03-09T12:00Z'),
  ('rec_000000000002', 'src_000000000001', 'x2', 'meeting', 'Late import', 'main', '2025-05-01T10:00Z', '2026-03-10T08:00Z', '2026-03-10T08:00Z'),
  ('rec_000000000003', 'src_000000000001', 'x3', 'meeting', 'Today', 'main', '2026-03-10T07:00Z', '2026-03-10T07:30Z', '2026-03-10T07:30Z'),
  ('rec_000000000004', 'src_000000000002', 'x4', 'conversation', 'Chat', 'main', '2026-02-01T10:00Z', '2026-02-01T10:00Z', '2026-02-01T10:00Z'),
  ('rec_000000000005', 'src_000000000002', 'x5', 'conversation', 'Routine', 'routine', '2026-03-10T09:00Z', '2026-03-10T09:00Z', '2026-03-10T09:00Z'),
  ('rec_000000000006', 'src_000000000003', 'x6', 'conversation', 'Only routine', 'routine', '2026-03-10T09:00Z', '2026-03-10T09:00Z', '2026-03-10T09:00Z');
insert into public.notes (id, kind, title, body, written_by) values ('note_000000000001', 'note', 'Mine', 'b', 'owner');
insert into public.operations (target_id, target_type, action, to_version, actor)
  values ('note_000000000001', 'note', 'write_note', 1, 'owner');

create function pg_temp.summary(today text default '2026-03-10T00:00:00+05:30') returns text language sql as $$
  select string_agg(concat_ws(' ', s ->> 'kind', to_char((s ->> 'last_arrived_at')::timestamptz at time zone 'UTC', 'MM-DD"T"HH24:MI'),
    to_char((s ->> 'newest_at')::timestamptz at time zone 'UTC', 'MM-DD"T"HH24:MI'), s ->> 'new_today'), ', ' order by s ->> 'kind')
  from jsonb_array_elements(public.sources_summary(jsonb_build_object('today', today)) -> 'sources') s
$$;
create function pg_temp.ids(extra jsonb) returns text language sql as $$
  select string_agg(left(e ->> 'id', 3) || right(e ->> 'id', 1), ' ' order by n)
  from jsonb_array_elements(public.activity(extra) -> 'entries') with ordinality x(e, n)
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok('select pg_temp.summary()', 'PT403', null, 'signed out');
select pg_temp.as_user('a', 'c1');
select throws_ok('select pg_temp.summary()', 'PT403', null, 'an AI may not read it');
select pg_temp.as_user('b');
select is(pg_temp.summary(), null, 'another owner sees nothing');
select is(pg_temp.ids('{"source":"pocket"}'), null, 'nor with the filter');
select pg_temp.as_user('a');
select throws_ok($$select public.sources_summary('{}')$$, 'PT400', null, 'the day is needed');
select throws_ok($$select pg_temp.summary('yesterday')$$, 'PT400', null, 'as a time');

select is(pg_temp.summary(), 'claude 02-01T10:00 02-01T10:00 0, pocket 03-10T08:00 03-10T07:00 2',
  'arrival, newest and new today per source, without routine chats or sources that have no other records');
select is(pg_temp.summary('2026-03-10T07:45:00Z'), 'claude 02-01T10:00 02-01T10:00 0, pocket 03-10T08:00 03-10T07:00 1',
  'new counts from the start of the caller''s day');

select is(pg_temp.ids('{"source":"pocket"}'), 'rec3 rec1 rec2', 'only that source, and no notes');
select is(pg_temp.ids('{"source":"claude"}'), 'rec4', 'another source');
select is(pg_temp.ids('{"source":"wispr"}'), null, 'a source with nothing');
select is(pg_temp.ids('{}'), 'not1 rec3 rec4 rec1 rec2', 'without it, everything');
select is(pg_temp.ids(jsonb_build_object('source', 'pocket', 'limit', 2, 'cursor',
  public.activity('{"source":"pocket","limit":2}') ->> 'next_cursor')), 'rec2', 'the next page keeps the filter');

select * from finish();
rollback;
