# Hosted setup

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
