# Hosted setup

In this order.

1. Register a custom OIDC provider `custom:openai`: issuer `https://auth.openai.com`, the client id OpenAI issues on the first sign-in, and any placeholder as the secret.
2. Push the migration: `bunx supabase link`, then `bunx supabase db push`.
3. Allow the owner, by the `sub` claim of their OpenAI account: `insert into private.allowed_subjects (subject) values ('<sub>');`
4. Enable the Before User Created hook with the Postgres function `private.reject_uninvited_signup`.
5. Check the settings:

| Must be on | Must be off |
| --- | --- |
| the hook above | manual linking |
| Confirm email | email provider |
| new sign-ups | phone provider |
| `custom:openai` | anonymous sign-ins |
| | SAML |
| | Web3 wallets |
| | every other provider |

The API exposes only the `public` schema.
