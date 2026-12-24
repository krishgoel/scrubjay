begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-00000000000b', 'b@example.com');

create function pg_temp.as_user(who text) returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', repeat(who, 8) || '-0000-0000-0000-00000000000' || who, 'role', 'authenticated')::text, true)
$$;
-- A record whose parts are named by position, each saying its word.
create function pg_temp.rec(id text, words text, kind text default 'meeting') returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', kind, 'title', 'Weekly', 'startedAt', '2026-01-02T10:00:00Z',
    'parts', coalesce((select jsonb_agg(jsonb_build_object('externalId', (i - 1)::text, 'role', 'speaker', 'text', w) order by i)
      from unnest(string_to_array(words, ' ')) with ordinality u(w, i)), '[]'))
$$;
create function pg_temp.note(id text, body text, record text default 'm') returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', 'note', 'title', 'Notes', 'body', body,
    'recordExternalId', record, 'writtenAt', '2026-01-03T10:00:00Z')
$$;
create function pg_temp.import(records jsonb[], notes jsonb[] default '{}') returns jsonb language sql as $$
  select public.import_records('pocket', to_jsonb(records), to_jsonb(notes))
$$;
create function pg_temp.shown(record text) returns text language sql as $$
  select string_agg(p.text, ' ' order by p.position, p.id) from public.parts p
  join public.records r on r.id = p.record_id
  where r.external_id = record and r.owner_id = auth.uid() and p.superseded_at is null
$$;
create function pg_temp.found(word text) returns int language sql as $$
  select jsonb_array_length(public.search(jsonb_build_object('query', word)) -> 'results')
$$;
create function pg_temp.notes() returns text language sql as $$
  select string_agg(external_id, ' ' order by external_id) from public.notes
  where superseded_at is null and owner_id = auth.uid()
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;
select pg_temp.as_user('a');

select pg_temp.import(array[pg_temp.rec('m', 'alpha bravo charlie'), pg_temp.rec('c', 'alpha bravo charlie', 'conversation')]);
select pg_temp.import(array[pg_temp.rec('c', 'alpha', 'conversation'), pg_temp.rec('m', '')]);
select is(pg_temp.shown('c'), 'alpha bravo charlie', 'a conversation sent partially never hides anything');
select is(pg_temp.shown('m'), 'alpha bravo charlie', 'an empty meeting batch hides nothing');

-- Evidence quoting the part that will go.
reset role;
insert into public.memories (id, owner_id, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'fact', 'F', 'observed', 'active', 'owner');
insert into public.memory_versions (memory_id, owner_id, version, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 1, 'fact', 'F', 'observed', 'active', 'owner');
insert into public.memory_evidence (memory_id, owner_id, version, record_id, part_id, quote)
  select 'mem_000000000001', p.owner_id, 1, p.record_id, p.id, p.text from public.parts p
  join public.records r on r.id = p.record_id where r.external_id = 'm' and p.text = 'charlie';
update public.records set content_changed_at = '2000-01-01';
set local role authenticated;

select is(pg_temp.import(array[pg_temp.rec('m', 'alpha delta')]) #> '{records,0,parts}',
  '{"added":0,"updated":1,"unchanged":1,"superseded":1}'::jsonb, 'a shorter transcription is counted');
select is(pg_temp.shown('m'), 'alpha delta', 'and the old tail is no longer shown');
select ok((select content_changed_at > '2000-01-01' from public.records where external_id = 'm'), 'which is a content change');
select is((select count(*) from public.memory_evidence e join public.parts p on p.id = e.part_id where e.quote = 'charlie'),
  1::bigint, 'the evidence and its part are kept');
select is(pg_temp.found('charlie'), 1, 'search finds it only in the conversation');
select is((select count(*) from jsonb_object_keys(public.import_state('pocket', array['m']) #> '{0,parts}')), 2::bigint,
  'the app is told only the current parts');
create temp table place as select string_agg(ctid::text, ',' order by id) as at from public.parts;
select is(pg_temp.import(array[pg_temp.rec('m', 'alpha delta')]) #>> '{records,0,result}', 'unchanged',
  'the same import again is unchanged');
select is((select string_agg(ctid::text, ',' order by id) from public.parts), (select at from place), 'and rewrites nothing');
select is(pg_temp.import(array[pg_temp.rec('m', 'alpha delta charlie')]) #> '{records,0,parts}',
  '{"added":0,"updated":1,"unchanged":2,"superseded":0}'::jsonb, 'a part that comes back is restored');
select is(pg_temp.shown('m'), 'alpha delta charlie', 'and shown');
select pg_temp.import(array[pg_temp.rec('twice', 'one two')]);
select is(pg_temp.import(array[pg_temp.rec('twice', 'one'), pg_temp.rec('twice', 'one two')]) #>> '{records,1,result}',
  'unchanged', 'a meeting listed twice in a batch is judged as a whole');

select pg_temp.import(array[pg_temp.rec('split', 'a b'),
  jsonb_set(pg_temp.rec('split', 'c d'), '{parts}', '[{"externalId":"2","role":"speaker","text":"c"},{"externalId":"3","role":"speaker","text":"d"}]')]);
select is(pg_temp.shown('split'), 'a b c d', 'a meeting listed in two pieces keeps the batch''s order');

-- The same part twice, the second copy with nothing in it.
select pg_temp.import(array[pg_temp.rec('copies', 'hello'), jsonb_set(pg_temp.rec('copies', 'x'), '{parts,0,text}', '""')]);
select pg_temp.import(array[jsonb_set(pg_temp.rec('copies2', 'hello'), '{parts,0,speaker}', '"Ada"'),
  jsonb_set(pg_temp.rec('copies2', 'hello'), '{parts,0,speaker}', '""')]);
select is(pg_temp.shown('copies') || ' ' || (select p.speaker from public.parts p join public.records r on r.id = p.record_id
  where r.external_id = 'copies2'), 'hello Ada', 'a later empty copy of a part erases nothing');

select pg_temp.import(array[pg_temp.rec('differs', 'alpha'), pg_temp.rec('differs', 'bravo')]);
select is(pg_temp.import(array[pg_temp.rec('differs', 'alpha'), pg_temp.rec('differs', 'bravo')]) #>> '{records,0,result}'
  || ' ' || pg_temp.shown('differs'), 'unchanged bravo', 'copies that disagree are settled before anything is written');

-- Note pages.
select pg_temp.import('{}', array[pg_temp.note('m:notes', 'one'), pg_temp.note('m:notes:2', 'two'),
  pg_temp.note('m:notes:3', 'kestrel'), pg_temp.note('m:summary', 's'), pg_temp.note('c:notes', 'c', 'c'),
  pg_temp.note('c:notes:2', 'c', 'c')]);
select pg_temp.import('{}', array[pg_temp.note('c:notes', 'c', 'c')]);
select pg_temp.import('{}', array[pg_temp.note('m:notes:2', 'two')]);
select is(pg_temp.notes(), 'c:notes c:notes:2 m:notes m:notes:2 m:summary',
  'a later page alone hides only the pages after it, and a conversation''s notes are never hidden');
reset role;
update public.notes set body = 'mine', written_by = 'owner' where external_id = 'm:notes:2';
set local role authenticated;
select pg_temp.import('{}', array[pg_temp.note('m:notes', 'one')]);
select is(pg_temp.notes(), 'c:notes c:notes:2 m:notes m:notes:2 m:summary', 'an edited page stays');
select is(pg_temp.found('kestrel'), 0, 'a hidden page is not searched');
select is(pg_temp.import('{}', array[pg_temp.note('m:notes', 'one')]) #>> '{notes,0,result}', 'unchanged', 'and it settles');
select pg_temp.import('{}', array[pg_temp.note('m:notes', 'one'), pg_temp.note('m:notes:3', 'kestrel')]);
select is(pg_temp.found('kestrel'), 1, 'a page that comes back is restored');

-- A page is judged by what was written, not by every copy or field in the batch.
select pg_temp.import(array[pg_temp.rec('n1', 'x'), pg_temp.rec('n2', 'x')],
  array[pg_temp.note('p', '1', 'n1'), pg_temp.note('p:2', 'osprey', 'n1')]);
select pg_temp.import('{}', array[pg_temp.note('p', '1', 'n1') - 'recordExternalId']);
select is(pg_temp.found('osprey'), 0, 'a page resent without its record still hides the later ones');
select pg_temp.import('{}', array[pg_temp.note('q', '1', 'n1'), pg_temp.note('q:2', 'plover', 'n1')]);
select pg_temp.import('{}', array[pg_temp.note('q', '1', 'n1'), pg_temp.note('q', '1', 'n2')]);
select is(pg_temp.found('plover'), 1, 'a discarded copy of a note hides nothing');

-- One meeting can be larger than a batch of many records.
select lives_ok($$select pg_temp.import(array[pg_temp.rec('long', repeat('w ', 4999) || 'w')])$$,
  'one long meeting is accepted whole');
select throws_ok($$select pg_temp.import(array[pg_temp.rec('long', repeat('w ', 1999) || 'w'), pg_temp.rec('m', 'alpha')])$$,
  'PT400', null, 'but not alongside others');

-- Another owner's import with the same ids.
select pg_temp.as_user('b');
select pg_temp.import(array[pg_temp.rec('m', 'zulu')], array[pg_temp.note('m:notes', 'z')]);
select pg_temp.as_user('a');
select is(pg_temp.shown('m') || ' | ' || pg_temp.notes(),
  'alpha delta charlie | c:notes c:notes:2 m:notes m:notes:2 m:notes:3 m:summary p q q:2', 'hides nothing of the first owner''s');

select * from finish();
rollback;
