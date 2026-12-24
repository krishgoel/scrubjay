begin;
create extension if not exists pgtap with schema extensions;
select plan(70);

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
  #> '{records,0,parts}', '{"added":1,"updated":1,"unchanged":1,"superseded":0}'::jsonb, 'changed and new messages are counted');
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
select throws_ok($$select pg_temp.import(array[pg_temp.rec('h3', array[pg_temp.part('a', '1')]), pg_temp.rec('h3', array[pg_temp.part('b', '2')])])$$,
  'PT400', 'A record is listed twice. Send each listing in its own call.', 'two halves in one batch are refused');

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

-- A shorter re-import keeps what it does not carry.
select pg_temp.import(array[pg_temp.rec('keep', array[pg_temp.part('p', 'hi', '2026-01-02T10:00:00Z')],
  '{"url":"https://example.com/k","endedAt":"2026-01-02T11:00:00Z","origin":"routine"}')]);
select is(pg_temp.import(array[pg_temp.rec('keep', array[pg_temp.part('p', 'hi')])]) #>> '{records,0,result}', 'unchanged',
  'a re-import without url, end, time or origin changes nothing');
select results_eq($$select url is not null, ended_at is not null, origin, p.said_at is not null
  from public.records r join public.parts p on p.record_id = r.id where r.external_id = 'keep'$$,
  $$values (true, true, 'routine', true)$$, 'and they stay');

-- Positions: a batch with every stored message sets the order; a partial one only appends.
create function pg_temp.order_after(record text, ids text[]) returns text language plpgsql as $$
begin
  perform pg_temp.import(array[pg_temp.rec(record, array(select pg_temp.part(i, i) from unnest(ids) i))]);
  return pg_temp.transcript(record);
end $$;
select is(pg_temp.order_after('o1', '{1,3}'), '1 3', 'a new record keeps batch order');
select is(pg_temp.order_after('o1', '{1,2,3}'), '1 2 3', 'a full batch places a message in the middle');
select is(pg_temp.order_after('o1', '{3,4}'), '1 2 3 4', 'a partial batch appends');
select is(pg_temp.order_after('o1', '{5,2}'), '1 2 3 4 5', 'and moves nothing already stored');
select pg_temp.order_after('o2', '{a,b,s}'), pg_temp.order_after('o2', '{s,c}');
create temp table again as select
  pg_temp.import(array[pg_temp.rec('o2', array(select pg_temp.part(i, i) from unnest('{a,b,s}'::text[]) i))]) as first_half;
grant select on again to authenticated;
select is((select first_half #>> '{records,0,result}' from again), 'unchanged', 'an overlapping half settles');
select is(pg_temp.import(array[pg_temp.rec('o2', array[pg_temp.part('s', 's'), pg_temp.part('c', 'c')])])
  #>> '{records,0,result}', 'unchanged', 'and so does the other');

-- Other repeats settle too.
create function pg_temp.titled(record text, part text, title text) returns jsonb language sql as $$
  select pg_temp.rec(record, array[pg_temp.part(part, part)],
    jsonb_build_object('title', title, 'url', 'https://example.com/' || title))
$$;
create function pg_temp.alternate(record text, first text, second text) returns text language plpgsql as $$
declare
  results text := '';
begin
  for i in 1..2 loop
    results := concat_ws(' ', results,
      pg_temp.import(array[pg_temp.titled(record, first, first)]) #>> '{records,0,result}',
      pg_temp.import(array[pg_temp.titled(record, second, second)]) #>> '{records,0,result}');
  end loop;
  return (select concat_ws(' ', title, url, split_part(trim(results), ' ', 3), split_part(trim(results), ' ', 4))
    from public.records where external_id = record);
end $$;
select is(pg_temp.alternate('t1', 'Alpha', 'Beta'), 'Alpha https://example.com/Alpha unchanged unchanged',
  'two titles with one start time settle on the first');
select is(pg_temp.alternate('t2', 'Beta', 'Alpha'), 'Beta https://example.com/Beta unchanged unchanged', 'whichever it is');
-- A smaller export with a title that sorts later, then a fuller one.
create temp table exports as select
  pg_temp.rec('t3', array[pg_temp.part('p1', '1')], '{"title":"Zeta","url":"https://example.com/z"}') as small,
  pg_temp.rec('t3', array[pg_temp.part('p1', '1'), pg_temp.part('p2', '2')],
    '{"title":"Alpha","url":"https://example.com/a"}') as big;
grant select on exports to authenticated;
select pg_temp.import(array[small]), pg_temp.import(array[big]) from exports;
select is((select pg_temp.import(array[small]) #>> '{records,0,result}' from exports), 'unchanged',
  'a partial export does not undo a full one');
select is((select pg_temp.import(array[big]) #>> '{records,0,result}' from exports), 'unchanged', 'and both settle');
select is(pg_temp.import(array[pg_temp.rec('t1', array[pg_temp.part('Alpha', 'Alpha'), pg_temp.part('Beta', 'Beta')],
  '{"title":"Arch"}')]) #>> '{records,0,result}', 'updated', 'a full export can still rename');
select is((select title from public.records where external_id = 't1'), 'Arch', 'to anything');
create temp table twice as select array[pg_temp.note('r1', 'first'), pg_temp.note('r1', 'last')] as notes;
grant select on twice to authenticated;
select is((select jsonb_array_length(pg_temp.import('{}', notes) -> 'notes') from twice), 1, 'a repeated note is one note');
select is((select pg_temp.import('{}', notes) #>> '{notes,0,result}' from twice), 'unchanged', 'and settles');
select is((select body from public.notes where external_id = 'r1'), 'last', 'on its last copy');

-- Project hints, limits and bad records.
reset role;
insert into public.projects (id, owner_id, name, folders) values ('proj_00000000000a', auth.uid(), 'Home', '{/work/home}'),
  ('proj_00000000000b', auth.uid(), 'Shed', '{/work/home/shed/}'), ('proj_00000000000c', auth.uid(), 'Named', '{}');
set local role authenticated;
select pg_temp.import(array[
  pg_temp.rec('h-deep', '{}', '{"projectHint":{"folder":"/work/home/shed/roof"}}'),
  pg_temp.rec('h-top', '{}', '{"projectHint":{"folder":"/work/home/shedding"}}'),
  pg_temp.rec('h-name', '{}', '{"projectHint":{"name":"named"}}'),
  pg_temp.rec('h-slash', '{}', '{"projectHint":{"folder":"/work/home/shed"}}')]);
select results_eq($$select external_id, project_id from public.records where external_id like 'h-%' order by 1$$,
  $$values ('h-deep', 'proj_00000000000b'), ('h-name', 'proj_00000000000c'), ('h-slash', 'proj_00000000000b'),
    ('h-top', 'proj_00000000000a')$$,
  'a folder goes to the project with the longest matching path');
select pg_temp.import(array[pg_temp.rec('h-late', '{}')]);
select pg_temp.import(array[pg_temp.rec('h-late', '{}', '{"projectHint":{"name":"named"}}')]);
select is((select project_id from public.records where external_id = 'h-late'), 'proj_00000000000c',
  'a later hint files a record that had no project');
select pg_temp.import(array[pg_temp.rec('h-late', '{}', '{"projectHint":{"folder":"/work/home"}}')]);
select is((select project_id from public.records where external_id = 'h-late'), 'proj_00000000000c', 'and never moves it');
create temp table crowd as select pg_temp.rec('crowd', '{}', jsonb_build_object('participants',
  (select jsonb_agg('p' || i) from generate_series(1, 200) i))) as first,
  pg_temp.rec('crowd', '{}', '{"participants":["extra"]}') as second;
grant select on crowd to authenticated;
select pg_temp.import(array[first]), pg_temp.import(array[second]) from crowd;
select is((select cardinality(participants) from public.records where external_id = 'crowd'), 200, 'participants are capped');
select throws_ok(format('select pg_temp.import(array[%L::jsonb])', bad), 'PT400',
  'A record or note in this batch is invalid. Send them one at a time to find it.', 'a bad record is refused plainly')
from unnest(array[pg_temp.rec('bad', '{}', '{"kind":"banana"}'), pg_temp.rec('bad', '{}') - 'startedAt',
  pg_temp.rec('bad', '{}', '{"parts":"none"}')]) bad;
select throws_ok($$select pg_temp.import('{}', array[pg_temp.note('bad', 'x') - 'title'])$$, 'PT400', null,
  'and so is a bad note');

-- A cut-off copy of a message never replaces the whole one.
create function pg_temp.said(record text, variadic texts text[]) returns text language plpgsql as $$
begin
  perform pg_temp.import(array[pg_temp.rec(record, array(select pg_temp.part('p', t) from unnest(texts) t))]);
  return pg_temp.transcript(record);
end $$;
select pg_temp.said('cut', E'the full\nlong message');
select is(pg_temp.said('cut', t), E'the full\nlong message', 'kept against ' || quote_literal(t))
from unnest(array['the full', E'the full\n ', ' ', '']) t;
select is(pg_temp.said('cut', 'the full long message, edited'), 'the full long message, edited', 'an edit still lands');
select is(pg_temp.said('two', 'the', 'the whole thing'), 'the whole thing', 'of two copies in a batch the longer counts');
select is(pg_temp.said('two2', 'the whole thing', 'the '), 'the whole thing', 'whichever comes first');
select throws_ok($$select pg_temp.said('clash', 'walnut', 'cedar')$$, 'PT400',
  'A record holds two different messages with one id.', 'two different messages with one id are refused, not dropped');
select pg_temp.import(array[pg_temp.rec('sp2', array[pg_temp.part('p', 'hi') || '{"speaker":"Ada"}',
  pg_temp.part('p', 'hi') || '{"speaker":"Bo"}'])]);
select is((select p.speaker from public.parts p join public.records r on r.id = p.record_id where r.external_id = 'sp2'),
  'Bo', 'otherwise the last copy counts');

-- Nothing empty or missing erases what is there.
select pg_temp.import(array[pg_temp.rec('keep', array[pg_temp.part('p', 'hi')],
  '{"title":"","startedAt":"2026-01-01T10:00:00Z"}')]);
select is((select title from public.records where external_id = 'keep'), 'Fence', 'an empty title keeps the title');
select pg_temp.import('{}', array[pg_temp.note('r1', '')]);
select is((select body from public.notes where external_id = 'r1'), 'last', 'an empty note body keeps the body');
select pg_temp.import('{}', array[pg_temp.note('s1', 'longer', 'summary')]);
select ok((select record_id is not null from public.notes where external_id = 's1'), 'a note keeps its record');
select throws_ok($$select pg_temp.import('{}', array(select pg_temp.note(i::text, 'x') from generate_series(1, 101) i))$$,
  'PT400', null, 'too many notes are refused');

-- A second user with the same ids gets rows of their own.
select pg_temp.import('{}', array[pg_temp.note('w', 'waiting', 'summary', 'w-record')]);
create temp table a_places as select pg_temp.places() as places;
select pg_temp.as_user('b');
select is(public.import_state('codex', array['x1']), '[]'::jsonb, 'a second user cannot probe the first user''s records');
select is(pg_temp.import(array[pg_temp.rec('x1', array[pg_temp.part('p1', 'theirs')])], array[pg_temp.note('n1', 'theirs')])
  #>> '{records,0,result}', 'added', 'the same external id is a new record for them');
select is(pg_temp.import(array[pg_temp.rec('w-record', '{}', '{"projectHint":{"name":"Home"}}')]) #>> '{records,0,result}',
  'added', 'nor file into the first user''s projects');
select pg_temp.as_user('a');
select is(pg_temp.places(), (select places from a_places), 'and the first user''s rows are untouched');
select public.import_records('claude', jsonb_build_array(pg_temp.rec('w-record', '{}')));
select is((select record_id from public.notes where external_id = 'w'), null, 'nor does another source''s record link a note');

select * from finish();
rollback;
