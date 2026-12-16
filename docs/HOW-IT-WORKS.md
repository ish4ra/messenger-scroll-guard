# How Messenger Scroll Guard works

This document explains the design for maintainers. If Facebook changes something and the
guard stops working, start here.

## 1. What actually moves the view

Messenger is a React single-page app. The conversation is a scrollable element (the
*scroller*) above a message box (the *composer*). The view can move for these reasons:

| Source | Mechanism | Who |
|---|---|---|
| Wheel, trackpad, touch, scrollbar drag, keyboard, middle-click autoscroll | Native browser scrolling | **You** |
| "Scroll to latest" after sending, stick-to-bottom while content grows | `el.scrollTop = …`, `scrollTo`, `scrollBy` | Messenger |
| Bringing a message into view | `scrollIntoView`, `focus()` without `preventScroll` | Messenger |
| Re-keying or remounting the list ("refresh") | DOM nodes replaced; position clamps or resets | Messenger |
| Images and embeds loading, history inserted above, column-reverse quirks | Layout shifts | Browser / Messenger |

Your own input never goes through the JavaScript scroll APIs. The guard relies on that.

## 2. Intent model

The guard tracks trusted (`isTrusted`) input events in the capture phase:

| Signal | Meaning | Window |
|---|---|---|
| `wheel` on/inside a scroller | You are scrolling | 900 ms after the last event (covers trackpad momentum) |
| `touchstart` … `touchend` | You are scrolling | while touching + 1.8 s fling momentum |
| `pointerdown` on/inside a scroller | Scrollbar drag, text-selection autoscroll | while pressed + 250 ms |
| Middle-button `pointerdown` | Autoscroll mode | until the next input |
| Navigation keys outside text fields | Keyboard scrolling | 900 ms |
| `click` outside the composer strip, or Enter in a search field | **Grant:** Messenger may move the view (quoted reply, jump to latest, search result) | 2.5 s, cancelled by typing in the composer |

The **composer strip** is the area directly below a conversation scroller: the text box, send,
like, stickers and attachments. Clicks and typing there never grant anything, and typing a
reply clears every other intent. That's why "type, press Enter" can't trigger a jump.

## 3. When the guard holds

Each scroller has a state:

- **settling:** for 1.5 s after a chat opens or is discovered (extended up to 6 s while
  Messenger keeps scrolling), Messenger may position the chat however it likes: at the
  latest message or at the first unread.
- **armed:** you are more than 120 px away from the latest edge. Armed is only re-evaluated
  after *your* scrolling, after a granted scroll, or at the end of settling. The guard
  never arms or disarms itself because of Messenger's own scrolling, so stick-to-bottom keeps
  working while you are at the bottom.
- **holding:** armed, and no intent or grant is active right now. This is when Messenger is
  prevented and corrected.

The "latest edge" is the bottom for conversations and the top for the chat list. Column-reverse
lists (where `scrollTop` is 0 at the bottom and negative above) are detected from computed style.

## 4. Anchors

While you scroll, the guard records up to three **anchors**: elements visible at roughly 20%,
45% and 75% of the scroller's height. It finds them with `elementFromPoint`, then climbs to the
row (`[role=row]` or the largest ancestor that is still row-sized). Each anchor stores:

- the node and its offset from the scroller's top edge, in px;
- a **text signature**: the first ~160 characters of its normalised text, or aria-labels/alt
  text for media-only rows;
- tag, role and the first class names (to narrow the search), plus its distance from the end
  of the content (to break ties between identical texts).

## 5. Layer 1: prevention (page hooks)

At `document-start` the script wraps `Element.prototype.scrollTop` (setter), `scrollTo`,
`scroll`, `scrollBy`, `scrollIntoView`, `scrollIntoViewIfNeeded` and
`HTMLElement.prototype.focus`.

For `scrollTop`/`scrollTo`/`scrollBy` on a holding scroller, the guard computes where the
anchor *would* end up:

```
after = currentAnchorOffset - (target - currentScrollTop)
```

If `after` stays within 24 px of the recorded offset, the call is **allowed**. Messenger is
keeping the view still, for example compensating for history inserted above. Otherwise the
call is dropped. `scrollIntoView` on an element inside a holding scroller is dropped, and
`focus()` there gets `preventScroll: true`.

Every hook is wrapped in `try/catch` and falls back to the native call, so a bug in the guard
can't break Messenger. The guard's own scrolling goes through the captured native setter, with
an `internal` counter.

`@grant none` is required: it makes both Tampermonkey and Violentmonkey run the script in the
page's JavaScript context, where these prototypes are the ones Messenger uses.

## 6. Layer 2: correction (observers)

Prevention can't see everything: DOM swaps, layout shifts, or a manager that injected the script
into an isolated world, where the hooks don't affect the page. So, per scroller:

- `scroll` events (capture listener on `document`)
- a `MutationObserver` (childList, subtree), checked in a microtask
- a `ResizeObserver` on the scroller and its direct children

each run `check()`. If the scroller is holding and the first live anchor has drifted more than
3 px, the guard scrolls it back. Corrections happen before paint, so there is usually no
visible flicker. A rate limit (40 corrections per 3 s, then a 2 s back-off) prevents an endless
fight with a misbehaving page.

If the anchor node was replaced (React re-keyed the list), it is found again by its
signature. The rerender tests check this.

## 7. Layer 3: recovery

- **Scroller replaced** (remount): when an armed conversation scroller leaves the DOM, its
  anchors are saved with the current chat id. A new conversation scroller for the same chat
  picks them up. As soon as the message appears, the position is restored and holding resumes.
- **Anchor gone** (history unloaded): the guard waits 2.5 s for it to come back, then shows
  *"Messenger reloaded this chat and moved you."* with **Find my place**.
- **Only the message you were reading is gone:** if the top or bottom anchor survives, the
  view is held on that one instead. If the primary (middle) anchor hasn't come back after
  2.5 s, for example because Messenger loaded older history above it, the guard offers
  *"Messenger unloaded the message you were reading."* with **Find my place**.
- **Find my place** repeatedly scrolls to the oldest edge, waits for Messenger to load more
  history, and checks for the signature. If the view is already at the top, it nudges by
  1 px first so Messenger sees a scroll. It stops when the message is found, when nothing new
  loads three times in a row, after 40 steps, or when you scroll yourself.

## 8. Finding chats without class names

Facebook's CSS classes are generated and change often, so the guard uses none of them.

- **Conversation:** a scroller (`overflow-y: auto|scroll|overlay`) with an editable element
  (`contenteditable` or `textarea`) directly below it (up to 400 px below, horizontally
  overlapping, within 12 ancestor levels). It also has to look like a chat: it contains
  `role=row`/`gridcell`, sits in `role=grid`/`log`, or is on a Messenger page. Post-comment
  dialogs, which contain `role=article`/`feed`, are excluded.
- **Chat list:** a scroller on a Messenger page containing at least three links to `/t/…`.
- **Discovery:** every second, and when a text box gets focus, the guard probes the area above
  each visible composer with `elementFromPoint`. This finds chats before anything has scrolled
  in them.
- **Navigation:** `history.pushState`/`replaceState` are wrapped, `popstate` is observed, and
  the URL is also polled. When the chat id (`/t/<id>` or `/e2ee/t/<id>`) changes, every
  conversation scroller resets to *settling*.

Results are cached per element in a `WeakMap`. Negative results expire after 3 s.

## 9. UI

The badge, menu and toasts live in an open shadow root on a custom element attached to
`<html>`, so Facebook's CSS can't reach them. Styles use constructable stylesheets, with a
`<style>` fallback. All DOM is built with `createElement`, because Facebook enforces
Trusted Types and `innerHTML` would throw. Settings are stored in `localStorage` under
`messenger-scroll-guard:settings:v1` and synced across tabs through the `storage` event.

## 10. Tunables

All in `CFG` at the top of the script:

| Key | Default | Purpose |
|---|---|---|
| `armDistance` | 120 px | How far from the latest edge before holding starts |
| `wheelIntentMs` / `keyIntentMs` | 900 ms | How long input counts as "you are scrolling" |
| `touchMomentumMs` | 1800 ms | Fling momentum after touch |
| `clickGrantMs` | 2500 ms | How long a click lets Messenger scroll |
| `driftTolerance` | 3 px | Drift before correcting |
| `allowTolerance` | 24 px | Programmatic scrolls that keep the anchor within this are allowed |
| `jumpPx` | 150 px | Corrections larger than this count as a blocked jump (pulse, notice) |
| `settleMs` / `settleMaxMs` | 1.5 s / 6 s | Opening-a-chat grace period |
| `lostGraceMs` | 2500 ms | Wait for a vanished anchor before offering Find my place |

## 11. Known limitations

- If Messenger unloads the history you were reading, the guard can't keep it on screen.
  It can only bring it back with Find my place.
- Clicking inside the chat gives Messenger 2.5 s to scroll. That is what keeps quoted replies
  and the ↓ arrow working, but a jump that happens within that window (and before you
  type) is allowed.
- In fallback mode (no page hooks) a jump may be visible for a frame before it is corrected.
- Two messages with identical text are told apart by their position. That can pick the wrong
  one in rare cases.
- `m.facebook.com` and the native apps are out of scope.

## 12. Testing

`test/harness.html` reproduces each hijack style: `scrollTop`, `smooth`, `intoView`, `focus`,
`rerender`, `remount`, `stick`, `reload`, `all`, column-reverse lists, and insertion with
and without compensation. `test/guard.test.cjs` drives it with real input in Chromium,
including a baseline that proves the harness actually jumps without the guard, and a
fallback-engine run with the hooks disabled
(`window.__MSG_SCROLL_GUARD_NO_HOOKS__ = true`, test-only).

When Facebook introduces a new way of moving the view, add it to the harness as a new
`mode`, add it to the test matrix, then fix the guard.
