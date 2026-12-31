# Security

Report security issues privately through [GitHub’s vulnerability reporting page](https://github.com/krishgoel/scrubjay/security/advisories/new). Include the Scrubjay version, the affected feature, and what you observed. Use invented records and remove credentials and transcript content.

The app stores its sign-in session on the Mac with Keychain-backed encryption. The configured Supabase project holds the library and applies per-owner access rules. Connected AI clients receive their own grants, which you can revoke in Settings. For self-hosted instances, follow the [server setup and access checks](supabase/README.md) before connecting an AI.
