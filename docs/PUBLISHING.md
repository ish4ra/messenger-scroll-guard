# Releasing & publishing

## Versioning

Semantic versioning, in **four places that must agree** (`npm run check:meta` enforces it):

1. `// @version` in `messenger-scroll-guard.user.js`
2. `const VERSION` in the same file
3. `"version"` in `package.json`
4. A `## [x.y.z] - YYYY-MM-DD` section in `CHANGELOG.md`, with links at the bottom

- **Patch:** fixes and heuristic tweaks.
- **Minor:** new options or new surfaces.
- **Major:** behaviour changes users would notice.

Userscript managers only update when `@version` increases.

## Release checklist

1. Move the `[Unreleased]` changelog entries under a new version heading.
2. Bump the version in the four places above.
3. Run `npm run verify` (lint, metadata, end-to-end tests).
4. Smoke-test on the real site with your manager:
   - `facebook.com/messages`: scroll up in a long chat, reply twice, and confirm the view
     holds. Click a quoted reply and the ↓ arrow and confirm both work. Switch chats.
   - A chat pop-up on the facebook.com home page: same check.
   - Toggle with the badge and with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>.
5. Merge to `main`. Everyone who installed from the raw GitHub URL is updated by their
   manager on its next update check.
6. Tag and create a GitHub release:

   ```bash
   git tag v1.0.1
   ```

   ```bash
   git push origin v1.0.1
   ```

   Paste the changelog section as the release notes.

## Greasy Fork

### First publication

1. Sign in at [greasyfork.org](https://greasyfork.org) and choose **Post a script**.
2. Choose **Import from URL** (or paste the code). Use the raw URL:
   `https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js`
3. Additional info: paste the README's "The problem", "What this script does" and "Using it"
   sections. Greasy Fork supports Markdown.
4. Once published, replace "_Greasy Fork listing coming soon._" in the README with the
   listing link.

### Keeping it in sync

On the script's Greasy Fork admin page, set up **sync from URL** with the raw GitHub URL
above. Greasy Fork can poll it, or you can add the GitHub webhook it offers so every push
to `main` syncs immediately. Only commits that bump `@version` produce a new Greasy Fork
version.

### Notes on Greasy Fork's rules

- Greasy Fork rewrites `@updateURL`/`@downloadURL` in the code it serves, so its users
  update from Greasy Fork while GitHub users update from GitHub. Keep the GitHub URLs in the
  source.
- The script must stay unminified and self-contained (no `@require` of remote code, no
  `eval`). `check:meta` guards against both.
- `@license MIT` must stay in the header.
