begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com');
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true);
insert into public.sources (id, kind) values ('src_000000000001', 'claude');
insert into public.records (id, source_id, external_id, kind, started_at) values
  ('rec_000000000001', 'src_000000000001', 'x1', 'conversation', now()),
  ('rec_000000000002', 'src_000000000001', 'x2', 'conversation', now());
insert into public.parts (record_id, external_id, position, role, text) values ('rec_000000000001', 'p1', 0, 'user', 'hello');
insert into public.memories (id, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 'fact', 'Water on Fridays', 'stated', 'active', 'owner');
insert into public.memory_versions (memory_id, version, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 1, 'fact', 'Water on Fridays', 'stated', 'active', 'owner');

select is((select content_hash from public.parts),
  '\x2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'::bytea, 'the database hashes the text');

create function pg_temp.evidence(record text, part text, quote text, reporter text) returns text language sql as $$
  select format('insert into public.memory_evidence (memory_id, version, record_id, part_id, quote, reported_by)
    values (%L, 1, %L, %s, %L, %L)', 'mem_000000000001', record,
    case when part is null then 'null' else format('(select id from public.parts where external_id = %L)', part) end,
    quote, reporter)
$$;

select lives_ok(pg_temp.evidence('rec_000000000001', 'p1', 'hello', null), 'evidence can quote a part');
select lives_ok(pg_temp.evidence(null, null, null, 'example-client'), 'evidence can come from a live chat');
select throws_ok(pg_temp.evidence('rec_000000000001', null, 'hello', 'x'), '23514', null, 'no evidence without a part');
select throws_ok(pg_temp.evidence(null, 'p1', 'hello', 'x'), '23514', null, 'no evidence without a record');
select throws_ok(pg_temp.evidence('rec_000000000001', 'p1', null, 'x'), '23514', null, 'no evidence without a quote');
select throws_ok(pg_temp.evidence(null, null, 'hello', 'x'), '23514', null, 'no quote without a source');
select throws_ok(pg_temp.evidence(null, null, null, null), '23514', null, 'no evidence from nobody');
select throws_ok(pg_temp.evidence('rec_000000000002', 'p1', 'hello', null), '23503', null, 'the part must be in that record');

select throws_ok(
  $$insert into public.memory_evidence (memory_id, version, reported_by) values ('mem_000000000001', 2, 'x')$$,
  '23503', null, 'no evidence for a version that does not exist');
create function pg_temp.remember() returns void language plpgsql as $$
begin
  insert into public.memories (id, kind, statement, basis, status, written_by)
    values ('mem_000000000002', 'fact', 'Prune in March', 'stated', 'active', 'owner');
  insert into public.memory_versions (memory_id, version, kind, statement, basis, status, written_by)
    values ('mem_000000000002', 1, 'fact', 'Prune in March', 'stated', 'active', 'owner');
  insert into public.memory_evidence (memory_id, version, reported_by) values ('mem_000000000002', 1, 'owner');
end $$;
select lives_ok('select pg_temp.remember()', 'a memory, its version and evidence save together');

insert into public.projects (id, name) values ('proj_000000000001', 'Garden');
update public.memory_versions set project_id = 'proj_000000000001' where memory_id = 'mem_000000000001';
delete from public.projects;
select is((select project_id from public.memory_versions where memory_id = 'mem_000000000001'),
  'proj_000000000001', 'deleting a project does not rewrite memory history');

select throws_ok(
  $$insert into public.records (source_id, external_id, kind, started_at) values ('src_000000000001', 'x1', 'meeting', now())$$,
  '23505', null, 'a source''s record is imported once');
select throws_ok(
  $$insert into public.parts (record_id, external_id, position, role, text) values ('rec_000000000001', 'p1', 1, 'user', 'again')$$,
  '23505', null, 'a record''s part is imported once');

create function pg_temp.note(kind text, source text, external text) returns text language sql as $$
  select format('insert into public.notes (kind, title, day, source_id, external_id, written_by) values (%L, %L, %L, %L, %L, %L)',
    kind, 'Note', case when kind = 'daily' then current_date end, source, external, 'owner')
$$;
select lives_ok(pg_temp.note('note', 'src_000000000001', 'n1'), 'a note can be imported');
select throws_ok(pg_temp.note('note', 'src_000000000001', 'n1'), '23505', null, 'a source''s note is imported once');
select throws_ok(pg_temp.note('note', 'src_000000000001', null), '23514', null, 'an imported note needs its external id');
select throws_ok(pg_temp.note('note', null, 'n2'), '23514', null, 'an external id needs its source');
select throws_ok(pg_temp.note('daily', 'src_000000000001', 'n3'), '23514', null, 'an imported note is never a daily note');
-- Each on its own source, so one rule cannot hide the other.
insert into public.sources (id, kind) values ('src_000000000002', 'grok'), ('src_000000000003', 'codex');
insert into public.records (source_id, external_id, kind, started_at) values ('src_000000000002', 'x1', 'meeting', now());
select lives_ok(pg_temp.note('note', 'src_000000000003', 'n1'), 'two sources can use the same external id');
select throws_ok($$delete from public.sources where id = 'src_000000000002'$$, '23503', null, 'a source with records cannot be deleted');
select throws_ok($$delete from public.sources where id = 'src_000000000003'$$, '23503', null, 'a source with notes cannot be deleted');

-- A tsvector holds at most 1 MB. These are the heaviest texts for it: distinct words in a 3-byte script,
-- plain and hyphenated (a hyphenated word is indexed whole and again in pieces), filling a whole part.
create function pg_temp.words(word_count int, separator text) returns text language sql as $$
  select left(string_agg(chr(2325 + i % 37) || chr(2325 + i / 37 % 37) || chr(2325 + i / 1369 % 37)
    || separator || chr(2325 + i / 50653 % 37) || chr(2325 + i % 31) || chr(2325 + i % 29), ' '), 1000000)
  from generate_series(1, word_count) i
$$;
create function pg_temp.add_part(name text, content text) returns text language sql as $$
  select format('insert into public.parts (record_id, external_id, position, role, text) values (%L, %L, 1, %L, %L)',
    'rec_000000000001', name, 'user', content)
$$;
select lives_ok(pg_temp.add_part('long', pg_temp.words(150000, '')), 'a very long part of distinct words saves');
select lives_ok(pg_temp.add_part('hyphenated', pg_temp.words(150000, '-')), 'a very long part of hyphenated words saves');
select isnt_empty(
  $$select 1 from public.parts where external_id = 'long'
    and to_tsvector('simple', left(text, 100000)) @@ plainto_tsquery('simple', split_part(text, ' ', 1))$$,
  'its words are searchable');

select * from finish();
rollback;
