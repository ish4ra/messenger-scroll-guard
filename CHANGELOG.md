# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-16

### Added
- First release.
- **Holds your reading position** in Messenger conversations once you scroll away from the
  latest message. Sending replies, incoming messages, re-renders and "stick to bottom"
  loops no longer move the view.
- **Prevention layer:** wraps `scrollTop`, `scrollTo`, `scroll`, `scrollBy`,
  `scrollIntoView` and `focus` so Messenger's own jumps are dropped while you read.
  Adjustments that keep your message in place, such as compensating for older history
  loaded above, are still allowed.
- **Correction layer:** puts the message you were reading back in place after DOM swaps,
  layout shifts or remounts. It works even when page hooks are unavailable
  (fallback mode).
- **Recovery:** restores your place when Messenger rebuilds the chat, and offers
  **Find my place** when the history you were reading was thrown away. This includes the
  case where only the message you were reading was unloaded.
- Your own wheel, trackpad, touch, keyboard, scrollbar and middle-click scrolling is
  never blocked. Clicks in the chat (quoted replies, "jump to latest", search results)
  still work.
- Optional protection for the chat list.
- Draggable shield badge (click: on/off, right-click: menu), notices with
  "Go to latest", and the shortcuts **Alt+Shift+S** (on/off) and **Alt+Shift+B**
  (show/hide the badge).
- Works on `facebook.com/messages`, Facebook chat pop-ups and `messenger.com`.

[Unreleased]: https://github.com/ish4ra/messenger-scroll-guard/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/ish4ra/messenger-scroll-guard/releases/tag/v1.0.0
