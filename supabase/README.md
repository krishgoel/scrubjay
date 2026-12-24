# Hosted setup

Do this in order. The login provider comes last, because until the guards exist anyone could sign up first and later be joined to the owner's account by email.

1. Preview, then push the migration. Without `--remote` this changes the local database instead.
   ```sh
   bunx supabase db push --remote=<ref> --dry-run
   bunx supabase db push --remote=<ref>
   ```
2. Allow the owner: `insert into private.allowed_subjects (subject) values ('<sub>');`. It is the `sub` claim of the ID token OpenAI issues to them.
3. Preview, then push `config.toml`. This turns on the sign-up hook, turns email sign-in off and exposes only the `public` schema. Settings the file doesn't name stay as they are.
   ```sh
   bunx supabase config diff --remote=<ref>
   bunx supabase config push --remote=<ref>
   ```
4. Check the settings:

| Must be on | Must be off |
| --- | --- |
| the hook above | manual linking |
| Confirm email | email provider |
| new sign-ups | phone provider |
| | anonymous sign-ins |
| | SAML |
| | Web3 wallets |
| | every other provider |

5. Check that nobody signed up early: `select count(*) from auth.users;` must be 0.
6. Register a custom OIDC provider `custom:openai`: issuer `https://auth.openai.com`, the client id OpenAI issues on the first sign-in, and any placeholder as the secret.

## Remove someone's access

Taking a subject off the list only stops new accounts. Also delete their sign-in and sessions:

```sql
delete from private.allowed_subjects where subject = '<sub>';
delete from auth.sessions where user_id = (select user_id from auth.identities where provider_id = '<sub>');
delete from auth.identities where provider_id = '<sub>';
```

Access tokens already issued work until they expire, one hour by default. Don't delete the user: that erases their whole library.

## Imports

Titles: between imports holding the same messages, the last one wins. A partial export does not rename a fuller record, and a note you or an AI edited keeps its title.

A call that lists one record twice is refused, so send each listing in its own call. A meeting line whose words change is hidden, not overwritten, and the new words get their own part.

## What an AI client may call

A token with a `client_id` may only `POST` to the functions behind the MCP tools: no table, no other function, no GraphQL. `public.check_request` holds the one list, and PostgREST runs it before every request because the migration sets `pgrst.db_pre_request` on the `authenticator` role. A new tool needs adding to that list. It covers the Data API only, not Auth or Realtime.

After `db push` on the hosted project, check both halves in the SQL editor:

```sql
select rolconfig from pg_roles where rolname = 'authenticator';
```

The answer must include `pgrst.db_pre_request=public.check_request`. Then, with an AI client's token, `GET /rest/v1/memories` must answer 403 "An AI client can only use Scrubjay's tools." If it answers with rows or an empty list, the setting is not live: run `notify pgrst, 'reload config';` and try again.
