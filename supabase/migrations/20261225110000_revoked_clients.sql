-- Disconnecting an AI client revokes the owner's consent, but Auth leaves an authorization code it already
-- issued usable for minutes, and the tokens it buys last for good. So a token with a client_id is refused
-- unless that consent stands, which also makes Disconnect immediate.

-- Auth owns the table and grants it to the role that runs migrations. Without that every AI client would be
-- refused, so stop here instead.
do $$
begin
  if not has_table_privilege('auth.oauth_consents', 'select') then
    raise exception 'The migration role cannot read auth.oauth_consents.';
  end if;
end;
$$;

-- Yes or no, about the caller's own token only. Anything that goes wrong is no. It is in public because sessions
-- cannot reach into private by name; an AI's token cannot call it, as it is not one of the tools.
create function public.is_connected() returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  return exists (select 1 from auth.oauth_consents c
    where c.user_id = auth.uid() and c.client_id = (auth.jwt() ->> 'client_id')::uuid and c.revoked_at is null);
exception when others then
  return false;
end;
$$;
revoke execute on function public.is_connected() from public, anon;
grant execute on function public.is_connected() to authenticated;

create or replace function public.check_request() returns void
language plpgsql set search_path = ''
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ? 'client_id', false) then
    if not (
      coalesce(current_setting('request.method', true), '') = 'POST'
      and coalesce(current_setting('request.path', true), '') = any (array[
        '/rpc/get_context', '/rpc/search', '/rpc/fetch', '/rpc/remember', '/rpc/revise_memory',
        '/rpc/write_note', '/rpc/get_pending', '/rpc/submit_run'])
    ) then
      raise sqlstate 'PT403' using message = 'An AI client can only use Scrubjay''s tools.';
    end if;
    if not public.is_connected() then
      raise sqlstate 'PT403' using message = 'This app is not connected. Connect it again from Scrubjay.';
    end if;
  end if;
end;
$$;
