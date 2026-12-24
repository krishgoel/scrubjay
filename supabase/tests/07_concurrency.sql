-- Two connections at once, which one transaction cannot show. So this file commits, through dblink, and
-- removes what it made. inet_server_addr() makes dblink authenticate by password, which it requires.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(6);

select dblink_connect(name, format('host=%s port=%s dbname=%s user=%s password=postgres',
  host(inet_server_addr()), inet_server_port(), current_database(), current_user))
from unnest(array['first', 'second']) name;
select dblink_exec(name, $$set statement_timeout = '20s'$$) from unnest(array['first', 'second']) name;
select dblink_exec('first', $$
  delete from auth.users where id = 'cccccccc-0000-0000-0000-00000000000c';
  insert into auth.users (id, email) values ('cccccccc-0000-0000-0000-00000000000c', 'c@example.com')$$);
create function pg_temp.run(name text, query text) returns void language plpgsql as $$
begin
  perform * from dblink(name, query) as t(x text);
end $$;
select pg_temp.run(name, $$select set_config('request.jwt.claims',
  '{"sub":"cccccccc-0000-0000-0000-00000000000c","role":"authenticated"}', false)$$)
from unnest(array['first', 'second']) name;
create temp table second_pid as select pid from dblink('second', 'select pg_backend_pid()') as t(pid int);

-- Starts `query` on the second connection while the first holds its transaction open, waits until the second
-- is blocked or done, commits the first and returns what the second got.
create function pg_temp.race(held text, query text) returns text language plpgsql as $$
declare
  answer text;
begin
  perform dblink_exec('first', 'begin');
  perform * from dblink('first', held) as t(x text);
  perform dblink_send_query('second', query);
  for i in 1..500 loop
    exit when dblink_is_busy('second') = 0
      or exists (select 1 from pg_stat_activity a join second_pid s using (pid) where a.wait_event_type = 'Lock');
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('first', 'commit');
  select t.x into answer from dblink_get_result('second', false) as t(x text);
  answer := coalesce(answer, dblink_error_message('second'));
  perform * from dblink_get_result('second', false) as t(x text);
  return answer;
end $$;

create function pg_temp.import(records text, notes text) returns text language sql as $$
  select format($q$select public.import_records('codex', %L, %L)::text$q$, records, notes)
$$;

-- The source exists already; otherwise adding it would make the second import wait whatever the lock does.
select pg_temp.run('first', pg_temp.import('[]', '[]'));
select is(pg_temp.race(pg_temp.import(r, '[]'), pg_temp.import(r, '[]'))::jsonb #>> '{records,0,result}',
  'unchanged', 'two imports of a new record at once add it once')
from (select '[{"externalId":"x","kind":"conversation","title":"T","startedAt":"2026-01-01T00:00:00Z","parts":[]}]' r) x;

select pg_temp.run('first', pg_temp.import('[]',
  '[{"externalId":"n","kind":"note","title":"T","body":"theirs","writtenAt":"2026-01-01T00:00:00Z"}]'));
select is(pg_temp.race(
    $$update public.notes set body = 'mine', written_by = 'owner', version = 2
      where owner_id = 'cccccccc-0000-0000-0000-00000000000c' returning id$$,
    pg_temp.import('[]',
      '[{"externalId":"n","kind":"note","title":"T","body":"newer","writtenAt":"2026-01-01T00:00:00Z"}]'))::jsonb
  #>> '{notes,0,result}', 'kept', 'an edit committing during an import is kept');
select is((select body from dblink('first', $$select body from public.notes
  where owner_id = 'cccccccc-0000-0000-0000-00000000000c'$$) as t(body text)), 'mine', 'and not overwritten');

create temp table memory as select id from dblink('first',
  $$select public.remember('{"statement":"Tea","kind":"fact","basis":"stated"}') ->> 'id'$$) as t(id text);
create function pg_temp.revise(statement text) returns text language sql as $$
  select format('select public.revise_memory(%L)::text', jsonb_build_object('id', id, 'version', 1,
    'action', 'replace', 'basis', 'stated', 'statement', statement)) from memory
$$;
select is(pg_temp.race(pg_temp.revise('Coffee'), pg_temp.revise('Water'))::jsonb ->> 'result', 'conflict',
  'of two edits at once, the second is told');
select is((select s from dblink('first', $$select statement from public.memories
  where owner_id = 'cccccccc-0000-0000-0000-00000000000c'$$) as t(s text)), 'Coffee', 'and the first is not lost');

select pg_temp.race($$select public.remember('{"statement":"Milk","kind":"fact","basis":"stated"}')::text$$,
  $$select public.remember('{"statement":"Milk","kind":"fact","basis":"stated"}')::text$$);
select is((select n from dblink('first', $$select count(*) from public.memories
  where owner_id = 'cccccccc-0000-0000-0000-00000000000c' and statement = 'Milk'$$) as t(n int)), 1,
  'the same memory saved twice at once is saved once');

select dblink_exec('first', $$delete from auth.users where id = 'cccccccc-0000-0000-0000-00000000000c'$$);
select dblink_disconnect(name) from unnest(array['first', 'second']) name;
select * from finish();
rollback;
