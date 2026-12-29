-- The Settings and Activity screens: what each source holds, and Activity for one source.
-- App only. Per source with records, without the routine's own chats: when anything last arrived (a record added,
-- or its messages changed, by an import or a sync), the newest record's time, and how many were added since
-- `today`, the start of the caller's day.
create function public.sources_summary(input jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  today timestamptz;
  result jsonb;
begin
  -- Postgres would read words such as 'yesterday' as a time.
  if input ->> 'today' is null or input ->> 'today' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then
    raise sqlstate 'PT400' using message = 'That request wasn''t understood.';
  end if;
  today := (input ->> 'today')::timestamptz;
  select jsonb_build_object('sources', coalesce(jsonb_agg(jsonb_build_object('kind', s.kind,
      'last_arrived_at', t.arrived, 'newest_at', t.newest, 'new_today', t.added) order by s.kind), '[]'))
    into result
  from (
    select r.source_id, max(r.content_changed_at) as arrived, max(r.started_at) as newest,
      count(*) filter (where r.created_at >= today) as added
    from public.records r where r.owner_id = owner and r.origin <> 'routine' group by r.source_id
  ) t join public.sources s on s.id = t.source_id and s.owner_id = owner;
  return result;
exception when data_exception then
  raise sqlstate 'PT400' using message = 'That request wasn''t understood.';
end;
$$;
grant execute on function public.sources_summary(jsonb) to authenticated;

-- As before, with an optional `source`.
create or replace function public.activity(input jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  owner uuid := private.caller(true);
  project text;
  from_source text := input ->> 'source';
  wanted int;
  cursor_at timestamptz := 'infinity';
  cursor_key text := '';
  -- Support changes nothing the owner reads, and an undo is not listed.
  actions text[] := '{remember,replace,withdraw,restore,approve,write_note}';
  result jsonb;
begin
  project := private.project_id(owner, input ->> 'project');
  wanted := least(greatest(coalesce((input ->> 'limit')::int, 50), 1), 50);
  if input ->> 'cursor' is not null then
    -- Postgres would read words such as 'yesterday' as a time.
    if input ->> 'cursor' !~ '^(-?infinity|[0-9]{4,}-[0-9]{2}-[0-9]{2} [0-9:.+-]+( BC)?)\|(rec|op)_[0-9a-f]+$' then
      raise sqlstate 'PT400' using message = 'That request wasn''t understood.';
    end if;
    cursor_at := split_part(input ->> 'cursor', '|', 1)::timestamptz;
    cursor_key := split_part(input ->> 'cursor', '|', 2);
  end if;

  with record_entries as (
    select r.started_at as at, r.id collate "C" as key, jsonb_build_object('type', 'record', 'at', r.started_at,
      'id', r.id, 'kind', r.kind, 'title', r.title, 'source', s.kind, 'started_at', r.started_at,
      'ended_at', r.ended_at) as entry
    from public.records r join public.sources s on s.id = r.source_id
    where r.owner_id = owner and r.origin <> 'routine' and (project is null or r.project_id = project)
      and (from_source is null or s.kind = from_source)
      and r.started_at <= cursor_at and (r.started_at, r.id collate "C") < (cursor_at, cursor_key)
    order by r.started_at desc, r.id collate "C" desc limit wanted + 1
  ), changes as (
    select o.created_at as at, ('op_' || lpad(o.id::text, 19, '0')) collate "C" as key, o.id, o.target_type,
      o.target_id, o.run_id, case when o.run_id is null then o.actor else 'routine' end as writer, m.statement, n.title,
      n.record_id
    from public.operations o
    left join public.memories m on o.target_type = 'memory' and m.id = o.target_id and m.owner_id = owner
    left join public.notes n on o.target_type = 'note' and n.id = o.target_id and n.owner_id = owner
      and n.kind <> 'summary' and n.superseded_at is null
    left join public.records r on r.id = n.record_id
    where o.owner_id = owner and o.action = any (actions) and o.undone_at is null and (m.id is not null or n.id is not null)
      -- Memories and notes have no source.
      and from_source is null
      and (project is null or coalesce(m.project_id, n.project_id, r.project_id) = project)
      and o.created_at <= cursor_at
      and (o.created_at, ('op_' || lpad(o.id::text, 19, '0')) collate "C") < (cursor_at, cursor_key)
      -- Only the first of a group: nothing by this writer on this thing in the ten minutes before.
      and not exists (select 1 from public.operations p where p.target_id = o.target_id and p.owner_id = owner
        and p.action = any (actions) and p.undone_at is null and p.run_id is not distinct from o.run_id
        and p.created_at >= o.created_at - interval '10 minutes'
        and (p.created_at, p.id) < (o.created_at, o.id)
        and case when p.run_id is null then p.actor else 'routine' end
          = case when o.run_id is null then o.actor else 'routine' end)
    order by o.created_at desc, o.id desc limit wanted + 1
  ), change_entries as (
    select c.at, c.key, case c.target_type
      when 'memory' then jsonb_build_object('type', 'memory', 'at', c.at, 'id', c.target_id, 'statement', c.statement,
        'what', what.what, 'by', c.writer)
      else jsonb_build_object('type', 'note', 'at', c.at, 'id', c.target_id, 'title', c.title, 'what', what.what,
        'by', c.writer, 'record_id', c.record_id) end as entry
    from changes c
    cross join lateral (
      -- The last thing done in the group. Edits to what it had just added are still the adding.
      select case when x.done[1] = 'edited' and x.other[1] in ('added', 'suggested') then x.other[1]
        else x.done[1] end as what
      from (
        select array_agg(d.did order by d.created_at desc, d.id desc) as done,
          array_agg(d.did order by d.created_at desc, d.id desc) filter (where d.did <> 'edited') as other
        from (
          select g.created_at, g.id, case
              when g.action in ('remember', 'write_note') and g.from_version is null then
                case when v.status = 'proposed' then 'suggested' else 'added' end
              when g.action in ('replace', 'write_note') then 'edited'
              -- An approved withdrawal is a withdrawal.
              when g.action = 'withdraw' or (g.action = 'approve' and v.status = 'withdrawn') then 'withdrawn'
              when g.action = 'restore' then 'restored'
              when g.action = 'approve' then 'approved'
              else case when v.status = 'proposed' then 'suggested' else 'added' end end as did
          from (
            select o.*, sum(case when o.gap then 1 else 0 end) over (order by o.created_at, o.id) as grouped
            from (
              select p.*,
                p.created_at - lag(p.created_at) over (order by p.created_at, p.id) > interval '10 minutes' as gap
              from public.operations p
              where p.owner_id = owner and p.target_id = c.target_id and p.action = any (actions)
                and p.undone_at is null and p.run_id is not distinct from c.run_id
                and (p.created_at, p.id) >= (c.at, c.id)
                and case when p.run_id is null then p.actor else 'routine' end = c.writer
            ) o
          ) g
          left join public.memory_versions v on v.memory_id = g.target_id and v.version = g.to_version
          where g.grouped = 0
        ) d
      ) x
    ) what
  ), page as (
    select * from (select * from record_entries union all select * from change_entries) e
    order by at desc, key desc limit wanted + 1
  ), shown as (
    select * from page order by at desc, key desc limit wanted
  )
  select jsonb_build_object(
      'entries', coalesce(jsonb_agg(s.entry order by s.at desc, s.key desc), '[]'),
      'next_cursor', case when (select count(*) from page) > wanted then
        (select l.at::text || '|' || l.key from shown l order by l.at, l.key limit 1) end)
    into result from shown s;
  return result;
exception when data_exception or program_limit_exceeded then
  raise sqlstate 'PT400' using message = 'That request wasn''t understood.';
end;
$$;
