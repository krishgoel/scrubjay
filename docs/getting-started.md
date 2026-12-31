# Get started

1. Download the Apple silicon DMG from the [latest release](https://github.com/krishgoel/scrubjay/releases/latest) and drag Scrubjay into Applications.
2. Open Scrubjay from Applications. If macOS blocks the first launch because this release is unsigned, use the per-app **Open Anyway** action in Privacy & Security. [Apple’s install instructions](https://support.apple.com/en-us/102445)
3. Open Scrubjay from its menu bar icon. Enter the address and publishable key for your [Supabase project](../supabase/README.md), then sign in with ChatGPT.
4. Open **Settings**. Under **Syncs by itself**, choose **Sync now** on an active source to check immediately, **Resume** if it is paused, or **Try again** if the last sync failed. Under **Imported by you**, choose a ChatGPT, Claude, or Grok export. Once the items appear in Activity, open Search and look for a phrase you remember.

## Where your data goes

Scrubjay sends imported records and notes to the Supabase project configured in the app. The Mac keeps its sign-in session encrypted using a key in the macOS Keychain. A connected AI can access library data through the tools you approve. Data returned to that AI is handled under that provider’s terms.

To keep a copy of the entire library, back up the Supabase project. Keep your original provider exports as well. Disconnecting an AI stops future access through Scrubjay. To remove a self-hosted library, the project administrator can delete its owner account after backing up anything they want to keep. Project backups follow the project's retention settings.

See the [security policy](../SECURITY.md) for how to report a problem.
