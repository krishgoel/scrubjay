begin;
create extension if not exists pgtap with schema extensions;
select plan(23);

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com');
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true);

create function pg_temp.meet(id text, variadic lines text[]) returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', 'meeting', 'title', 'Weekly', 'startedAt', '2026-01-02T10:00:00Z',
    'parts', (select jsonb_agg(jsonb_build_object('externalId', i::text, 'role', 'speaker',
      'speaker', split_part(l, ':', 1), 'text', split_part(l, ':', 2)) order by i) from unnest(lines) with ordinality u(l, i)))
$$;
create function pg_temp.import(record jsonb) returns text language sql as $$
  select public.import_records('codex', jsonb_build_array(record)) #>> '{records,0,result}'
$$;
create function pg_temp.shown(record text) returns text language sql as $$
  select string_agg(p.speaker || ':' || p.text, ' / ' order by p.position, p.id) from public.parts p
  join public.records r on r.id = p.record_id where r.external_id = record and p.superseded_at is null
$$;
create function pg_temp.rows(record text) returns bigint language sql as $$
  select count(*) from public.parts p join public.records r on r.id = p.record_id where r.external_id = record
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- Dots never bring a hidden line back.
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi', 'Ada:the door code is 4417'));
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi'));
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi', 'Bo:…'));
select is(pg_temp.shown('door'), 'Ada:Hi / Bo:…', 'a line of dots is shown as sent');
select is(pg_temp.rows('door'), 3::bigint, 'and the hidden line stays hidden');
-- Taking turns settles.
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi'));
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi', 'Bo:…'));
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi', 'Ada:the door code is 4417'));
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi', 'Bo:…'));
select pg_temp.import(pg_temp.meet('door', 'Ada:Hi', 'Ada:the door code is 4417'));
select is(pg_temp.rows('door'), 3::bigint, 'taking turns adds no copies');
select is(pg_temp.shown('door'), 'Ada:Hi / Ada:the door code is 4417', 'and words take the place of dots');

-- A stored line of dots that becomes words is hidden, not overwritten.
select pg_temp.import(pg_temp.meet('dots', 'Ada:…'));
select pg_temp.import(pg_temp.meet('dots', 'Ada:Now I hear you'));
select is(pg_temp.shown('dots') || ' ' || pg_temp.rows('dots'), 'Ada:Now I hear you 2', 'the dots are kept beside the words');

-- A meeting that only loses lines has changed.
select pg_temp.import(pg_temp.meet('short', 'Ada:one', 'Ada:two'));
reset role;
update public.records set content_changed_at = '2000-01-01';
set local role authenticated;
select pg_temp.import(pg_temp.meet('short', 'Ada:one'));
select ok((select content_changed_at > '2000-01-01' from public.records where external_id = 'short'),
  'losing a line is a content change');

-- A cut-off copy leaves the time alone.
create function pg_temp.said(body text, at text) returns jsonb language sql as $$
  select jsonb_build_object('externalId', 'time', 'kind', 'conversation', 'title', 'T', 'startedAt', '2026-01-02T10:00:00Z',
    'parts', jsonb_build_array(jsonb_build_object('externalId', 'p', 'role', 'user', 'text', body, 'saidAt', at)))
$$;
grant execute on function pg_temp.said(text, text) to authenticated;
select pg_temp.import(pg_temp.said('the whole message', '2026-01-02T10:00:00Z'));
select pg_temp.import(pg_temp.said('the whole', '2026-01-02T11:00:00Z'));
select is((select said_at from public.parts where external_id = 'p'), '2026-01-02T10:00:00Z'::timestamptz,
  'nor when it was said');

-- An empty recording takes a new title only from the same start.
select pg_temp.import('{"externalId":"mute","kind":"meeting","title":"Recording 1","startedAt":"2026-01-02T10:00:00Z","parts":[]}');
select pg_temp.import('{"externalId":"mute","kind":"meeting","title":"Another","startedAt":"2026-01-02T11:00:00Z","parts":[]}');
select is((select title from public.records where external_id = 'mute'), 'Recording 1', 'a later start does not rename it');

-- A note with no body in one listing keeps the other's words.
create function pg_temp.note(id text, extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', 'note', 'title', 'N', 'writtenAt', '2026-01-03T10:00:00Z') || extra
$$;
grant execute on function pg_temp.note(text, jsonb) to authenticated;
select public.import_records('codex', '[]', jsonb_build_array(pg_temp.note('n1', '{"body":"words"}'), pg_temp.note('n1', '{}')));
select public.import_records('codex', '[]', jsonb_build_array(pg_temp.note('n2', '{"body":"words"}'), pg_temp.note('n2', '{"body":null}')));
select results_eq($$select body from public.notes where external_id in ('n1', 'n2') order by external_id$$,
  array['words', 'words'], 'a missing or null body is blank too');

-- More ways a copy can be cut off.
create function pg_temp.cut(body text) returns text language plpgsql as $$
begin
  perform public.import_records('codex', jsonb_build_array(pg_temp.said(body, '2026-01-02T10:00:00Z')));
  return (select text from public.parts where external_id = 'p');
end $$;
grant execute on function pg_temp.cut(text) to authenticated;
select is(pg_temp.cut(t), 'the whole message', 'kept against ' || quote_literal(t))
from unnest(array[U&'the whole\202F', U&'the whole\2009', E'the whole\x0b', U&'the whole\00AD',
  U&'the whole\2028', U&'the whole\200A']) t;
create function pg_temp.line(id text, body text) returns text language sql as $$
  select pg_temp.import(jsonb_build_object('externalId', id, 'kind', 'conversation', 'title', 'T',
    'startedAt', '2026-01-02T10:00:00Z', 'parts',
    jsonb_build_array(jsonb_build_object('externalId', id, 'role', 'user', 'text', body))))
$$;
grant execute on function pg_temp.line(text, text) to authenticated;
select pg_temp.line('sep', E'first line\nsecond line');
select is(pg_temp.line('sep', t), 'unchanged', 'a line end in the middle: ' || quote_literal(t))
from unnest(array[U&'first line\2028second', U&'first line\2029second', E'first line\rsecond']) t;

-- Where the verb comes last, a shorter sentence is an edit, not a cut.
select pg_temp.line('ja', '行くつもりはない。');
select pg_temp.line('ja', '行く。');
select is((select text from public.parts where external_id = 'ja'), '行く。', 'the edit is stored');

-- A meeting is often synced before it is transcribed and named.
create function pg_temp.sync(id text, kind text, title text, words text default null, at text default '2026-01-02T10:00:00Z')
returns text language sql as $$
  select pg_temp.import(jsonb_build_object('externalId', id, 'kind', kind, 'title', title, 'startedAt', at,
    'parts', case when words is null then '[]'::jsonb
      else jsonb_build_array(jsonb_build_object('externalId', '1', 'role', 'speaker', 'text', words)) end))
$$;
create function pg_temp.title(wanted text) returns text language sql as $$
  select title from public.records where external_id = wanted
$$;
grant execute on all functions in schema pg_temp to authenticated;
select pg_temp.sync('hush', 'meeting', 'Recording 2');
select pg_temp.sync('hush', 'meeting', 'Budget', 'hello');
select is(pg_temp.title('hush'), 'Budget', 'the transcript brings the name');
select pg_temp.sync('later', 'meeting', 'Recording 3');
select pg_temp.sync('later', 'meeting', 'Roof', 'hello', '2026-01-02T10:05:00Z');
select is(pg_temp.title('later'), 'Roof', 'whatever start it gives');
select pg_temp.sync('quiet', 'meeting', 'Recording 4');
select pg_temp.sync('quiet', 'meeting', '', 'hello');
select is(pg_temp.title('quiet'), 'Recording 4', 'an empty title does not take its place');
select pg_temp.sync('kept', 'meeting', 'Plan', 'hello');
select pg_temp.sync('kept', 'meeting', 'Other', 'hello', '2026-01-02T10:05:00Z');
select is(pg_temp.title('kept'), 'Plan', 'a meeting that had words keeps its name against a later start');

select * from finish();
rollback;
