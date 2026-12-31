# Landing page

The marketing site is separate from the OAuth approval page in `site/public`.

From the repository root, run `bun install --frozen-lockfile` and `sh site/build-landing.sh`. Serve `site/dist` with a static HTTPS host.

The demo runs the real UI with invented records. Replace the pinned download URL with the hosted release artifact when that release has passed a clean Mac install.
