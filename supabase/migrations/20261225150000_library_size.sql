-- The app shows how much of the hosted plan's room is used. The plan counts the whole database, which holds one
-- person's library, so that is what is measured. App only.
create function public.library_size() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform private.caller(true);
  return jsonb_build_object('bytes', pg_database_size(current_database()));
end;
$$;
revoke execute on function public.library_size() from public, anon;
grant execute on function public.library_size() to authenticated;
