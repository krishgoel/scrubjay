-- Forgetting a memory also forgets what it replaced, which is its history. Nothing else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-00000000000a', 'a@example.com');

create function pg_temp.as_user(client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object(
    'sub', 'aaaaaaaa-0000-0000-0000-00000000000a', 'role', 'authenticated', 'client_id', client))::text, true)
$$;
create temp table m (name text primary key, id text);
grant all on m to authenticated;
create function pg_temp.id(memory text) returns text language sql as $$ select id from m where name = memory $$;
create function pg_temp.version(memory text) returns int language sql security definer as $$
  select version from public.memories where id = (select id from m where name = memory)
$$;
-- Which of these memories are still there.
create function pg_temp.left_of(variadic names text[]) returns text language sql security definer as $$
  select coalesce(string_agg(m.name || ' ' || x.status, ', ' order by m.name), '')
  from m join public.memories x on x.id = m.id where m.name = any (names)
$$;
create function pg_temp.save(name text, statement text) returns void language sql as $$
  insert into m select name, public.save_memory(jsonb_build_object('request_id', gen_random_uuid(), 'kind', 'fact',
    'statement', statement)) ->> 'id'
$$;
-- An AI's change to the owner's memory, which waits.
create function pg_temp.propose(name text, memory text, action text, statement text default null) returns void
language plpgsql as $$
begin
  perform pg_temp.as_user('client-1');
  insert into m select name, public.revise_memory(jsonb_strip_nulls(jsonb_build_object('id', pg_temp.id(memory),
    'version', pg_temp.version(memory), 'action', action, 'statement', statement,
    'basis', case when statement is not null then 'stated' end))) ->> 'id';
  perform pg_temp.as_user();
end;
$$;
create function pg_temp.approve(memory text) returns jsonb language sql as $$
  select public.approve_memory(pg_temp.id(memory), pg_temp.version(memory))
$$;
create function pg_temp.forget(memory text) returns jsonb language sql as $$
  select public.forget_memory(pg_temp.id(memory), pg_temp.version(memory))
$$;
-- Every table in public and private that holds the word anywhere in a row.
create function pg_temp.holding(word text) returns text language plpgsql as $$
declare
  t record;
  hit boolean;
  held text[] := '{}';
begin
  for t in select schemaname, tablename from pg_tables where schemaname in ('public', 'private') order by 1, 2 loop
    execute format('select exists (select 1 from %I.%I x where to_jsonb(x)::text ilike %L)', t.schemaname,
      t.tablename, '%' || word || '%') into hit;
    if hit then held := held || t.tablename::text; end if;
  end loop;
  return array_to_string(held, ' ');
end;
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;
select pg_temp.as_user();

-- Proposals that were never approved: forgetting one leaves what it wanted to change.
select pg_temp.save('door', 'The door is teak');
select pg_temp.propose('rejected', 'door', 'replace', 'The door is elm');
select public.revise_memory(jsonb_build_object('id', pg_temp.id('rejected'), 'version', 1, 'action', 'withdraw'));
select pg_temp.forget('rejected');
select is(pg_temp.left_of('door', 'rejected'), 'door active', 'a rejected proposal forgotten leaves its original');
select pg_temp.propose('waiting', 'door', 'replace', 'The door is ash');
select pg_temp.forget('waiting');
select is(pg_temp.left_of('door', 'waiting'), 'door active', 'so does a waiting one');

-- Even were the original out of force with nothing approved in its place.
select pg_temp.save('wall', 'The wall is brick');
select pg_temp.propose('never', 'wall', 'replace', 'The wall is stone');
reset role;
update public.memories set status = 'replaced' where id = pg_temp.id('wall');
set local role authenticated;
select pg_temp.forget('never');
select is(pg_temp.left_of('wall', 'never'), 'wall replaced', 'only an approved link is followed');

-- An approved withdrawal replaced no words.
select pg_temp.save('shed', 'The shed is zqdelta');
select pg_temp.propose('closing', 'shed', 'withdraw');
select pg_temp.approve('closing');
select pg_temp.forget('closing');
select is(pg_temp.left_of('shed', 'closing'), 'shed withdrawn', 'forgetting it leaves the memory it withdrew');
select pg_temp.propose('unused', 'door', 'withdraw');
select pg_temp.approve('unused');
select pg_temp.forget('door');
select is(pg_temp.left_of('door', 'unused'), '', 'forgetting a withdrawn memory takes the withdrawal''s copy too');

-- Forgetting an older one keeps the newer.
select pg_temp.save('old', 'The gate is oak');
select pg_temp.propose('new', 'old', 'replace', 'The gate is iron');
select pg_temp.approve('new');
select pg_temp.forget('old');
select is(pg_temp.left_of('old', 'new'), 'new active', 'the newer one stays');

-- An original that another approved memory also replaces stays.
select pg_temp.save('root', 'The path is clay');
select pg_temp.propose('first', 'root', 'replace', 'The path is sand');
select pg_temp.approve('first');
select public.revise_memory(jsonb_build_object('id', pg_temp.id('root'), 'version', pg_temp.version('root'),
  'action', 'restore', 'to_version', 1));
select pg_temp.propose('other', 'root', 'replace', 'The path is stone');
select pg_temp.approve('other');
select pg_temp.forget('first');
select is(pg_temp.left_of('root', 'first', 'other'), 'other active, root replaced', 'shared history stays');
select pg_temp.forget('other');
select is(pg_temp.left_of('root', 'other'), '', 'until the last that replaced it is forgotten');

-- a, then b in its place, then c in b's: forgetting c leaves no word of any.
select pg_temp.save('a', 'The code is zqalpha');
select pg_temp.propose('b', 'a', 'replace', 'The code is zqbravo');
select pg_temp.approve('b');
select pg_temp.propose('c', 'b', 'replace', 'The code is zqcharlie');
select pg_temp.approve('c');
select pg_temp.propose('stale', 'c', 'replace', 'The code is zqecho');
reset role;
select ok(pg_temp.holding('zqalpha') <> '' and pg_temp.holding('zqbravo') <> '', 'the search does find words');
set local role authenticated;
select pg_temp.forget('c');
select is(pg_temp.left_of('a', 'b', 'c', 'stale'), '', 'the whole chain goes, with the change waiting on it');
reset role;
select is(concat(pg_temp.holding('zqalpha'), pg_temp.holding('zqbravo'), pg_temp.holding('zqcharlie'),
  pg_temp.holding('zqecho')), '', 'no table in public or private holds any of the words');
select isnt(pg_temp.holding('zqdelta'), '', 'and other memories keep theirs');

select * from finish();
rollback;
