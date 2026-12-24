begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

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
  E'line one\r\nline two of it.']) t;
select pg_temp.import(pg_temp.rec('dots', array[pg_temp.part('the whole…'), pg_temp.part('the whole message')]));
select is(pg_temp.said('dots'), 'assistant|Bot|the whole message', 'in one call the whole one wins over a cut one');
select pg_temp.import(pg_temp.rec('dots2', array[pg_temp.part('the whole message'), pg_temp.part('the whole mess...')]));
select is(pg_temp.said('dots2'), 'assistant|Bot|the whole message', 'in either order');
select pg_temp.import(pg_temp.rec('dots2', array[pg_temp.part('the whole message, and more')]));
select is(pg_temp.said('dots2'), 'assistant|Bot|the whole message, and more', 'an edit still lands, stored as sent');

-- A blank body is not words.
select pg_temp.body('n', 'two coats');
select is(pg_temp.body('n', t), 'two coats', 'a note keeps its words against ' || quote_literal(t))
from unnest(array['', E' \n\t', chr(160)]) t;

-- One record listed twice in a call settles.
create temp table twice as select
  pg_temp.rec('tw', array[pg_temp.part('one', id => '1')], '{"title":"Gate"}') as a,
  pg_temp.rec('tw', array[pg_temp.part('two', id => '2')], '{"title":"Arch"}') as b;
grant select on twice to authenticated;
select is((select pg_temp.import(a, b) from twice), 'added', 'it is one record');
select is((select pg_temp.import(a, b) from twice), 'unchanged', 'and the same call again changes nothing');
select is(pg_temp.said('tw'), 'assistant|Bot|one / assistant|Bot|two', 'keeping the messages of both');
select throws_ok($$select pg_temp.import(pg_temp.rec('tw2', array[pg_temp.part('walnut')]),
  pg_temp.rec('tw2', array[pg_temp.part('cedar')]))$$, 'PT400', 'A record holds two different messages with one id.',
  'two listings that disagree are refused');

-- Overlapping listings keep the order the messages came in, not the order of their last mention.
select pg_temp.import(pg_temp.rec('over', array[pg_temp.part('a', id => 'a'), pg_temp.part('b', id => 'b'),
  pg_temp.part('c', id => 'c')]), pg_temp.rec('over', array[pg_temp.part('a', id => 'a'), pg_temp.part('b', id => 'b')]));
select is(pg_temp.said('over'), 'assistant|Bot|a / assistant|Bot|b / assistant|Bot|c', 'order holds');

-- A recording with no speech can still be renamed.
select pg_temp.import(pg_temp.rec('mute', '{}', '{"kind":"meeting","title":"Recording 1"}'));
select is(pg_temp.import(pg_temp.rec('mute', '{}', '{"kind":"meeting","title":"Site visit"}')), 'updated', 'its title changes');
select is((select title from public.records where external_id = 'mute'), 'Site visit', 'to the new one');

select * from finish();
rollback;
