# Contributing

Thanks for helping keep Messenger usable! Bug reports with a clear "what I did / what happened"
are as valuable as code.

## Setup

Requires Node.js 22+.

```bash
npm install
```

```bash
npx playwright install chromium
```

| Command | What it does |
|---|---|
| `npm run verify` | Lint, metadata checks and the end-to-end tests: run before every PR |
| `npm test` | End-to-end tests only (set `CHROMIUM_PATH` to reuse an existing Chromium) |
| `npm run serve` | Serves the Messenger stand-in at `http://localhost:8377` for manual testing |

To try your local copy on the real site, open your manager's dashboard, create a new script,
and paste the file, or use your manager's "track local file" feature if it has one.

## Project layout

```
messenger-scroll-guard.user.js   the userscript: the only file users install
docs/HOW-IT-WORKS.md             design, heuristics and tunables
docs/PUBLISHING.md               release + Greasy Fork process
test/harness.html                Messenger stand-in that reproduces each hijack style
test/guard.test.cjs              Playwright end-to-end tests
test/serve.cjs                   static server for the harness
scripts/check-meta.cjs           userscript header / version consistency checks
```

## Fixing a new way Facebook moves the view

1. Reproduce it in `test/harness.html` as a new `mode` (see the `hijack()` function).
2. Add the mode to the test matrix in `test/guard.test.cjs`. Make sure the test fails first.
3. Fix the guard, and keep the existing tests green.
4. If you changed a heuristic, update `docs/HOW-IT-WORKS.md`.

## Ground rules for the script

- **No Facebook class names.** They are generated and change constantly. Use structure,
  geometry, ARIA roles and behaviour.
- **Never block the user.** Anything driven by real input must pass through untouched.
- **Fail open.** Hooks are wrapped so that an exception falls back to the native behaviour.
- **No `innerHTML`.** Facebook enforces Trusted Types. Build DOM with `createElement` (ESLint
  enforces this).
- **No network requests, no dependencies, no build step.** One readable file, so Greasy Fork
  reviewers and users can audit it.
- Keep `@grant none` and `@run-at document-start` (see HOW-IT-WORKS §5).

## Pull requests

- Describe the Facebook behaviour you saw, and how the change handles it.
- Add a `CHANGELOG.md` entry under `[Unreleased]`.
- Don't bump the version in a PR. That happens at release time.
