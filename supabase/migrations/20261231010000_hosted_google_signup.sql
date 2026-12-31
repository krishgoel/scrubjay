-- Enrollment is off by default, including on self-hosted installs.
create table private.hosted_google_signup (
  enabled boolean primary key default true check (enabled)
);
create table private.approved_google_links (
  owner_id uuid primary key references auth.users on delete cascade,
  subject text not null unique check (length(subject) > 0)
);
create table private.new_google_owners (
  owner_id uuid primary key references auth.users on delete cascade
);
alter table private.new_google_owners enable row level security;
alter table private.new_google_owners force row level security;
revoke all on table private.new_google_owners from public, anon, authenticated, service_role;

-- Record the provider at account creation, before a later email match can link an identity.
create function private.remember_new_google_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.raw_app_meta_data ->> 'provider' = 'google'
    and exists (select 1 from private.hosted_google_signup) then
    insert into private.new_google_owners (owner_id) values (new.id);
  end if;
  return new;
end;
$$;
revoke all on function private.remember_new_google_owner() from public, anon, authenticated, service_role;
create trigger remember_new_google_owner after insert on auth.users
  for each row execute function private.remember_new_google_owner();

alter table private.hosted_google_signup enable row level security;
alter table private.hosted_google_signup force row level security;
alter table private.approved_google_links enable row level security;
alter table private.approved_google_links force row level security;
revoke all on table private.hosted_google_signup, private.approved_google_links from public, anon, authenticated, service_role;

create or replace function private.reject_uninvited_signup(event jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  provider text := event #>> '{user,app_metadata,provider}';
  metadata jsonb := event #> '{user,user_metadata}';
begin
  if (provider = 'custom:openai'
      and exists (select 1 from private.allowed_subjects where subject = metadata ->> 'sub'))
    or (provider = 'google' and metadata -> 'email_verified' = 'true'::jsonb
      and nullif(metadata ->> 'sub', '') is not null
      and exists (select 1 from private.hosted_google_signup)) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'This account is not allowed here.'));
end;
$$;

create or replace function private.reject_uninvited_identity() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (old.provider = 'google' or new.provider = 'google')
    and (old.user_id, old.provider, old.provider_id) is distinct from
        (new.user_id, new.provider, new.provider_id) then
    raise exception using errcode = '42501', message = 'This account is not allowed here.';
  end if;

  if new.provider = 'custom:openai'
    and exists (select 1 from private.allowed_subjects where subject = new.provider_id)
    and (
      not exists (select 1 from auth.identities where user_id = new.user_id and provider = 'google')
      or exists (select 1 from auth.identities where id = new.id and user_id = new.user_id
          and provider = new.provider and provider_id = new.provider_id)
    ) then
    return new;
  end if;

  if new.provider = 'google' and new.identity_data -> 'email_verified' = 'true'::jsonb
    and nullif(new.provider_id, '') is not null
    and exists (select 1 from private.hosted_google_signup)
    and (
      exists (select 1 from private.approved_google_links where owner_id = new.user_id and subject = new.provider_id)
      or (not exists (select 1 from private.approved_google_links where subject = new.provider_id)
        and exists (select 1 from private.new_google_owners where owner_id = new.user_id)
        and not exists (
          select 1 from auth.identities where user_id = new.user_id
            and (id, provider, provider_id) is distinct from (new.id, new.provider, new.provider_id)
        ))
    ) then
    return new;
  end if;
  raise exception using errcode = '42501', message = 'This account is not allowed here.';
end;
$$;
