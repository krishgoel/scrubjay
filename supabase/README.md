# Hosted setup

Do this in order. The login provider comes last, because until the guards exist anyone could sign up first and later be joined to the owner's account by email.

1. Push the migration: `bunx supabase link`, then `bunx supabase db push`.
2. Allow the owner: `insert into private.allowed_subjects (subject) values ('<sub>');`. It is the `sub` claim of the ID token OpenAI issues to them.
3. Enable the Before User Created hook with the Postgres function `private.reject_uninvited_signup`.
4. Expose only the `public` schema in the API settings. `graphql_public` is exposed by default, and `db push` does not change it.
5. Check the settings:

| Must be on | Must be off |
| --- | --- |
| the hook above | manual linking |
| Confirm email | email provider |
| new sign-ups | phone provider |
| | anonymous sign-ins |
| | SAML |
| | Web3 wallets |
| | every other provider |

6. Check that nobody signed up early: `select count(*) from auth.users;` must be 0.
7. Register a custom OIDC provider `custom:openai`: issuer `https://auth.openai.com`, the client id OpenAI issues on the first sign-in, and any placeholder as the secret.

## Remove someone's access

Taking a subject off the list only stops new accounts. Also delete their sign-in and sessions:

```sql
delete from private.allowed_subjects where subject = '<sub>';
delete from auth.sessions where user_id = (select user_id from auth.identities where provider_id = '<sub>');
delete from auth.identities where provider_id = '<sub>';
```

Access tokens already issued work until they expire, one hour by default. Don't delete the user: that erases their whole library.
