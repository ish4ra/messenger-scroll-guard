# Messenger Scroll Guard

**Stop Facebook Messenger from yanking you back to the latest message while you read and reply to older ones.**

A small userscript for Violentmonkey and Tampermonkey that keeps Messenger's conversation view
where *you* put it. Your own scrolling is never touched.

<p align="center">
  <a href="https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js"><img src="docs/assets/install-violentmonkey.svg" alt="Install with Violentmonkey" height="52"></a>
  &nbsp;
  <a href="https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js"><img src="docs/assets/install-tampermonkey.svg" alt="Install with Tampermonkey" height="52"></a>
</p>

<p align="center"><sub>One click: your userscript manager opens its install page. No manager yet? Get <a href="https://violentmonkey.github.io/">Violentmonkey</a> or <a href="https://www.tampermonkey.net/">Tampermonkey</a> first.</sub></p>

[![CI](https://github.com/ish4ra/messenger-scroll-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/ish4ra/messenger-scroll-guard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

---

## The problem

You open a chat with a pile of unread messages, scroll up to the first one, and start replying
one by one. Every time you hit **Enter**, Messenger throws you back to the bottom of the
conversation, or re-renders the list and resets your position. Then you scroll up again,
looking for where you were. Again and again.

## What this script does

Once you scroll up away from the latest messages, **the conversation stays exactly where it is
until you move it yourself.**

| | |
|---|---|
| 📌 **Holds your place** | Sending replies, incoming messages, "stick to bottom" behaviour and re-renders no longer move the view. |
| 🖱️ **Never fights you** | Mouse wheel, trackpad (with momentum), touch, scrollbar dragging, keyboard (PageUp/PageDown/Home/End/arrows/Space) and middle-click autoscroll are untouched. |
| 🔗 **Messenger still works** | Clicking a quoted reply, the "jump to latest" arrow or a search result still moves the chat, because you asked for it. |
| 🔁 **Survives refreshes** | If Messenger rebuilds the chat, the script finds your message again. If the history you were reading was unloaded, **Find my place** loads it back and scrolls to it. |
| 💬 **Chat switching** | Each chat opens normally (at the latest message or first unread). Protection starts from where Messenger puts you, or as soon as you scroll. |
| 🎚️ **Easy on/off** | A small shield button and a keyboard shortcut. Your choice is remembered. |
| 🪶 **Lightweight & private** | One self-contained file, no dependencies, no network requests, no data collection. |

At the bottom of a chat nothing changes: new messages keep scrolling into view as usual.
The guard only holds once you have scrolled up.

## Installation

### 1. Install a userscript manager

| Browser | Recommended |
|---|---|
| Chrome, Edge, Brave, Opera, Vivaldi | [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) |
| Firefox | [Violentmonkey](https://addons.mozilla.org/firefox/addon/violentmonkey/) or [Tampermonkey](https://addons.mozilla.org/firefox/addon/tampermonkey/) |
| Safari | [Tampermonkey](https://www.tampermonkey.net/?browser=safari) (not regularly tested) |

> **Chrome / Edge with Tampermonkey:** recent Chrome versions require you to allow user scripts.
> Open `chrome://extensions`, click **Details** on Tampermonkey, and turn on **Allow User Scripts**
> (on older versions: turn on **Developer mode** at the top right). Violentmonkey doesn't need this.

### 2. Install the script

<p align="center">
  <a href="https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js"><img src="docs/assets/install-violentmonkey.svg" alt="Install with Violentmonkey" height="52"></a>
  &nbsp;
  <a href="https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js"><img src="docs/assets/install-tampermonkey.svg" alt="Install with Tampermonkey" height="52"></a>
</p>

Click the button for your manager. It opens the script's install page; click **Install** /
**Confirm installation**. Both buttons install the same script, so either one works with
whichever manager you have.

Alternatively: _Greasy Fork listing coming soon._

### 3. Reload Facebook

Open [facebook.com/messages](https://www.facebook.com/messages) (or reload it). A small shield
button appears in the bottom-left corner.

### Updates

The script updates itself through your manager. A GitHub install updates from GitHub. A
Greasy Fork install updates from Greasy Fork.

## Using it

Just use Messenger. Scroll up to the messages you want to answer and reply as usual. The
chat stays where you are.

### The shield button

| Look | Meaning |
|---|---|
| 🔵 outline shield | **On.** It will hold your place as soon as you scroll up. |
| 🔵 filled shield | **Holding your place** right now. |
| ⚪ grey shield with a slash | **Off.** Messenger's default behaviour. |

The button pulses briefly each time it stops a jump.

- **Click:** turn protection on or off.
- **Right-click** (long-press on touch, or Shift+click): open the menu.
- **Drag:** move the button anywhere. Its position is remembered.

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> | Turn protection on or off |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> | Show or hide the shield button |

On macOS, <kbd>Alt</kbd> is <kbd>⌥ Option</kbd>.

### Menu options

| Option | What it does |
|---|---|
| Protect my scroll position | The main switch (same as clicking the button). |
| Also protect the chat list | Keeps the left-hand chat list where you scrolled it, too. |
| Show notices | Small messages like "Kept your place". Each has a **Go to latest** button. |
| Find my place | Shown when Messenger reloaded a chat and your message is no longer loaded. Loads older history until it finds it. |
| Reset button position | Moves the button back to the corner. |
| Hide this button | Hides the button. <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> brings it back. |
| Debug logging | Writes what the guard does to the browser console (for bug reports). |

The menu footer shows the version and the protection mode (see [Troubleshooting](#troubleshooting)).

### Going back to the latest message

Scroll down yourself, click Messenger's ↓ "latest" arrow, or press **Go to latest** in the
notice. Once you are back at the bottom, Messenger follows new messages normally again.

## Where it works

- **facebook.com/messages:** the full Messenger web app. Since April 2026 `messenger.com`
  redirects here.
- **Chat pop-ups** on any facebook.com page. Each pop-up is protected separately.
- **messenger.com:** still matched, in case it is available in your region.
- `web.facebook.com` is supported too. `m.facebook.com` and the Messenger desktop and mobile
  apps are not (userscripts can't run there).

## Troubleshooting

**The button doesn't appear.**
It only shows on Messenger pages and when a chat pop-up is open. Check that the script is
enabled in your manager and reload the page. If you hid it, press
<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd>.

**The menu says "fallback mode (correction only)".**
Your manager runs the script in an isolated sandbox instead of the page, so it can't stop
Messenger's scroll calls directly. It still corrects them, and you may see a brief flicker.
Update your manager to its latest version. If you changed its default injection mode to
"content", set it back to "auto" or "page", then reload.

**It held my place when I wanted to go to the latest message.**
Scroll down yourself, click the ↓ arrow, or use **Go to latest** in the notice. If something
else in Messenger stopped working, please [report it](#reporting-a-problem).

**Settings differ between facebook.com and messenger.com.**
Settings are stored per site by the browser, so each site keeps its own.

**I want to turn it off for a moment.**
Click the button or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>. Press it again to turn it back on.

### Reporting a problem

Facebook changes its web app often. If something breaks, please
[open an issue](https://github.com/ish4ra/messenger-scroll-guard/issues/new/choose) and include:

1. Browser, userscript manager, and the mode shown in the menu footer.
2. What you did and what happened. Is it in a full chat or a pop-up?
3. Ideally, turn on **Debug logging** in the menu, reproduce the problem, and paste the
   `[ScrollGuard]` lines from the browser console (F12 → Console). You can also paste the output of
   `__messengerScrollGuard.status()`. Please remove any message text you don't want to share.

## How it works (short version)

Messenger moves the chat from code: `scrollTop`, `scrollTo`, `scrollIntoView`, `focus()`, or by
rebuilding the message list. Your scrolling comes from real input events. The guard watches
your input, and while you are reading older messages:

1. **Prevents:** it drops Messenger's scroll calls that would move the message you are looking at.
2. **Corrects:** it remembers that message and its exact position on screen, and puts it back
   (before the next frame is drawn) if anything else moves it.
3. **Recovers:** if the list is rebuilt, it finds your message again by its text.

It does not depend on Facebook's CSS class names, which change all the time. Chats are
recognised by structure: a scrollable area with a message box below it. The full design is
in [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## Privacy

The script makes **no network requests** and collects nothing. It reads the page only to find
the chat and to recognise the message you were reading again. Its settings are stored in your
browser's `localStorage` for facebook.com. The code is a single readable file. Feel free to
audit it.

## Development

```bash
npm install
npx playwright install chromium
```

```bash
npm run verify
```

`npm run verify` runs lint, the metadata checks and the end-to-end tests.

```bash
npm run serve
```

`npm run serve` serves a simulated Messenger page for manual testing.

The tests run the script in Chromium against [`test/harness.html`](test/harness.html), a
stand-in for Messenger that reproduces every known way the view gets hijacked. See
[CONTRIBUTING.md](CONTRIBUTING.md) and [docs/PUBLISHING.md](docs/PUBLISHING.md).

## License

[MIT](LICENSE) © Ishara Lakshan

_Not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc. "Facebook" and
"Messenger" are trademarks of Meta Platforms, Inc._

_The install buttons use the [Violentmonkey](https://github.com/violentmonkey/violentmonkey) logo
(MIT License) and the Tampermonkey logo from [Simple Icons](https://simpleicons.org/) (CC0). Both
names and logos belong to their respective owners and are used only to identify the
compatible managers._
