begin;
create extension if not exists pgtap with schema extensions;
select plan(64);

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com');
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-0000-0000-00000000000a","role":"authenticated"}', true);

create function pg_temp.part(body text, role text default 'assistant', speaker text default 'Bot', id text default 'p')
returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'role', role, 'speaker', speaker, 'text', body)
$$;
create function pg_temp.rec(id text, parts jsonb[], extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', 'conversation', 'title', 'Fence',
    'startedAt', '2026-01-02T10:00:00Z', 'parts', to_jsonb(parts)) || extra
$$;
create function pg_temp.import(variadic records jsonb[]) returns text language sql as $$
  select string_agg(r ->> 'result', ' ')
  from jsonb_array_elements(public.import_records('codex', to_jsonb(records)) -> 'records') r
$$;
create function pg_temp.said(record text) returns text language sql as $$
  select string_agg(concat_ws('|', p.role, p.speaker, p.text), ' / ' order by p.position, p.id)
  from public.parts p join public.records r on r.id = p.record_id where r.external_id = record
$$;
create function pg_temp.body(note text, sent text) returns text language plpgsql as $$
begin
  perform public.import_records('codex', '[]', jsonb_build_array(jsonb_build_object('externalId', note, 'kind', 'note',
    'title', 'Paint', 'body', sent, 'writtenAt', '2026-01-03T10:00:00Z')));
  return (select body from public.notes where external_id = note);
end $$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

-- Words stay under whoever said them.
select throws_ok($$select pg_temp.import(pg_temp.rec('two', array[pg_temp.part('Yes, I will'),
  pg_temp.part('Yes', 'user', 'Ada')]))$$, 'PT400', 'A record holds two different messages with one id.',
  'one id with two roles is refused');
select pg_temp.import(pg_temp.rec('cut', array[pg_temp.part('Yes, I will')]));
select is(pg_temp.import(pg_temp.rec('cut', array[pg_temp.part('Yes', 'user', 'Ada')])), 'unchanged',
  'a cut-off copy under another role changes nothing');
select is(pg_temp.said('cut'), 'assistant|Bot|Yes, I will', 'not the role, the name or the words');
select pg_temp.import(pg_temp.rec('names', array[pg_temp.part('Yes, I will'), pg_temp.part('Yes', 'assistant', 'Other')]));
select is(pg_temp.said('names'), 'assistant|Bot|Yes, I will', 'in one call the name comes with the whole text');
select pg_temp.import(pg_temp.rec('cut', array[pg_temp.part('No', 'user', '')]));
select is(pg_temp.said('cut'), 'user||No', 'a new message under another role does not inherit the old name');

-- Cut-off copies, however they end or begin.
select pg_temp.import(pg_temp.rec('full', array[pg_temp.part(E'line one\nline two of it.')]));
select is(pg_temp.import(pg_temp.rec('full', array[pg_temp.part(t)])) || ' ' || pg_temp.said('full'),
  E'unchanged assistant|Bot|line one\nline two of it.', 'kept against ' || quote_literal(t))
from unnest(array['line one…', 'line one...', E'line one\r\nline two', 'line one' || chr(160), chr(160), ' line one',
  E'line one\r\nline two of it.', 'line one⋯', 'line one […]', 'line one [...]', U&'line one\200B', U&'line one\3000',
  U&'line one\200E', U&'\200Fline one\2069\FEFF']) t;
select pg_temp.import(pg_temp.rec('dots', array[pg_temp.part('the whole…'), pg_temp.part('the whole message')]));
select is(pg_temp.said('dots'), 'assistant|Bot|the whole message', 'in one call the whole one wins over a cut one');
select pg_temp.import(pg_temp.rec('dots2', array[pg_temp.part('the whole message'), pg_temp.part('the whole mess...')]));
select is(pg_temp.said('dots2'), 'assistant|Bot|the whole message', 'in either order');
select pg_temp.import(pg_temp.rec('dots2', array[pg_temp.part('the whole message, and more')]));
select is(pg_temp.said('dots2'), 'assistant|Bot|the whole message, and more', 'an edit still lands, stored as sent');

-- A blank body is not words.
select pg_temp.body('n', 'two coats');
select is(pg_temp.body('n', t), 'two coats', 'a note keeps its words against ' || quote_literal(t))
from unnest(array['', E' \n\t', chr(160), U&'\200B', U&'\3000', '[…]']) t;
select public.import_records('codex', '[]', jsonb_build_array(n, jsonb_set(n, '{body}', '"  "')))
from (select '{"externalId":"n","kind":"note","title":"Paint","body":"three coats","writtenAt":"2026-01-03T10:00:00Z"}'::jsonb as n) x;
select is((select body from public.notes where external_id = 'n'), 'three coats', 'listed twice, the copy with words counts');

-- One record listed twice in a call is refused, whatever the copies say.
select throws_ok($$select pg_temp.import(pg_temp.rec('tw', array[pg_temp.part('one', id => '1')]),
  pg_temp.rec('tw', array[pg_temp.part('two', id => '2')]))$$, 'PT400',
  'A record is listed twice. Send each listing in its own call.', 'two listings in one call are refused');
select is((select count(*) from public.records where external_id = 'tw'), 0::bigint, 'and nothing is written');

-- Sent in separate calls, listings join, whichever comes first.
create function pg_temp.words(ids text, titles text) returns jsonb language sql as $$
  select pg_temp.rec(ids, array(select pg_temp.part(c, id => c) from string_to_table(titles, null) c))
$$;
create function pg_temp.apart(wanted text, first text, second text) returns text language plpgsql as $$
begin
  perform pg_temp.import(jsonb_set(pg_temp.words(wanted, first), '{title}', to_jsonb(case first when 'abc' then 'Whole' else 'Piece' end))
    || jsonb_build_object('origin', case first when 'abc' then 'main' else 'routine' end));
  perform pg_temp.import(jsonb_set(pg_temp.words(wanted, second), '{title}', to_jsonb(case second when 'abc' then 'Whole' else 'Piece' end))
    || jsonb_build_object('origin', case second when 'abc' then 'main' else 'routine' end));
  return (select concat_ws(' ', string_agg(p.text, '' order by p.position, p.id), r.title, r.origin)
    from public.parts p join public.records r on r.id = p.record_id where r.external_id = wanted group by r.id);
end $$;
grant execute on all functions in schema pg_temp to authenticated;
select is(pg_temp.apart('s' || n, a, b), 'abc Whole routine', a || ' then ' || b)
from (values (1, 'abc', 'ab'), (2, 'ab', 'abc'), (3, 'bc', 'abc'), (4, 'abc', 'bc'), (5, 'c', 'abc'), (6, 'abc', 'c')) v(n, a, b);
create function pg_temp.halves(wanted text, first int, second int) returns text language plpgsql as $$
declare
  half jsonb[] := array[
    pg_temp.rec(wanted, array[pg_temp.part('w', id => 'w') || '{"saidAt":"2026-01-02T10:00:00Z"}',
      pg_temp.part('x', id => 'x') || '{"saidAt":"2026-01-02T10:01:00Z"}']),
    pg_temp.rec(wanted, array[pg_temp.part('y', id => 'y') || '{"saidAt":"2026-01-02T11:00:00Z"}',
      pg_temp.part('z', id => 'z') || '{"saidAt":"2026-01-02T11:01:00Z"}'],
      '{"startedAt":"2026-01-02T11:00:00Z","title":"Later","origin":"routine"}')];
begin
  perform pg_temp.import(half[first]);
  perform pg_temp.import(half[second]);
  return (select concat_ws(' ', string_agg(p.text, '' order by p.said_at), r.title, r.origin, r.started_at = '2026-01-02T10:00:00Z')
    from public.parts p join public.records r on r.id = p.record_id where r.external_id = wanted group by r.id);
end $$;
grant execute on all functions in schema pg_temp to authenticated;
select is(pg_temp.halves('h1', 1, 2), 'wxyz Fence routine t', 'the early half then the later one');
select is(pg_temp.halves('h2', 2, 1), 'wxyz Fence routine t', 'the later half then the early one');

-- A repeat changes nothing about the record.
create temp table full_rec as select pg_temp.rec('again', array[pg_temp.part('hi')],
  '{"title":"Gate","endedAt":"2026-01-02T11:00:00Z","participants":["Bo","Ada"]}') as r;
grant select on full_rec to authenticated;
select pg_temp.import(r) from full_rec;
select is((select pg_temp.import(r) from full_rec), 'unchanged', 'a repeat settles');
select results_eq($$select title, started_at, ended_at, participants from public.records where external_id = 'again'$$,
  $$values ('Gate', '2026-01-02T10:00:00Z'::timestamptz, '2026-01-02T11:00:00Z'::timestamptz, array['Ada', 'Bo'])$$,
  'with the same title, dates and participants');

-- Meetings: a new transcript may split lines differently, so a line never stands in for another.
create function pg_temp.meet(id text, variadic lines text[]) returns jsonb language sql as $$
  select jsonb_build_object('externalId', id, 'kind', 'meeting', 'title', 'Weekly', 'startedAt', '2026-01-02T10:00:00Z',
    'parts', (select jsonb_agg(jsonb_build_object('externalId', i::text, 'role', 'speaker',
      'speaker', split_part(l, ':', 1), 'text', split_part(l, ':', 2)) order by i) from unnest(lines) with ordinality u(l, i)))
$$;
create function pg_temp.shown(record text) returns text language sql as $$
  select string_agg(p.speaker || ':' || p.text, ' / ' order by p.position, p.id) from public.parts p
  join public.records r on r.id = p.record_id where r.external_id = record and p.superseded_at is null
$$;
create function pg_temp.rows(record text) returns bigint language sql as $$
  select count(*) from public.parts p join public.records r on r.id = p.record_id where r.external_id = record
$$;
grant execute on all functions in schema pg_temp to authenticated;
select pg_temp.import(pg_temp.meet('split', 'Ada:We ship on Friday and tell nobody', 'Bo:Agreed'));
select pg_temp.import(pg_temp.meet('split', 'Bo:We ship', 'Ada:on Friday and tell nobody', 'Bo:Agreed'));
select is(pg_temp.shown('split'), 'Bo:We ship / Ada:on Friday and tell nobody / Bo:Agreed',
  'a new split is shown as sent');

select pg_temp.import(pg_temp.meet('blank', 'Ada:We start', 'Bo:Fine'));
select is(pg_temp.import(pg_temp.meet('blank', 'Cy:', 'Bo:…')), 'unchanged', 'blank lines replace nothing');
select is(pg_temp.shown('blank'), 'Ada:We start / Bo:Fine', 'not words or names');
select pg_temp.import(pg_temp.meet('blank', ':We stop', 'Bo:Fine'));
select is(pg_temp.shown('blank'), ':We stop / Bo:Fine', 'new words do not inherit a name');
select pg_temp.import(pg_temp.meet('named', 'Speaker 1:Morning'));
select pg_temp.import(pg_temp.meet('named', 'Ada:Morning'));
select is(pg_temp.shown('named') || ' ' || pg_temp.rows('named'), 'Ada:Morning 1', 'a corrected name updates the line');
select pg_temp.import(pg_temp.meet('named', ':Morning'));
select is(pg_temp.shown('named'), 'Ada:Morning', 'and a missing one keeps it');
select pg_temp.import(pg_temp.rec('renamed', array[pg_temp.part('Morning')]));
select pg_temp.import(pg_temp.rec('renamed', array[pg_temp.part('Morning', speaker => 'Ada')]));
select is(pg_temp.said('renamed'), 'assistant|Ada|Morning', 'in a conversation too');

-- Changed words get their own part; the old one is hidden and keeps its evidence.
select pg_temp.import(pg_temp.meet('dep', 'Bo:I will pay the deposit', 'Ada:Good'));
create temp table said as select p.id from public.parts p join public.records r on r.id = p.record_id
  where r.external_id = 'dep' and p.external_id = '1';
grant select on said to authenticated;
reset role;
insert into public.memories (id, owner_id, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 'fact', 'F', 'observed', 'active', 'owner');
insert into public.memory_versions (memory_id, owner_id, version, kind, statement, basis, status, written_by)
  values ('mem_000000000001', 'aaaaaaaa-0000-0000-0000-00000000000a', 1, 'fact', 'F', 'observed', 'active', 'owner');
insert into public.memory_evidence (memory_id, owner_id, version, record_id, part_id, quote)
  select 'mem_000000000001', p.owner_id, 1, p.record_id, p.id, p.text from public.parts p join said using (id);
set local role authenticated;
select is(public.import_records('codex', jsonb_build_array(pg_temp.meet('dep', 'Ada:See you at noon', 'Ada:Good')))
  #> '{records,0,parts}', '{"added":0,"updated":1,"unchanged":1,"superseded":0}'::jsonb, 'a changed line is counted as updated');
select is((select p.speaker || ':' || p.text || ' ' || (p.superseded_at is not null) from public.memory_evidence e
  join public.parts p on p.id = e.part_id), 'Bo:I will pay the deposit true', 'the evidence still points at what was said');
select is(pg_temp.shown('dep'), 'Ada:See you at noon / Ada:Good', 'and the new words are shown');
create temp table places as select string_agg(ctid::text, ',' order by id) as at from public.parts;
select is(pg_temp.import(pg_temp.meet('dep', 'Ada:See you at noon', 'Ada:Good')), 'unchanged', 'a repeat settles');
select is((select string_agg(ctid::text, ',' order by id) from public.parts), (select at from places), 'and rewrites nothing');
select pg_temp.import(pg_temp.meet('dep', 'Bo:I will pay the deposit.', 'Ada:Good'));
select is((select id from public.parts where id = (select id from said) and superseded_at is null), (select id from said),
  'the old words coming back use their old part');
select pg_temp.import(pg_temp.meet('dep', 'Ada:See you at noon', 'Ada:Good'));
select pg_temp.import(pg_temp.meet('dep', 'Bo:I will pay the deposit', 'Ada:Good'));
select pg_temp.import(pg_temp.meet('dep', 'Ada:See you at noon', 'Ada:Good'));
select is(pg_temp.rows('dep'), 3::bigint, 'taking turns piles nothing up');

-- Search passages and matches come from current lines only.
select pg_temp.import(pg_temp.meet('zoo', 'Ada:the wombat sleeps'));
select pg_temp.import(pg_temp.meet('zoo', 'Ada:the wombat digs'));
select ok((select s like '%digs%' and s not like '%sleeps%'
  from (select public.search('{"query":"wombat"}')::text as s) q), 'a passage shows current words');
select is(jsonb_array_length(public.search('{"query":"sleeps"}') -> 'results'), 0, 'hidden words match nothing');
select ok((select s not like '%sleeps%' from (select public.search('{"query":"weekly"}')::text as s) q),
  'nor does a title match show them');

-- A new transcript can reorder lines, or only lose some.
select pg_temp.import(pg_temp.meet('order', 'Ada:one', 'Bo:two'));
select pg_temp.import(jsonb_set(pg_temp.meet('order', 'Ada:one', 'Bo:two'), '{parts}',
  '[{"externalId":"2","role":"speaker","speaker":"Bo","text":"two"},{"externalId":"1","role":"speaker","speaker":"Ada","text":"one"}]'));
select is(pg_temp.shown('order'), 'Bo:two / Ada:one', 'a reordered meeting');
select is(public.import_records('codex', jsonb_build_array(pg_temp.meet('order', 'Ada:one'))) #> '{records,0,parts}',
  '{"added":0,"updated":1,"unchanged":0,"superseded":1}'::jsonb, 'a meeting that only loses lines');
select is(pg_temp.shown('order'), 'Ada:one', 'shows what is left');

-- A page hides only later pages of its own note.
select pg_temp.import(pg_temp.meet('pages', 'Ada:hi'));
select public.import_records('codex', '[]', (select jsonb_agg(jsonb_build_object('externalId', n, 'kind', 'note', 'title', 'N',
  'body', n, 'recordExternalId', 'pages', 'writtenAt', '2026-01-03T10:00:00Z'))
  from unnest(array['agenda', 'agenda:2', 'recap', 'recap:2']) n));
select public.import_records('codex', '[]', '[{"externalId":"agenda","kind":"note","title":"N","body":"agenda",
  "recordExternalId":"pages","writtenAt":"2026-01-03T10:00:00Z"}]');
select is((select string_agg(external_id, ' ' order by external_id) from public.notes
  where superseded_at is null and external_id ~ '^(agenda|recap)'), 'agenda recap recap:2', 'and no other note''s');

-- A recording with no speech can still be renamed.
select pg_temp.import(pg_temp.rec('mute', '{}', '{"kind":"meeting","title":"Recording 1"}'));
select is(pg_temp.import(pg_temp.rec('mute', '{}', '{"kind":"meeting","title":"Site visit"}')), 'updated', 'its title changes');
select is((select title from public.records where external_id = 'mute'), 'Site visit', 'to the new one');

select * from finish();
rollback;
