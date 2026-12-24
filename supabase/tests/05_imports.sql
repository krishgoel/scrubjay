begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

create function pg_temp.as_user(who text, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated', 'client_id', client))::text, true)
$$;
create function pg_temp.part(id text, body text, said text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('externalId', id, 'role', 'user', 'text', body, 'saidAt', said))
$$;
create function pg_temp.rec(id text, parts jsonb[], extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', 'conversation', 'title', 'Fence', 'participants', '["Ada"]'::jsonb,
    'startedAt', '2026-01-02T10:00:00Z', 'parts', to_jsonb(parts)) || extra
$$;
create function pg_temp.import(records jsonb[], notes jsonb[] default '{}') returns jsonb language sql as $$
  select public.import_records('codex', to_jsonb(records), to_jsonb(notes))
$$;
create function pg_temp.note(id text, body text, kind text default 'note', record text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('externalId', id, 'kind', kind, 'title', 'Paint', 'body', body,
    'recordExternalId', record, 'writtenAt', '2026-01-03T10:00:00Z'))
$$;
-- Conversation order: by time where every part has one, then position, then id.
create function pg_temp.transcript(record text) returns text language sql as $$
  select string_agg(p.text, ' ' order by case when all_timed then p.said_at end, p.position, p.id)
  from (select p.*, bool_and(p.said_at is not null) over () as all_timed
    from public.parts p join public.records r on r.id = p.record_id where r.external_id = record
      and r.owner_id = auth.uid()) p
$$;
-- Where each row physically is: any rewrite moves it.
create function pg_temp.places() returns text language sql as $$
  select string_agg(place, ',' order by place) from (
    select 'r' || ctid::text as place from public.records union all select 'p' || ctid::text from public.parts
    union all select 'n' || ctid::text from public.notes union all select 'v' || ctid::text from public.note_versions) x
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- Who may import.
select pg_temp.as_user('a', 'example-client');
select throws_ok($$select pg_temp.import(array[pg_temp.rec('x1', array[pg_temp.part('p1', 'planted')])])$$,
  'PT403', null, 'an AI client cannot import');
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$select public.import_records('codex')$$, 'PT403', null, 'a token with no user cannot import');

-- Caps.
select pg_temp.as_user('a');
select throws_ok($$select public.import_records('codex', (select jsonb_agg(pg_temp.rec(i::text, '{}')) from generate_series(1, 101) i))$$,
  'PT400', null, 'too many records are refused');
select throws_ok($$select pg_temp.import(array[pg_temp.rec('x1', array(select pg_temp.part(i::text, 'a') from generate_series(1, 2001) i))])$$,
  'PT400', null, 'too many parts are refused');
select throws_ok($$select pg_temp.import(array(select pg_temp.rec(i::text, array[pg_temp.part('p', repeat('a', 900000))]) from generate_series(1, 10) i))$$,
  'PT400', null, 'too large a batch is refused');

-- A first import.
create temp table batch as select
  array[pg_temp.rec('x1', array[pg_temp.part('p1', 'one'), pg_temp.part('p2', 'two')])] as records,
  array[pg_temp.note('n1', 'green'), pg_temp.note('s1', 'short', 'summary', 'x1')] as notes;
select results_eq(
  $$select r #>> '{records,0,result}', r #>> '{records,0,parts,added}', r #>> '{notes,0,result}', r #>> '{notes,1,result}'
    from (select pg_temp.import(records, notes) r from batch) x$$,
  $$values ('added', '2', 'added', 'added')$$, 'a new batch is added');

-- The same batch again changes nothing.
create temp table before as select pg_temp.places() as places;
select results_eq(
  $$select r #>> '{records,0,result}', r #>> '{records,0,parts,unchanged}', r #>> '{records,0,parts,updated}',
      r #>> '{notes,0,result}', r #>> '{notes,1,result}'
    from (select pg_temp.import(records, notes) r from batch) x$$,
  $$values ('unchanged', '2', '0', 'unchanged', 'unchanged')$$, 'the same batch again is unchanged');
select is(pg_temp.places(), (select places from before), 'and rewrites no row');

-- What the app can ask before sending.
select is(public.import_state('codex', array['x1', 'nope']) #>> '{0,parts,p1}',
  encode(sha256(convert_to('one', 'UTF8')), 'hex'), 'the app learns which parts it has, by hash');
select is(jsonb_array_length(public.import_state('codex', array['x1', 'nope'])), 1, 'and only the records it has');

-- Nothing is ever removed, and a part keeps its id (evidence hangs from it).
reset role;
update public.records set content_changed_at = '2000-01-01', updated_at = '2000-01-01';
create temp table ids as select id, external_id from public.parts;
grant select on ids to authenticated;
set local role authenticated;
select is(
  pg_temp.import(array[pg_temp.rec('x1', array[pg_temp.part('p1', '')], '{"title":"","participants":[]}')]) #>> '{records,0,result}',
  'unchanged', 'a shorter or emptied export removes nothing');
select results_eq($$select pg_temp.transcript('x1'), title, participants from public.records$$,
  $$values ('one two', 'Fence', array['Ada'])$$, 'text, title and people stay');
select is(pg_temp.import(array[pg_temp.rec('x1', array[pg_temp.part('p1', 'one'), pg_temp.part('p2', 'two')], '{"title":"Gate"}')])
  #>> '{records,0,result}', 'updated', 'a new title is an update');
select is((select content_changed_at from public.records), '2000-01-01'::timestamptz, 'but not a content change');
select is(pg_temp.import(array[pg_temp.rec('x1', array[pg_temp.part('p1', 'one!'), pg_temp.part('p2', 'two'), pg_temp.part('p3', 'three')])])
  #> '{records,0,parts}', '{"added":1,"updated":1,"unchanged":1}'::jsonb, 'changed and new messages are counted');
select ok((select content_changed_at > '2000-01-01' from public.records), 'which is a content change');
select is_empty($$select 1 from ids i left join public.parts p using (id, external_id) where p.id is null$$,
  'no part was deleted or reinserted');

-- One conversation in two files, in either order.
select pg_temp.as_user('a');
create function pg_temp.halves(record text, first int, second int) returns text language plpgsql as $$
declare
  half jsonb[] := array[
    pg_temp.rec(record, array[pg_temp.part('a1', 'w', '2026-01-02T10:00:00Z'), pg_temp.part('a2', 'x', '2026-01-02T10:01:00Z')]),
    pg_temp.rec(record, array[pg_temp.part('b1', 'y', '2026-01-02T11:00:00Z'), pg_temp.part('b2', 'z', '2026-01-02T11:01:00Z')],
      '{"startedAt":"2026-01-02T11:00:00Z","title":"Later","participants":["Bo"]}')];
begin
  perform pg_temp.import(array[half[first]]);
  perform pg_temp.import(array[half[second]]);
  return (select concat_ws(' ', pg_temp.transcript(record), title, started_at = '2026-01-02T10:00:00Z',
    cardinality(participants)) from public.records where external_id = record);
end $$;
select is(pg_temp.halves('h1', 1, 2), 'w x y z Fence t 2', 'two halves join');
select is(pg_temp.halves('h2', 2, 1), 'w x y z Fence t 2', 'in either order');
select is(pg_temp.import(array[pg_temp.rec('h3', array[pg_temp.part('a', '1')]), pg_temp.rec('h3', array[pg_temp.part('b', '2')])])
  #>> '{records,1,result}', 'updated', 'two halves in one batch join too');

-- Notes the owner or an AI has edited stay edited.
reset role;
update public.notes set body = 'mine', written_by = 'owner', version = 2 where external_id = 'n1';
set local role authenticated;
select is(pg_temp.import('{}', array[pg_temp.note('n1', 'blue')]) #>> '{notes,0,result}', 'kept', 'an edited note is kept');
select is((select body from public.notes where external_id = 'n1'), 'mine', 'and not overwritten');
select is(pg_temp.import('{}', array[pg_temp.note('s1', 'longer', 'summary', 'x1')]) #>> '{notes,0,result}', 'updated',
  'an untouched note follows the source');
select results_eq($$select v.body from public.note_versions v join public.notes n on n.id = v.note_id
    where n.external_id = 's1' order by v.version$$, array['short', 'longer'], 'and keeps both versions');
select lives_ok($$select pg_temp.import('{}', array[pg_temp.note('s2', 'orphan', 'summary', 'later')])$$,
  'a summary whose record has not arrived is still saved');
select pg_temp.import('{}', array[pg_temp.note('s2', 'orphan', 'summary')]);
select pg_temp.import(array[pg_temp.rec('later', '{}')]);
select results_eq($$select kind, record_id is not null from public.notes where external_id = 's2'$$,
  $$values ('summary', true)$$, 'and is linked when the record alone arrives');
select pg_temp.import(array[pg_temp.rec('sp', array[pg_temp.part('p', 'hi') || '{"speaker":"Ada"}'])]);
select is(pg_temp.import(array[pg_temp.rec('sp', array[pg_temp.part('p', 'hi') || '{"speaker":""}'])]) #>> '{records,0,result}',
  'unchanged', 'an empty speaker does not erase a name');

-- A second user with the same ids gets rows of their own.
create temp table a_places as select pg_temp.places() as places;
select pg_temp.as_user('b');
select is(public.import_state('codex', array['x1']), '[]'::jsonb, 'a second user cannot probe the first user''s records');
select is(pg_temp.import(array[pg_temp.rec('x1', array[pg_temp.part('p1', 'theirs')])], array[pg_temp.note('n1', 'theirs')])
  #>> '{records,0,result}', 'added', 'the same external id is a new record for them');
select pg_temp.as_user('a');
select is(pg_temp.places(), (select places from a_places), 'and the first user''s rows are untouched');

select * from finish();
rollback;
