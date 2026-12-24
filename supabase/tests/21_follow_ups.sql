-- Left from review: the source filter and the quote limit around support, and what undo brings back to a note.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com');
create function pg_temp.as_user(client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', 'aaaaaaaa-0000-0000-0000-00000000000a', 'role', 'authenticated', 'client_id', client))::text, true)
$$;
select pg_temp.as_user();
insert into public.sources (id, kind) values ('src_000000000001', 'pocket');
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'meeting', now()),
  ('rec_000000000002', 'src_000000000001', 'x2', 'meeting', now());
insert into public.parts (record_id, external_id, position, role, text) values
  ('rec_000000000001', 'p', 0, 'speaker', 'The kiln runs at night.'),
  ('rec_000000000002', 'p', 0, 'speaker', 'Words to run over.');
create temp table quoted as select jsonb_build_array(jsonb_build_object('record_id', record_id,
  'part_id', 'part_' || id, 'quote', text)) as evidence from public.parts where record_id = 'rec_000000000001';
grant select on quoted to authenticated;
-- A pending summary, a pending note and a superseded note, as import leaves them.
insert into public.notes (id, kind, title, body, source_id, external_id, record_external_id, written_by, superseded_at)
values ('note_000000000001', 'summary', 'Early', 'As imported', 'src_000000000001', 'n1', 'later', 'import', null),
  ('note_000000000002', 'note', 'Pending', 'As imported', 'src_000000000001', 'n2', 'later', 'import', null),
  ('note_000000000003', 'note', 'Old', 'As imported', 'src_000000000001', 'n3', null, 'import', now()),
  ('note_000000000004', 'summary', 'Soon', 'As imported', 'src_000000000001', 'n4', 'x9', 'import', null);
insert into public.note_versions (note_id, version, title, body, written_by)
  select id, 1, title, body, 'import' from public.notes;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- A quote, then support that has none.
select pg_temp.as_user('client-1');
create temp table m as select public.remember(jsonb_build_object('statement', 'The kiln runs at night', 'kind', 'fact',
  'basis', 'observed', 'evidence', (select evidence from quoted))) ->> 'id' as id;
grant select on m to authenticated;
select public.revise_memory(jsonb_build_object('id', id, 'version', v, 'action', 'support')) from m,
  generate_series(1, 20) v order by v;
select is(public.search('{"query":"kiln","in":["memory"],"source":"pocket"}') #>> '{results,0,id}', id,
  'a source filter finds a memory quoted before it was supported') from m;
reset role;
select is((select count(quote) from private.quotes((select id from m), 21)), 1::bigint,
  'support without a quote cannot push a real one out of the limit');
set local role authenticated;

-- A run edits all three, and is undone.
select pg_temp.as_user('client-1');
create temp table run as select public.get_pending('{}') ->> 'run_id' as id;
grant select on run to authenticated;
select public.submit_run(jsonb_build_object('run_id', id, 'notes', '[
  {"kind":"summary","id":"note_000000000001","version":1,"title":"Early","body":"New","record_id":"rec_000000000002"},
  {"kind":"note","id":"note_000000000002","version":1,"title":"Pending","body":"New","record_id":"rec_000000000002"},
  {"kind":"note","id":"note_000000000003","version":1,"title":"Old","body":"New"},
  {"kind":"summary","id":"note_000000000004","version":1,"title":"Soon","body":"New","record_id":"rec_000000000002"}]'::jsonb))
  from run;
-- One of the records waited for arrives before the undo.
reset role;
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000009', 'src_000000000001', 'x9', 'meeting', now());
set local role authenticated;
select pg_temp.as_user();
select is(public.undo_run(id) ->> 'undone', '4', 'four edits undone') from run;
reset role;
select is((select string_agg(concat_ws(' ', title, record_id, record_external_id), ', ' order by id) from public.notes
  where id < 'note_000000000003'), 'Early later, Pending later', 'both wait for their record again');
select is((select concat_ws(' ', body, record_id, record_external_id) from public.notes where id = 'note_000000000004'),
  'As imported rec_000000000009', 'one whose record arrived meanwhile goes onto it');
select ok((select superseded_at is not null from public.notes where id = 'note_000000000003'),
  'and the superseded note is superseded again');

-- Context that cannot hold everything says so.
reset role;
delete from public.memories;
set local role authenticated;
select public.remember(jsonb_build_object('statement', repeat('प', 280), 'kind', 'instruction', 'basis', 'stated'));
select is(public.get_context('{"max_tokens":200}') ->> 'text',
  '(1 did not fit. Ask with a higher max_tokens, or use search.)', 'too long to fit is not nothing saved');
select public.remember('{"statement":"Likes short answers","kind":"preference","basis":"stated"}');
select ok(public.get_context('{"max_tokens":200}') ->> 'text' ~
  '^- preference: Likes short answers [^\n]*\n\(1 more did not fit\.', 'a shorter one still gets in');
select ok(public.get_context('{"max_tokens":2000}') ->> 'text' ~ '^- instruction.*preference' and
  public.get_context('{"max_tokens":2000}') ->> 'text' !~ 'did not fit', 'all fit, and nothing is said');
-- One call each: within one, the earlier ones would count as similar.
select public.remember(jsonb_build_object('statement', md5('a' || i) || ' ' || md5('b' || i), 'kind', 'fact',
  'basis', 'stated')) from generate_series(1, 12) i;
select ok(octet_length(public.get_context('{"max_tokens":200}') ->> 'text') <= 600, 'the closing line is inside the budget');

-- Quotes of superseded words, which an AI is not shown, and a report: neither kind can crowd out the other.
reset role;
update public.parts set superseded_at = now() where record_id = 'rec_000000000002';
insert into public.memories (id, owner_id, kind, statement, basis, status, written_by) values ('mem_00000000000b',
  'aaaaaaaa-0000-0000-0000-00000000000a', 'fact', 'Old words', 'stated', 'active', 'owner');
insert into public.memory_versions (owner_id, memory_id, version, kind, statement, basis, status, written_by)
  select owner_id, id, 1, kind, statement, basis, status, written_by from public.memories where id = 'mem_00000000000b';
insert into public.memory_evidence (owner_id, memory_id, version, reported_by) values
  ('aaaaaaaa-0000-0000-0000-00000000000a', 'mem_00000000000b', 1, 'client-1');
insert into public.memory_evidence (owner_id, memory_id, version, record_id, part_id, quote)
  select owner_id, 'mem_00000000000b', 1, record_id, id, 'Words to run over.'
  from public.parts, generate_series(1, 20) where record_id = 'rec_000000000002';
set local role authenticated;
select pg_temp.as_user('client-1');
select is(jsonb_array_length(public.fetch('{"id":"mem_00000000000b","include":["evidence"]}') #> '{item,evidence}'), 1,
  'the report is still shown');
reset role;
insert into public.memory_evidence (owner_id, memory_id, version, reported_by)
  select 'aaaaaaaa-0000-0000-0000-00000000000a', 'mem_00000000000b', 1, 'client-1' from generate_series(1, 30);
select ok((select count(quote) > 0 from private.quotes('mem_00000000000b', 1)),
  'and reports never hide that records were behind it');

select * from finish();
rollback;
