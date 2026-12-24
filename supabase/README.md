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

## Before connecting an AI

An AI you approve holds a token for your account, so check all of these first:

- The Auth version is at least 2.198.0 (`GET /auth/v1/health`, with the publishable key as `apikey`). Older ones let that token change your account and approve other apps. The app won't approve without it.
- `select * from pg_publication_tables where pubname = 'supabase_realtime';` returns nothing.
- `select * from pg_policies where schemaname in ('storage', 'realtime');` returns nothing.
- Only the `public` schema is exposed.
- MFA factors, manual linking and every other sign-in provider are off.

## Remove someone's access

Taking a subject off the list only stops new accounts. Also delete their sign-in and sessions:

```sql
delete from private.allowed_subjects where subject = '<sub>';
delete from auth.sessions where user_id = (select user_id from auth.identities where provider_id = '<sub>');
delete from auth.identities where provider_id = '<sub>';
```

Access tokens already issued work until they expire, one hour by default. Don't delete the user: that erases their whole library.
