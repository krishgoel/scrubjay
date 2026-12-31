# Self-host Scrubjay

This guide configures a Supabase project you operate. For installing the Mac app and importing your first source, see [Get started](../docs/getting-started.md).

## Configure the project

Do this in order. The guards go on first, because until they exist anyone could sign up and later be joined to the owner's account by email.

1. Preview, then push the migration. Without `--remote` this changes the local database instead.
   ```sh
   bunx supabase db push --remote=<ref> --dry-run
   bunx supabase db push --remote=<ref>
   ```
2. Preview, then push `config.toml`. This turns on the sign-up hook, turns email sign-in off and exposes only the `public` schema. Settings the file doesn't name stay as they are.
   ```sh
   bunx supabase config diff --remote=<ref>
   bunx supabase config push --remote=<ref>
   ```
3. Check the settings:

| Must be on | Must be off |
| --- | --- |
| the hook above | manual linking |
| Confirm email | email provider |
| new sign-ups | phone provider |
| | anonymous sign-ins |
| | SAML |
| | Web3 wallets |
| | every other provider |

4. Check that nobody signed up early: `select count(*) from auth.users;` must be 0.
5. Sign in from the app. This first try is meant to fail: "Your server doesn't know this app yet", with a client id and a subject to copy.
6. Register both values from that message:
   - Allow the subject: `insert into private.allowed_subjects (subject) values ('<subject>');`.
   - Add a custom OIDC provider `custom:openai`: issuer `https://auth.openai.com`, that client id, and any placeholder as the secret.

   OpenAI gives a different subject for each client id. So if the app registers again, update both values, not only the client id.
7. Sign in again.

The app takes the project's address and publishable key: in Supabase, Project Settings, API. A build with none asks for them before signing in.

## Connecting an AI: the OAuth server

Do this in the dashboard after the steps above. Turn dynamic registration on last, after "Before connecting an AI": it lets anyone on the internet register an app.

1. Project Settings > JWT signing keys: the current key is ES256 or RS256.
2. Access token (JWT) expiry: `600` seconds.
3. Authentication > URL Configuration: Site URL `https://krishgoel.github.io`.
4. Authentication > OAuth Server: enable it, with authorization path `/scrubjay/`.
5. MFA stays off.
6. The Auth version is 2.198.0 or newer.
7. Authentication > OAuth Server: allow dynamic client registration.

## Before connecting an AI

An AI you approve holds a token for your account, so check all of these first:

- `bunx supabase migration list --remote=<ref>` shows every migration applied. They hold an AI's token to the eight tools and refuse it once you disconnect it.
- The two settings below answer `true`: the check on an AI's requests is in force, and only `public` is exposed.
- The Auth version is at least 2.198.0 (`GET /auth/v1/health`, with the publishable key as `apikey`). Older ones let that token change your account and approve other apps. The app won't approve without it.
- `select * from pg_publication_tables where pubname = 'supabase_realtime';` returns nothing.
- `select * from pg_policies where schemaname in ('storage', 'realtime');` returns nothing.
- MFA factors, manual linking and every other sign-in provider are off.

## Remove someone's access

Taking a subject off the list only stops new accounts. Also delete their sign-in and sessions:

```sql
delete from private.allowed_subjects where subject = '<sub>';
delete from auth.sessions where user_id = (select user_id from auth.identities where provider_id = '<sub>');
delete from auth.identities where provider_id = '<sub>';
```

Access tokens already issued work until they expire, up to 10 minutes with the setting above. Don't delete the user: that erases their whole library.

## Imports

Titles: between imports holding the same messages, the last one wins. A partial export does not rename a fuller record, and a note you or an AI edited keeps its title.

A title or project you set on a record stays through every import, and clearing it brings the source's back. Two cases catch up on the record's next import rather than at once: a project the source would give a record you had placed yourself, and a new source title that was the same as yours.

A call that lists one record twice is refused, so send each listing in its own call. A meeting line whose words change is hidden, not overwritten, and the new words get their own part.

## What an AI client may call

A token with a `client_id` may only `POST` to the functions behind the MCP tools: no table, no other function, no GraphQL. `public.check_request` holds the one list, and PostgREST runs it before every request because the migration sets `pgrst.db_pre_request` on the `authenticator` role. A new tool needs adding to that list. The token also works only while the owner's consent for that client stands (`auth.oauth_consents`, read by `public.is_connected`), so Disconnect takes effect on the next request. It covers the Data API only, not Auth or Realtime.

SQL cannot see a schema list set in the dashboard, so set it on the role too, once, in the SQL editor. The role's setting wins over the dashboard:

```sql
alter role authenticator set pgrst.db_schemas = 'public';
notify pgrst, 'reload config';
```

Then, after every `db push`, this must answer `true`. The migrations set the first of the two:

```sql
select count(*) filter (where setting = 'pgrst.db_pre_request=public.check_request') = 1
  and count(*) filter (where setting = 'pgrst.db_schemas=public') = 1
  and count(*) filter (where setting ~ '^pgrst\.db_(pre_request|schemas)=') = 2 as ready
from pg_db_role_setting s, unnest(s.setconfig) as setting
where s.setrole = 'authenticator'::regrole;
```

Then, with an AI client's token, `GET /rest/v1/memories` must answer 403 "An AI client can only use Scrubjay's tools." If it answers with rows or an empty list, the setting is not live: run `notify pgrst, 'reload config';` and try again.

## Hosted Google sign-in

Keep these changes on a staging project until a new Google account and a legacy owner have both signed in successfully.

1. Apply the migrations, then [configure Google in Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google). Keep the Google client secret in Supabase Auth. Allow the Mac callback `http://127.0.0.1:*/auth/callback?state=*` and retain the existing MCP consent settings.
2. To opt into verified Google signup, run `insert into private.hosted_google_signup default values` as the project administrator. Other sign-in providers still follow their existing rules.
3. Build the hosted Mac app with the project's URL and publishable key and `MAIN_VITE_GOOGLE_SIGN_IN=true`. The sign-in screen offers Google first and keeps the existing ChatGPT option.
4. For an existing owner, verify control of both identities before adding their existing Supabase user ID and exact Google subject to `private.approved_google_links`. The two sessions must have the same verified email for Supabase’s automatic linking, and the explicit approval restricts the link to that confirmed subject and owner. Verify the next Google sign-in returns the same user ID and the library is still visible. If Supabase has already created a different account for that Google identity, keep using the existing ChatGPT sign-in until that account is reconciled.

Disabling Google in the hosted project's Auth settings and removing the enrollment row stops new Google sign-ins. Existing sessions follow the project's session controls. The Mac starts Google-connected sources paused until the owner enables them, using the stable Supabase account ID for local sync preferences.
