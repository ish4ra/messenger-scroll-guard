// ==UserScript==
// @name         Messenger Scroll Guard
// @namespace    https://github.com/ish4ra/messenger-scroll-guard
// @version      1.0.0
// @description  Stops Facebook Messenger from yanking you back to the latest messages while you read and reply to older ones. Your own scrolling stays completely untouched.
// @author       Ishara Lakshan
// @license      MIT
// @homepageURL  https://github.com/ish4ra/messenger-scroll-guard
// @supportURL   https://github.com/ish4ra/messenger-scroll-guard/issues
// @updateURL    https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js
// @downloadURL  https://raw.githubusercontent.com/ish4ra/messenger-scroll-guard/main/messenger-scroll-guard.user.js
// @icon         data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%230866ff' d='M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z'/%3E%3Cpath fill='none' stroke='%23fff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' d='m8.5 12.5 2.5 2.5 4.5-5'/%3E%3C/svg%3E
// @match        https://www.facebook.com/*
// @match        https://web.facebook.com/*
// @match        https://facebook.com/*
// @match        https://www.messenger.com/*
// @match        https://messenger.com/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

/*
 * Messenger Scroll Guard
 * ----------------------
 * Messenger moves the conversation from JavaScript (scrollTop, scrollTo,
 * scrollIntoView, focus) or by re-rendering the message list. Your own
 * scrolling never goes through those calls: it comes from real wheel,
 * touch, keyboard and scrollbar input. The guard uses that difference:
 *
 *   1. Prevention: the scroll APIs are wrapped. While you are reading
 *      older messages and not scrolling yourself, a call that would move
 *      what you are looking at is dropped.
 *   2. Correction: an "anchor" (the message on screen and its pixel
 *      offset) is remembered. If it moves without your input (DOM swaps,
 *      layout shifts, or prevention being unavailable), it is put back
 *      before the next paint.
 *   3. Recovery: if Messenger throws the list away and rebuilds it, the
 *      anchor is found again by its text, or on request by loading older
 *      history until it reappears ("Find my place").
 *
 * See docs/HOW-IT-WORKS.md for the full design.
 */

/* GM_info is provided by the userscript manager (declared in eslint.config.cjs). */
(function () {
  'use strict';

  const W = window;
  if (W.__messengerScrollGuard) return; // injected twice (e.g. two managers)

  const VERSION = '1.0.0';
  const NAME = 'Messenger Scroll Guard';
  const now = () => performance.now();

  // ---------------------------------------------------------------------------
  // Tunables
  // ---------------------------------------------------------------------------
  const CFG = {
    armDistance: 120, // px away from the latest message before the guard holds
    wheelIntentMs: 900, // scrolls this soon after wheel/trackpad input are yours
    keyIntentMs: 900, // ...after a navigation key
    pointerTailMs: 250, // ...after releasing the scrollbar
    touchMomentumMs: 1800, // ...after lifting a finger (fling momentum)
    clickGrantMs: 2500, // after a click in the chat, Messenger may scroll (quoted reply, jump to latest)
    driftTolerance: 3, // px the anchor may drift before it is corrected
    jumpPx: 150, // corrections bigger than this count as a blocked jump (badge pulse, notice)
    allowTolerance: 24, // px: programmatic scrolls that keep the anchor within this are allowed
    settleMs: 1500, // after opening a chat, let Messenger position it first
    settleExtendMs: 600,
    settleMaxMs: 6000,
    reclassifyMs: 3000,
    correctionBurst: 40, // corrections allowed per window before backing off
    correctionWindowMs: 3000,
    backoffMs: 2000,
    lostGraceMs: 2500, // wait this long for a re-rendered anchor to come back
    transferMaxAgeMs: 120000,
    seekMaxSteps: 40,
    seekStepTimeoutMs: 2500,
    blockNoticeEveryMs: 30000,
    tickMs: 1000,
  };

  // ---------------------------------------------------------------------------
  // Settings (localStorage: @grant none keeps the script in the page context)
  // ---------------------------------------------------------------------------
  const STORE_KEY = 'messenger-scroll-guard:settings:v1';
  const DEFAULTS = {
    enabled: true,
    protectChatList: true,
    notices: true,
    showBadge: true,
    debug: false,
    badgePos: null, // {left, top} in px, null = default corner
  };
  const settings = loadSettings();

  function loadSettings() {
    try {
      const raw = JSON.parse(W.localStorage.getItem(STORE_KEY) || '{}');
      return Object.assign({}, DEFAULTS, raw && typeof raw === 'object' ? raw : {});
    } catch (_) {
      return Object.assign({}, DEFAULTS);
    }
  }
  function saveSettings() {
    try {
      W.localStorage.setItem(STORE_KEY, JSON.stringify(settings));
    } catch (_) {
      /* storage blocked: settings last for this page only */
    }
  }
  function setSetting(key, value) {
    settings[key] = value;
    saveSettings();
    ui.refresh();
  }

  function log(...args) {
    if (settings.debug) console.debug('[ScrollGuard]', ...args);
  }

  // ---------------------------------------------------------------------------
  // Native APIs, captured before Messenger's code loads (document-start)
  // ---------------------------------------------------------------------------
  const ElementProto = W.Element.prototype;
  const HTMLElementProto = W.HTMLElement.prototype;
  const scrollTopDesc = Object.getOwnPropertyDescriptor(ElementProto, 'scrollTop');
  const native = {
    getTop: scrollTopDesc && scrollTopDesc.get,
    setTop: scrollTopDesc && scrollTopDesc.set,
    scrollTo: ElementProto.scrollTo,
    scroll: ElementProto.scroll,
    scrollBy: ElementProto.scrollBy,
    scrollIntoView: ElementProto.scrollIntoView,
    scrollIntoViewIfNeeded: ElementProto.scrollIntoViewIfNeeded,
    focus: HTMLElementProto.focus,
  };
  const getTop = (el) => (native.getTop ? native.getTop.call(el) : el.scrollTop);

  // ---------------------------------------------------------------------------
  // Global runtime state
  // ---------------------------------------------------------------------------
  let internal = 0; // > 0 while the guard itself is scrolling
  let threadKey = currentThreadKey();
  let pendingTransfer = null; // anchor of a conversation whose scroller vanished
  let lastBlockNotice = -Infinity;
  let engine = 'fallback'; // 'full' once the page-level hooks are installed
  const states = new WeakMap(); // element -> State | {none, checkedAt}
  const live = new Set(); // strong refs for iteration; pruned when detached

  const intent = {
    keyUntil: 0,
    wheelTarget: null,
    wheelUntil: 0,
    pointerTarget: null,
    pointerDown: false,
    pointerUntil: 0,
    touchTarget: null,
    touching: false,
    touchUntil: 0,
    autoscroll: null, // middle-click autoscroll target
    grantUntil: 0,
  };

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------
  function isElement(n) {
    return !!n && n.nodeType === 1;
  }
  function related(a, b) {
    return !!a && !!b && isElement(b) && (a === b || a.contains(b) || b.contains(a));
  }
  function isEditable(t) {
    if (!isElement(t)) return false;
    if (t.isContentEditable) return true;
    const tag = t.tagName;
    return tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(t.type));
  }
  function isOwnUi(e) {
    const host = ui.host();
    return !!host && (e.target === host || (e.composedPath && e.composedPath().indexOf(host) !== -1));
  }
  function isMessagesPage() {
    return /(^|\.)messenger\.com$/.test(location.hostname) || /^\/(messages|t|e2ee)(\/|$)/.test(location.pathname);
  }
  function currentThreadKey() {
    const m = location.pathname.match(/\/(?:e2ee\/)?t\/([^/?#]+)/);
    return m ? m[1] : '';
  }
  function rectTop(el) {
    return el.getBoundingClientRect().top;
  }
  function isRendered(el) {
    return el.isConnected && el.getClientRects().length > 0;
  }
  function overflowsY(el) {
    const oy = getComputedStyle(el).overflowY;
    return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
  }
  function maxScroll(el) {
    return Math.max(0, el.scrollHeight - el.clientHeight);
  }

  // ---------------------------------------------------------------------------
  // User intent: anything that proves *you* are moving the view
  // ---------------------------------------------------------------------------
  function userActive(el) {
    const t = now();
    if (t < intent.keyUntil) return true;
    if ((intent.pointerDown || t < intent.pointerUntil) && related(el, intent.pointerTarget)) return true;
    if (t < intent.wheelUntil && related(el, intent.wheelTarget)) return true;
    if ((intent.touching || t < intent.touchUntil) && related(el, intent.touchTarget)) return true;
    if (intent.autoscroll && related(el, intent.autoscroll)) return true;
    return false;
  }
  function grantActive() {
    return now() < intent.grantUntil;
  }
  function clearScrollIntent() {
    intent.keyUntil = 0;
    intent.wheelUntil = 0;
    intent.pointerUntil = 0;
    intent.touchUntil = 0;
    intent.autoscroll = null;
    intent.grantUntil = 0;
  }
  function isComposer(t) {
    if (!isElement(t)) return false;
    for (const s of live) {
      if (s.composer && s.composer.contains(t)) return true;
    }
    return false;
  }
  // The strip right below a conversation (composer, send, like, stickers).
  // Clicks there never give Messenger permission to scroll.
  function inComposerZone(e) {
    if (isComposer(e.target)) return true;
    if (isEditable(e.target)) return true;
    for (const s of live) {
      if (s.kind !== 'conversation' || !s.el.isConnected) continue;
      const r = s.el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.bottom - 2 && e.clientY <= r.bottom + 260) return true;
    }
    return false;
  }

  const NAV_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ', 'Spacebar']);

  function onWheel(e) {
    if (!e.isTrusted || isOwnUi(e)) return;
    intent.wheelTarget = e.target;
    intent.wheelUntil = now() + CFG.wheelIntentMs;
    intent.autoscroll = null;
    cancelSeeks();
  }
  function onTouchStart(e) {
    if (!e.isTrusted || isOwnUi(e)) return;
    intent.touchTarget = e.target;
    intent.touching = true;
    cancelSeeks();
  }
  function onTouchEnd(e) {
    if (!e.isTrusted) return;
    intent.touching = false;
    intent.touchUntil = now() + CFG.touchMomentumMs;
  }
  function onPointerDown(e) {
    if (!e.isTrusted || isOwnUi(e)) return;
    intent.pointerDown = true;
    intent.pointerTarget = e.target;
    intent.autoscroll = e.button === 1 ? e.target : null;
    if (inComposerZone(e)) intent.grantUntil = 0;
  }
  function onPointerUp(e) {
    if (!e.isTrusted) return;
    if (intent.pointerDown) intent.pointerUntil = now() + CFG.pointerTailMs;
    intent.pointerDown = false;
  }
  function onClick(e) {
    if (!e.isTrusted || isOwnUi(e)) return;
    if (inComposerZone(e)) {
      intent.grantUntil = 0;
      return;
    }
    // A click anywhere else (inside the chat, its header, a search result,
    // the "jump to latest" arrow) may legitimately move the conversation.
    intent.grantUntil = now() + CFG.clickGrantMs;
  }
  function onKeyDown(e) {
    if (!e.isTrusted) return;
    if (handleShortcut(e)) return;
    const t = e.target;
    intent.autoscroll = null;
    if (isComposer(t) || (isEditable(t) && t.getAttribute('role') === 'textbox' && !isMessagesSearch(t))) {
      // Typing a reply: you are not scrolling, and Messenger gets no pass.
      if (!/^(Shift|Control|Alt|Meta)$/.test(e.key)) clearScrollIntent();
      return;
    }
    if (isEditable(t)) {
      // Enter in a search field may jump to a found message.
      if (e.key === 'Enter') intent.grantUntil = now() + CFG.clickGrantMs;
      return;
    }
    if (NAV_KEYS.has(e.key)) {
      intent.keyUntil = now() + CFG.keyIntentMs;
      cancelSeeks();
    } else if (e.key === 'Enter') {
      intent.grantUntil = now() + CFG.clickGrantMs; // keyboard "click"
    }
  }
  function isMessagesSearch(t) {
    return t.tagName === 'INPUT' && (t.type === 'search' || t.getAttribute('role') === 'searchbox' || t.getAttribute('aria-autocomplete'));
  }

  // ---------------------------------------------------------------------------
  // Scroller discovery & classification (no reliance on CSS class names)
  // ---------------------------------------------------------------------------
  function findComposerBelow(el) {
    const r = el.getBoundingClientRect();
    if (r.height < 40) return null;
    let a = el.parentElement;
    for (let i = 0; a && i < 12 && a !== document.body; i++, a = a.parentElement) {
      const boxes = a.querySelectorAll('[contenteditable="true"], [contenteditable=""], textarea');
      for (const b of boxes) {
        if (el.contains(b)) continue;
        const br = b.getBoundingClientRect();
        if (br.width === 0 && br.height === 0) continue;
        if (br.top >= r.bottom - 12 && br.top - r.bottom < 400 && br.left < r.right && br.right > r.left) return b;
      }
    }
    return null;
  }

  function classify(el) {
    if (!isElement(el) || el === document.documentElement || el === document.body || el === document.scrollingElement) return null;
    const host = ui.host();
    if (host && (host === el || host.contains(el))) return null;
    if (!overflowsY(el)) return null;

    const composer = findComposerBelow(el);
    if (composer) {
      const looksLikeChat = !!el.querySelector('[role="row"], [role="gridcell"]') || el.closest('[role="grid"], [role="log"]') || isMessagesPage();
      // Comment threads in post dialogs also have a text box below them;
      // they are made of articles, chats are not.
      const looksLikeComments = !!el.querySelector('[role="article"], [role="feed"]');
      if (looksLikeChat || !looksLikeComments) return { kind: 'conversation', composer };
    }
    if (isMessagesPage() && el.querySelectorAll('a[href*="/t/"]').length >= 3) return { kind: 'inbox', composer: null };
    return null;
  }

  function stateFor(el) {
    if (!isElement(el)) return null;
    let s = states.get(el);
    if (s === undefined || (s.none && now() - s.checkedAt > CFG.reclassifyMs)) {
      let found = null;
      try {
        found = classify(el);
      } catch (err) {
        log('classify failed', err);
      }
      if (!found) {
        states.set(el, { none: true, checkedAt: now() });
        return null;
      }
      s = createState(el, found.kind, found.composer);
      states.set(el, s);
    }
    return s.none ? null : s;
  }

  function createState(el, kind, composer) {
    prune();
    const s = {
      el,
      kind,
      composer,
      reverse: getComputedStyle(el).flexDirection === 'column-reverse',
      armed: false,
      settleUntil: 0,
      settleHardUntil: 0,
      anchors: [],
      lost: null,
      transfer: null,
      seeking: null,
      corrections: [],
      backoffUntil: 0,
      blocked: 0,
      recordPending: false,
      rearmPending: false,
      checkPending: false,
      observers: [],
    };
    if (kind === 'conversation' && pendingTransfer && pendingTransfer.threadKey === threadKey && now() - pendingTransfer.time < CFG.transferMaxAgeMs) {
      s.transfer = pendingTransfer;
      pendingTransfer = null;
      log('scroller was replaced; will try to restore the previous position');
    }
    if (userActive(el)) {
      s.armed = computeArmed(s);
      recordAnchors(s);
    } else {
      beginSettle(s);
    }
    try {
      const mo = new MutationObserver(() => scheduleCheck(s));
      mo.observe(el, { childList: true, subtree: true });
      s.observers.push(mo);
      if (W.ResizeObserver) {
        const ro = new ResizeObserver(() => check(s));
        ro.observe(el);
        for (const c of el.children) ro.observe(c);
        s.observers.push(ro);
      }
    } catch (err) {
      log('observer setup failed', err);
    }
    live.add(s);
    log('guarding', kind, el);
    ui.refresh();
    return s;
  }

  // Remove states whose scroller left the DOM; remember a conversation's
  // anchor so a replacement scroller (same chat) can pick up the position.
  function prune() {
    for (const s of live) {
      if (s.el.isConnected) continue;
      for (const o of s.observers) o.disconnect();
      live.delete(s);
      if (s.kind === 'conversation' && s.armed && s.anchors.length) {
        pendingTransfer = { threadKey, time: now(), anchors: s.anchors.map(stripNode) };
      }
      if (s.seeking) s.seeking.cancelled = true;
    }
  }

  // Probe the area above every visible composer so chats are guarded even
  // before anything has scrolled in them.
  function discover() {
    const boxes = document.querySelectorAll('[contenteditable="true"][role="textbox"], textarea');
    for (const b of boxes) {
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      for (const dy of [48, 140]) {
        const x = r.left + r.width / 2;
        const y = r.top - dy;
        if (y < 0) continue;
        const sc = scrollableAncestor(document.elementFromPoint(x, y));
        if (sc) {
          stateFor(sc);
          break;
        }
      }
    }
  }
  function scrollableAncestor(n) {
    for (; isElement(n) && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (n.scrollHeight > n.clientHeight + 1 && overflowsY(n)) return n;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Geometry
  // ---------------------------------------------------------------------------
  function distanceFromHome(s) {
    const top = getTop(s.el);
    const max = maxScroll(s.el);
    if (s.kind === 'inbox') return s.reverse ? max + top : top; // chat list: newest at the top
    return s.reverse ? -top : max - top; // conversation: newest at the bottom
  }
  function computeArmed(s) {
    return distanceFromHome(s) > CFG.armDistance;
  }
  function clampTop(s, v) {
    const max = maxScroll(s.el);
    return s.reverse ? Math.min(0, Math.max(-max, v)) : Math.min(max, Math.max(0, v));
  }
  function homeTop(s) {
    if (s.kind === 'inbox') return s.reverse ? -maxScroll(s.el) : 0;
    return s.reverse ? 0 : maxScroll(s.el);
  }
  function oldestTop(s) {
    return s.reverse ? -maxScroll(s.el) : 0;
  }
  function offsetOf(s, node) {
    return rectTop(node) - rectTop(s.el);
  }
  function fromEnd(s, node) {
    const contentTop = offsetOf(s, node) + getTop(s.el);
    return (s.reverse ? s.el.clientHeight : s.el.scrollHeight) - contentTop;
  }

  function internalScroll(el, top) {
    internal++;
    const prev = el.style.scrollBehavior;
    try {
      el.style.scrollBehavior = 'auto';
      if (native.setTop) native.setTop.call(el, top);
      else el.scrollTop = top;
    } finally {
      el.style.scrollBehavior = prev;
      internal--;
    }
  }

  // ---------------------------------------------------------------------------
  // Anchors: what you are looking at, and where on screen it is
  // ---------------------------------------------------------------------------
  function rowOf(hit, scroller) {
    const row = hit.closest('[role="row"], [role="listitem"], [role="article"]');
    if (row && row !== scroller && scroller.contains(row)) return row;
    const limit = scroller.clientHeight * 0.6;
    let n = hit;
    while (n.parentElement && n.parentElement !== scroller) {
      if (n.parentElement.getBoundingClientRect().height > limit) break;
      n = n.parentElement;
    }
    return n;
  }

  function signatureOf(node) {
    let text = (node.textContent || '').slice(0, 400).replace(/\s+/g, ' ').trim();
    if (text.length < 6) {
      const extra = [];
      const labelled = node.querySelectorAll('[aria-label], img[alt]');
      for (let i = 0; i < labelled.length && i < 6; i++) {
        extra.push(labelled[i].getAttribute('aria-label') || labelled[i].getAttribute('alt') || '');
      }
      text = (text + ' ' + extra.join(' ')).replace(/\s+/g, ' ').trim();
    }
    return text.length >= 6 ? text.slice(0, 160) : null;
  }

  function makeAnchor(s, node) {
    const cls = typeof node.className === 'string' ? node.className.trim().split(/\s+/).slice(0, 3).join(' ') : '';
    return {
      node,
      offset: offsetOf(s, node),
      fromEnd: fromEnd(s, node),
      sig: signatureOf(node),
      tag: node.tagName,
      role: node.getAttribute('role') || '',
      cls,
    };
  }
  function stripNode(a) {
    return Object.assign({}, a, { node: null });
  }

  function recordAnchors(s) {
    const el = s.el;
    const r = el.getBoundingClientRect();
    const anchors = [];
    if (r.height >= 20 && r.width >= 20) {
      const xs = [0.5, 0.3, 0.7, 0.15, 0.85];
      for (const fy of [0.45, 0.2, 0.75]) {
        for (const fx of xs) {
          const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
          if (!hit || hit === el || !el.contains(hit)) continue;
          const node = rowOf(hit, el);
          if (node && !anchors.some((a) => a.node === node)) anchors.push(makeAnchor(s, node));
          break;
        }
      }
    }
    if (anchors.length) {
      s.anchors = anchors;
      s.lost = null;
    } else if (!s.anchors.some((a) => a.node && isRendered(a.node))) {
      s.anchors = []; // nothing visible to hold on to (e.g. chat minimised)
    }
  }

  function scheduleRecord(s, rearm) {
    s.rearmPending = s.rearmPending || rearm;
    if (s.recordPending) return;
    s.recordPending = true;
    requestAnimationFrame(() => {
      s.recordPending = false;
      if (s.rearmPending) s.armed = computeArmed(s);
      s.rearmPending = false;
      recordAnchors(s);
      ui.refresh();
    });
  }

  // First anchor that is still on the page (re-found by text if React
  // replaced the node).
  function liveAnchor(s) {
    for (const a of s.anchors) {
      if (a.node && a.node.isConnected && s.el.contains(a.node) && isRendered(a.node)) return a;
    }
    for (const a of s.anchors) {
      const node = findBySignature(s, a);
      if (node) {
        a.node = node;
        return a;
      }
    }
    return null;
  }

  function findBySignature(s, a) {
    if (!a || !a.sig) return null;
    let cands;
    try {
      if (a.role) cands = s.el.querySelectorAll('[role="' + CSS.escape(a.role) + '"]');
      else if (a.cls) cands = s.el.getElementsByClassName(a.cls);
      else cands = s.el.getElementsByTagName(a.tag);
    } catch (_) {
      return null;
    }
    const key = a.sig.slice(0, 80);
    let best = null;
    let bestScore = Infinity;
    let n = 0;
    for (const c of cands) {
      if (++n > 5000) break;
      if (c.tagName !== a.tag) continue;
      const sig = signatureOf(c);
      if (!sig || sig.slice(0, 80) !== key || !isRendered(c)) continue;
      const score = Math.abs(fromEnd(s, c) - a.fromEnd);
      if (score < bestScore) {
        best = c;
        bestScore = score;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Holding logic
  // ---------------------------------------------------------------------------
  function beginSettle(s) {
    const t = now();
    s.armed = false;
    s.anchors = [];
    s.lost = null;
    s.settleUntil = t + CFG.settleMs;
    s.settleHardUntil = t + CFG.settleMaxMs;
    const tick = () => {
      if (s.settleUntil && settling(s)) setTimeout(tick, Math.max(60, s.settleUntil - now() + 30));
    };
    setTimeout(tick, CFG.settleMs + 30);
  }
  function extendSettle(s) {
    s.settleUntil = Math.min(Math.max(s.settleUntil, now() + CFG.settleExtendMs), s.settleHardUntil);
  }
  function settling(s) {
    if (!s.settleUntil) return false;
    const t = now();
    if (t < s.settleUntil && t < s.settleHardUntil) return true;
    finishSettle(s);
    return false;
  }
  function finishSettle(s) {
    s.settleUntil = 0;
    if (!s.el.isConnected) return;
    if (s.transfer) {
      const info = s.transfer;
      s.transfer = null;
      if (restoreFrom(s, info.anchors)) {
        log('restored position after Messenger rebuilt the chat');
        notice('Messenger reloaded the chat. Kept your place.');
        return;
      }
      s.armed = computeArmed(s);
      recordAnchors(s);
      reportLost(s, info.anchors);
      return;
    }
    s.armed = computeArmed(s);
    recordAnchors(s);
    ui.refresh();
  }

  // A rebuilt chat (new scroller, same conversation): put the reader back
  // as soon as their message shows up, instead of waiting for the settle.
  function tryTransfer(s) {
    if (!settings.enabled || !restoreFrom(s, s.transfer.anchors)) return false;
    s.transfer = null;
    s.settleUntil = 0;
    log('restored position after Messenger rebuilt the chat');
    notice('Messenger reloaded the chat. Kept your place.');
    return true;
  }

  function isHolding(s) {
    if (!settings.enabled || !s.armed || s.seeking) return false;
    if (s.kind === 'inbox' && !settings.protectChatList) return false;
    if (settling(s)) return false;
    if (now() < s.backoffUntil) return false;
    if (userActive(s.el) || grantActive()) return false;
    return true;
  }

  // Would setting scrollTop to `target` move what you are reading?
  function shouldBlock(el, target, how) {
    if (internal || !settings.enabled || !Number.isFinite(target)) return false;
    const s = stateFor(el);
    if (!s || !isHolding(s)) return false;
    const cur = getTop(el);
    const tgt = clampTop(s, target);
    if (Math.abs(tgt - cur) < 1) return false;
    const a = liveAnchor(s);
    if (!a) {
      // No reference point: still refuse a jump straight to the latest edge.
      if (Math.abs(tgt - homeTop(s)) < 2) {
        noteBlocked(s, how + ' (to latest)');
        return true;
      }
      return false;
    }
    const after = offsetOf(s, a.node) - (tgt - cur);
    if (Math.abs(after - a.offset) <= CFG.allowTolerance) {
      // Messenger is keeping the view still (e.g. older history was
      // inserted above). Allow it, and accept the tiny difference.
      for (const x of s.anchors) if (x.node === a.node) x.offset = after;
      return false;
    }
    noteBlocked(s, how);
    scheduleCheck(s);
    return true;
  }

  function scheduleCheck(s) {
    if (s.checkPending) return;
    s.checkPending = true;
    queueMicrotask(() => {
      s.checkPending = false;
      check(s);
    });
  }

  // Put the anchor back where it was if something other than you moved it.
  function check(s) {
    if (!s.el.isConnected) return;
    if (s.transfer && s.settleUntil) {
      tryTransfer(s);
      return;
    }
    if (s.lost) {
      if (now() - s.lost.since < CFG.lostGraceMs && restoreFrom(s, s.lost.anchors)) {
        log('anchor came back after a re-render');
      }
      return;
    }
    if (!isHolding(s) || !s.anchors.length) return;
    const a = liveAnchor(s);
    if (!a) {
      markLost(s);
      return;
    }
    const delta = offsetOf(s, a.node) - a.offset;
    if (Math.abs(delta) > CFG.driftTolerance) correct(s, delta);
    if (a !== s.anchors[0]) watchPrimary(s, s.anchors[0]);
  }

  // The view is being held by a backup anchor (top or bottom of the screen)
  // because the message you were reading (the primary anchor) vanished. If it
  // does not come back, offer to go find it.
  function watchPrimary(s, primary) {
    if (!primary || primary.watching || !primary.sig) return;
    const node = findBySignature(s, primary);
    if (node) {
      primary.node = node;
      return;
    }
    primary.watching = true;
    log('the message you were reading disappeared; holding on to a neighbour');
    setTimeout(() => {
      if (s.anchors[0] !== primary || !s.el.isConnected) return; // you scrolled since
      if (primary.node && primary.node.isConnected && s.el.contains(primary.node)) return;
      if (findBySignature(s, primary)) return;
      reportLost(s, [stripNode(primary)], 'Messenger unloaded the message you were reading.');
    }, CFG.lostGraceMs + 50);
  }

  function correct(s, delta) {
    const t = now();
    s.corrections = s.corrections.filter((x) => t - x < CFG.correctionWindowMs);
    if (s.corrections.length >= CFG.correctionBurst) {
      s.backoffUntil = t + CFG.backoffMs;
      log('Messenger keeps moving the view; backing off briefly');
      return;
    }
    s.corrections.push(t);
    const before = getTop(s.el);
    internalScroll(s.el, before + delta);
    if (Math.abs(getTop(s.el) - before) < 1) return; // already as close as the content allows
    // Small shifts (an image finished loading) are fixed silently.
    noteBlocked(s, 'correction ' + Math.round(delta) + 'px', Math.abs(delta) < CFG.jumpPx);
  }

  function restoreFrom(s, anchors) {
    for (const a of anchors || []) {
      const node = findBySignature(s, a);
      if (!node) continue;
      const delta = offsetOf(s, node) - a.offset;
      if (Math.abs(delta) > CFG.driftTolerance) internalScroll(s.el, getTop(s.el) + delta);
      s.armed = true;
      s.lost = null;
      recordAnchors(s);
      ui.refresh();
      return true;
    }
    return false;
  }

  function markLost(s) {
    const anchors = s.anchors.map(stripNode).filter((a) => a.sig);
    s.anchors = [];
    if (!anchors.length) return;
    s.lost = { since: now(), anchors };
    log('anchor disappeared; waiting for it to come back');
    setTimeout(() => {
      if (s.lost && s.lost.anchors === anchors && !restoreFrom(s, anchors)) {
        s.lost = null;
        recordAnchors(s);
        reportLost(s, anchors);
      }
    }, CFG.lostGraceMs + 50);
  }

  function reportLost(s, anchors, text) {
    if (s.kind !== 'conversation' || !settings.enabled) return;
    s.lastLost = anchors;
    ui.refresh();
    notice(text || 'Messenger reloaded this chat and moved you.', {
      action: 'Find my place',
      onAction: () => seek(s, anchors),
      force: true,
      duration: 12000,
    });
  }

  function noteBlocked(s, how, minor) {
    s.blocked++;
    log('held position against', how);
    if (minor) return;
    ui.pulse();
    if (now() - lastBlockNotice > CFG.blockNoticeEveryMs && s.kind === 'conversation') {
      lastBlockNotice = now();
      notice('Kept your place. Messenger tried to jump to the latest message.', {
        action: 'Go to latest',
        onAction: () => goLatest(s),
      });
    }
  }

  function goLatest(s) {
    if (!s.el.isConnected) return;
    internalScroll(s.el, homeTop(s));
    s.armed = false;
    recordAnchors(s);
    ui.refresh();
  }

  // ---------------------------------------------------------------------------
  // "Find my place": load older history until the lost anchor reappears
  // ---------------------------------------------------------------------------
  function cancelSeeks() {
    for (const s of live) if (s.seeking) s.seeking.cancelled = true;
  }
  function waitFor(cond, timeout) {
    return new Promise((resolve) => {
      const start = now();
      const poll = () => {
        if (cond()) resolve(true);
        else if (now() - start > timeout) resolve(false);
        else setTimeout(poll, 100);
      };
      setTimeout(poll, 100);
    });
  }
  async function seek(s, anchors) {
    if (s.seeking || !s.el.isConnected || !anchors || !anchors.length) return;
    const token = { cancelled: false };
    s.seeking = token;
    ui.refresh();
    notice('Looking for your place…', { action: 'Cancel', onAction: () => (token.cancelled = true), force: true, duration: 0 });
    let found = false;
    try {
      let stale = 0;
      for (let step = 0; step < CFG.seekMaxSteps && !token.cancelled && s.el.isConnected; step++) {
        if (restoreFrom(s, anchors)) {
          found = true;
          break;
        }
        const before = s.el.scrollHeight;
        const oldest = oldestTop(s);
        if (Math.abs(getTop(s.el) - oldest) < 1 && maxScroll(s.el) > 1) {
          // Already at the top: nudge so Messenger sees a scroll and loads more.
          internalScroll(s.el, oldest + 1);
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
        }
        internalScroll(s.el, oldest);
        const grew = await waitFor(() => token.cancelled || s.el.scrollHeight !== before, CFG.seekStepTimeoutMs);
        stale = grew ? 0 : stale + 1;
        if (stale >= 3) break; // reached the beginning of the chat
      }
      if (!found && !token.cancelled) found = restoreFrom(s, anchors);
    } finally {
      s.seeking = null;
    }
    if (found) {
      s.lastLost = null;
      notice('Found it. You are back where you were.', { force: true });
    } else if (token.cancelled) {
      ui.hideToast();
    } else {
      notice('Could not find your place in this chat.', { force: true });
    }
    ui.refresh();
  }

  // ---------------------------------------------------------------------------
  // Scroll events (capture: scroll does not bubble)
  // ---------------------------------------------------------------------------
  function onScroll(e) {
    const el = e.target;
    if (!isElement(el)) return;
    checkNavigation();
    const s = stateFor(el);
    if (!s || s.seeking) return;
    if (userActive(el)) {
      if (s.settleUntil) s.settleUntil = 0;
      s.transfer = null;
      s.lost = null;
      scheduleRecord(s, true);
      return;
    }
    if (grantActive()) {
      scheduleRecord(s, true);
      return;
    }
    if (settling(s)) {
      if (s.transfer && tryTransfer(s)) return;
      extendSettle(s);
      return;
    }
    if (isHolding(s)) {
      check(s);
      return;
    }
    scheduleRecord(s, false); // not holding: follow along
  }

  // ---------------------------------------------------------------------------
  // Chat switching (SPA navigation)
  // ---------------------------------------------------------------------------
  function checkNavigation() {
    const k = currentThreadKey();
    if (k === threadKey) return;
    threadKey = k;
    pendingTransfer = null;
    for (const s of live) {
      if (s.kind !== 'conversation') continue;
      if (s.seeking) s.seeking.cancelled = true;
      s.transfer = null;
      s.lastLost = null;
      s.blocked = 0;
      beginSettle(s);
    }
    log('chat changed to', k || '(none)');
    ui.refresh();
  }

  function hookHistory() {
    for (const m of ['pushState', 'replaceState']) {
      const orig = W.history[m];
      if (typeof orig !== 'function') continue;
      W.history[m] = function () {
        const r = orig.apply(this, arguments);
        queueMicrotask(checkNavigation);
        return r;
      };
    }
    W.addEventListener('popstate', checkNavigation, true);
  }

  // ---------------------------------------------------------------------------
  // Prevention layer: page-level scroll API hooks
  // ---------------------------------------------------------------------------
  function guardedAncestorHolding(target) {
    for (let n = target.parentElement; n && n !== document.body; n = n.parentElement) {
      const s = states.get(n);
      if (s && !s.none && isHolding(s)) return s;
    }
    return null;
  }

  function installHooks() {
    if (W.__MSG_SCROLL_GUARD_NO_HOOKS__) return false; // test switch for the fallback engine
    if (!native.setTop || !scrollTopDesc.configurable) return false;
    const safe = (fn, fallback) =>
      function () {
        try {
          return fn.apply(this, arguments);
        } catch (err) {
          log('hook error', err);
          return fallback.apply(this, arguments);
        }
      };

    Object.defineProperty(ElementProto, 'scrollTop', {
      configurable: true,
      enumerable: scrollTopDesc.enumerable,
      get: native.getTop,
      set: safe(function (v) {
        if (shouldBlock(this, Number(v), 'scrollTop')) return;
        native.setTop.call(this, v);
      }, native.setTop),
    });

    const topFromArgs = (args, base) => {
      if (args.length === 1 && args[0] && typeof args[0] === 'object') {
        return args[0].top === undefined ? undefined : base + Number(args[0].top);
      }
      return args.length >= 2 ? base + Number(args[1]) : undefined;
    };
    const wrapScroll = (name, relative) => {
      const orig = native[name];
      if (typeof orig !== 'function') return;
      ElementProto[name] = safe(function () {
        const top = topFromArgs(arguments, relative ? getTop(this) : 0);
        if (top !== undefined && shouldBlock(this, top, name)) return;
        return orig.apply(this, arguments);
      }, orig);
    };
    wrapScroll('scrollTo', false);
    wrapScroll('scroll', false);
    wrapScroll('scrollBy', true);

    for (const name of ['scrollIntoView', 'scrollIntoViewIfNeeded']) {
      const orig = native[name];
      if (typeof orig !== 'function') continue;
      ElementProto[name] = safe(function () {
        if (!internal && settings.enabled) {
          const s = guardedAncestorHolding(this);
          if (s) {
            noteBlocked(s, name);
            return;
          }
        }
        return orig.apply(this, arguments);
      }, orig);
    }

    if (typeof native.focus === 'function') {
      HTMLElementProto.focus = safe(function (opts) {
        if (!internal && settings.enabled && !(opts && opts.preventScroll) && guardedAncestorHolding(this)) {
          return native.focus.call(this, Object.assign({}, opts, { preventScroll: true }));
        }
        return native.focus.apply(this, arguments);
      }, native.focus);
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Shortcuts
  // ---------------------------------------------------------------------------
  function handleShortcut(e) {
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.repeat) return false;
    if (e.code === 'KeyS') {
      toggleEnabled();
    } else if (e.code === 'KeyB') {
      setSetting('showBadge', !settings.showBadge);
      notice(settings.showBadge ? 'Scroll Guard button shown.' : 'Scroll Guard button hidden. Alt+Shift+B brings it back.', { force: true });
    } else {
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  function toggleEnabled() {
    setSetting('enabled', !settings.enabled);
    if (settings.enabled) {
      // Take the current position as the starting point.
      for (const s of live) {
        s.armed = computeArmed(s);
        recordAnchors(s);
      }
    }
    notice(settings.enabled ? 'Scroll Guard on. Messenger cannot move the chat while you read.' : "Scroll Guard off. Messenger's normal scrolling is back.", { force: true });
    ui.refresh();
  }

  function notice(text, opts) {
    opts = opts || {};
    if (!opts.force && !settings.notices) return;
    ui.toast(text, opts);
  }

  // ---------------------------------------------------------------------------
  // UI: a small draggable shield badge + menu + toast, isolated in shadow DOM.
  // Built with createElement only (no innerHTML: Facebook uses Trusted Types).
  // ---------------------------------------------------------------------------
  const ui = (() => {
    let host = null;
    let root = null;
    let badge = null;
    let menu = null;
    let toastEl = null;
    let toastTimer = 0;
    let pulseTimer = 0;
    let lastKey = '';

    const SVGNS = 'http://www.w3.org/2000/svg';
    const ICONS = {
      shield: 'M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z',
      check: 'm8.5 12.5 2.5 2.5 4.5-5',
      slash: 'M4 4l16 16',
    };

    const CSS_TEXT = `
:host { all: initial; }
* { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
:host {
  --bg: #ffffff; --fg: #050505; --muted: #65676b; --ring: rgba(0,0,0,.12);
  --accent: #0866ff; --accent-fg: #ffffff; --panel: #ffffff; --hover: rgba(0,0,0,.05);
  --shadow: 0 6px 24px rgba(0,0,0,.18), 0 0 0 1px rgba(0,0,0,.08);
}
:host([data-theme="dark"]) {
  --bg: #3a3b3c; --fg: #e4e6eb; --muted: #b0b3b8; --ring: rgba(255,255,255,.14);
  --panel: #242526; --hover: rgba(255,255,255,.08);
  --shadow: 0 6px 24px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.1);
}
.badge {
  position: fixed; left: 12px; bottom: 12px; z-index: 2147483000;
  width: 34px; height: 34px; padding: 0; margin: 0; border: 0; border-radius: 50%;
  display: grid; place-items: center; cursor: pointer; touch-action: none; user-select: none;
  background: var(--bg); color: var(--accent);
  box-shadow: 0 2px 8px rgba(0,0,0,.16), 0 0 0 1px var(--ring);
  opacity: .6; transition: opacity .15s ease, transform .15s ease, background-color .2s ease, color .2s ease;
}
.badge:hover, .badge:focus-visible, .badge.open { opacity: 1; }
.badge:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.badge:active { transform: scale(.94); }
.badge.dragging { cursor: grabbing; opacity: 1; transition: none; }
.badge[data-status="off"] { color: var(--muted); }
.badge[data-status="holding"] { background: var(--accent); color: var(--accent-fg); opacity: .82; }
.badge[hidden] { display: none; }
.badge svg { width: 20px; height: 20px; display: block; pointer-events: none; }
.badge.pulse { animation: msg-pulse .7s ease-out; }
@keyframes msg-pulse {
  0% { box-shadow: 0 0 0 0 rgba(8,102,255,.55), 0 0 0 1px var(--ring); opacity: 1; }
  100% { box-shadow: 0 0 0 16px rgba(8,102,255,0), 0 0 0 1px var(--ring); }
}
.menu {
  position: fixed; z-index: 2147483003; width: 300px; max-width: calc(100vw - 16px); padding: 6px;
  background: var(--panel); color: var(--fg); border-radius: 10px; box-shadow: var(--shadow);
  font-size: 13.5px; line-height: 1.3;
}
.menu[hidden] { display: none; }
.menu h2 { margin: 4px 8px 6px; font-size: 13px; font-weight: 700; display: flex; justify-content: space-between; gap: 8px; }
.menu h2 small { font-weight: 500; color: var(--muted); }
.item {
  display: flex; width: 100%; align-items: center; gap: 10px; padding: 8px; margin: 0;
  border: 0; border-radius: 6px; background: transparent; color: inherit; font-size: inherit; text-align: left; cursor: pointer;
}
.item:hover, .item:focus-visible { background: var(--hover); outline: none; }
.item[disabled] { opacity: .45; cursor: default; background: transparent; }
.item .label { flex: 1; min-width: 0; }
.item kbd { flex: none; white-space: nowrap; font: 11px/1 ui-monospace, monospace; color: var(--muted); }
.switch { width: 30px; height: 18px; border-radius: 9px; background: var(--ring); position: relative; flex: none; transition: background .15s; }
.switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.3); transition: transform .15s; }
.item[aria-checked="true"] .switch { background: var(--accent); }
.item[aria-checked="true"] .switch::after { transform: translateX(12px); }
.sep { height: 1px; margin: 6px 4px; background: var(--ring); }
.foot { padding: 6px 8px 4px; color: var(--muted); font-size: 11.5px; }
.toast {
  position: fixed; z-index: 2147483002; left: 50%; bottom: 96px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 12px; max-width: min(520px, calc(100vw - 24px));
  padding: 10px 12px 10px 14px; border-radius: 10px; background: #1c1e21; color: #fff;
  box-shadow: 0 6px 24px rgba(0,0,0,.3); font-size: 13.5px; line-height: 1.35;
  animation: msg-in .18s ease-out;
}
.toast[hidden] { display: none; }
.toast button {
  flex: none; border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer; font-size: 13px; font-weight: 600;
  background: rgba(255,255,255,.14); color: #fff;
}
.toast button:hover { background: rgba(255,255,255,.24); }
.toast button.close { background: transparent; padding: 4px 6px; opacity: .7; }
@keyframes msg-in { from { opacity: 0; transform: translate(-50%, 6px); } to { opacity: 1; transform: translate(-50%, 0); } }
@media (prefers-reduced-motion: reduce) { .badge, .toast, .switch, .switch::after { animation: none !important; transition: none !important; } }
`;

    function h(tag, props, children) {
      const el = document.createElement(tag);
      for (const k in props || {}) {
        const v = props[k];
        if (k === 'text') el.textContent = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
      }
      for (const c of children || []) if (c) el.appendChild(c);
      return el;
    }
    function icon(paths, filled) {
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      paths.forEach((d, i) => {
        const p = document.createElementNS(SVGNS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('fill', i === 0 && filled ? 'currentColor' : 'none');
        p.setAttribute('stroke', 'currentColor');
        if (i > 0 && filled) p.style.stroke = 'var(--accent)'; // check mark cut out of the filled shield
        p.setAttribute('stroke-width', '2');
        p.setAttribute('stroke-linecap', 'round');
        p.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(p);
      });
      return svg;
    }

    function mount() {
      if (host || !document.documentElement) return;
      host = document.createElement('messenger-scroll-guard');
      host.setAttribute('style', 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483000;');
      root = host.attachShadow({ mode: 'open' });
      let styled = false;
      try {
        if ('adoptedStyleSheets' in root && W.CSSStyleSheet && 'replaceSync' in W.CSSStyleSheet.prototype) {
          const sheet = new W.CSSStyleSheet();
          sheet.replaceSync(CSS_TEXT);
          root.adoptedStyleSheets = [sheet];
          styled = true;
        }
      } catch (_) {
        styled = false;
      }
      if (!styled) root.appendChild(h('style', { text: CSS_TEXT }));

      badge = h('button', { class: 'badge', type: 'button', 'aria-haspopup': 'menu' });
      menu = h('div', { class: 'menu', role: 'menu', hidden: true, 'aria-label': NAME });
      toastEl = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite', hidden: true });
      root.append(badge, menu, toastEl);
      document.documentElement.appendChild(host);

      wireBadge();
      W.addEventListener('resize', placeBadge);
      document.addEventListener(
        'pointerdown',
        (e) => {
          if (!menu.hidden && !isOwnUi(e)) closeMenu();
        },
        true
      );
      placeBadge();
      refresh(true);
    }

    function theme() {
      const cl = document.documentElement.classList;
      if (cl.contains('__fb-dark-mode')) return 'dark';
      if (cl.contains('__fb-light-mode')) return 'light';
      return W.matchMedia && W.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    function status() {
      if (!settings.enabled) return 'off';
      for (const s of live) {
        if (s.el.isConnected && s.armed && !s.settleUntil && (s.kind === 'conversation' || settings.protectChatList)) return 'holding';
      }
      return 'on';
    }

    function relevant() {
      if (isMessagesPage()) return true;
      for (const s of live) if (s.kind === 'conversation' && s.el.isConnected) return true;
      return false;
    }

    function refresh(force) {
      if (!host) return;
      if (!host.isConnected) document.documentElement.appendChild(host); // something removed us
      const st = status();
      const show = settings.showBadge && relevant();
      const th = theme();
      const key = st + '|' + show + '|' + th;
      if (key === lastKey && !force) return;
      lastKey = key;
      host.setAttribute('data-theme', th);
      badge.hidden = !show;
      if (!show) closeMenu();
      badge.setAttribute('data-status', st);
      badge.setAttribute('aria-pressed', String(settings.enabled));
      const label = {
        off: NAME + ': off. Click to turn on. Right-click for options.',
        on: NAME + ': on. Holds your place once you scroll up. Right-click for options.',
        holding: NAME + ': holding your place. Click to turn off. Right-click for options.',
      }[st];
      badge.setAttribute('aria-label', label);
      badge.title = label;
      badge.textContent = '';
      badge.appendChild(st === 'off' ? icon([ICONS.shield, ICONS.slash]) : st === 'holding' ? icon([ICONS.shield, ICONS.check], true) : icon([ICONS.shield, ICONS.check]));
      if (!menu.hidden) buildMenu();
    }

    function pulse() {
      if (!badge || badge.hidden) return;
      badge.classList.remove('pulse');
      void badge.offsetWidth; // restart the animation
      badge.classList.add('pulse');
      clearTimeout(pulseTimer);
      pulseTimer = setTimeout(() => badge.classList.remove('pulse'), 800);
    }

    function toast(text, opts) {
      if (!host) mount();
      if (!toastEl) return;
      opts = opts || {};
      clearTimeout(toastTimer);
      toastEl.textContent = '';
      toastEl.appendChild(h('span', { text }));
      if (opts.action) {
        toastEl.appendChild(
          h('button', {
            type: 'button',
            text: opts.action,
            onclick: () => {
              hideToast();
              opts.onAction();
            },
          })
        );
      }
      toastEl.appendChild(h('button', { type: 'button', class: 'close', 'aria-label': 'Dismiss', text: '✕', onclick: hideToast }));
      toastEl.hidden = false;
      const duration = opts.duration === undefined ? (opts.action ? 7000 : 3200) : opts.duration;
      if (duration > 0) toastTimer = setTimeout(hideToast, duration);
    }
    function hideToast() {
      clearTimeout(toastTimer);
      if (toastEl) toastEl.hidden = true;
    }

    // --- badge: click = toggle, drag = move, right-click / long-press = menu
    function wireBadge() {
      let start = null;
      let dragging = false;
      let longPress = 0;
      badge.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = badge.getBoundingClientRect();
        start = { x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
        dragging = false;
        clearTimeout(longPress);
        try {
          badge.setPointerCapture(e.pointerId); // keep receiving moves even when the pointer outruns the badge
        } catch (_) {
          /* ignore */
        }
        if (e.pointerType === 'touch') {
          longPress = setTimeout(() => {
            start = null;
            openMenu();
          }, 550);
        }
      });
      badge.addEventListener('pointermove', (e) => {
        if (!start || e.pointerId !== start.id) return;
        if (!dragging && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
        if (!dragging) {
          dragging = true;
          clearTimeout(longPress);
          closeMenu();
          badge.classList.add('dragging');
        }
        setBadgePos(e.clientX - start.dx, e.clientY - start.dy);
      });
      const end = (e) => {
        clearTimeout(longPress);
        if (!start) return;
        if (dragging) {
          const r = badge.getBoundingClientRect();
          setSetting('badgePos', { left: Math.round(r.left), top: Math.round(r.top) });
          badge.classList.remove('dragging');
          badge.addEventListener('click', swallow, { capture: true, once: true });
        }
        start = null;
        if (e.type === 'pointercancel') dragging = false;
      };
      const swallow = (e) => {
        e.stopImmediatePropagation();
        e.preventDefault();
        dragging = false;
      };
      // Without this, Chrome may start a native drag of whatever link sits
      // under the badge and cancel our pointer stream mid-drag.
      badge.addEventListener('mousedown', (e) => e.preventDefault());
      badge.addEventListener('pointerup', end);
      badge.addEventListener('pointercancel', end);
      badge.addEventListener('click', (e) => {
        if (e.shiftKey) {
          openMenu();
          return;
        }
        closeMenu();
        toggleEnabled();
      });
      badge.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (menu.hidden) openMenu();
        else closeMenu();
      });
      badge.addEventListener('keydown', (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10') || e.key === 'ArrowUp') {
          e.preventDefault();
          openMenu(true);
        }
      });
      W.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape' || menu.hidden) return;
          const hadFocus = root.activeElement != null;
          closeMenu();
          e.stopPropagation();
          if (hadFocus) badge.focus();
        },
        true
      );
    }

    function setBadgePos(left, top) {
      const size = 34;
      const l = Math.min(Math.max(4, left), W.innerWidth - size - 4);
      const t = Math.min(Math.max(4, top), W.innerHeight - size - 4);
      badge.style.left = l + 'px';
      badge.style.top = t + 'px';
      badge.style.bottom = 'auto';
    }
    function placeBadge() {
      if (!badge) return;
      if (settings.badgePos) setBadgePos(settings.badgePos.left, settings.badgePos.top);
      else {
        badge.style.left = '';
        badge.style.top = '';
        badge.style.bottom = '';
      }
      if (!menu.hidden) positionMenu();
    }

    function menuItem(label, opts) {
      const attrs = { class: 'item', type: 'button', role: opts.checked === undefined ? 'menuitem' : 'menuitemcheckbox', onclick: opts.onClick };
      if (opts.checked !== undefined) attrs['aria-checked'] = String(!!opts.checked);
      if (opts.disabled) attrs.disabled = true;
      return h('button', attrs, [
        h('span', { class: 'label', text: label }),
        opts.kbd ? h('kbd', { text: opts.kbd }) : null,
        opts.checked !== undefined ? h('span', { class: 'switch', 'aria-hidden': 'true' }) : null,
      ]);
    }

    function currentLost() {
      for (const s of live) if (s.lastLost && s.el.isConnected) return s;
      return null;
    }

    function buildMenu() {
      menu.textContent = '';
      const lostState = currentLost();
      const st = status();
      menu.append(
        h('h2', {}, [h('span', { text: 'Scroll Guard' }), h('small', { text: st === 'off' ? 'Off' : st === 'holding' ? 'Holding your place' : 'Ready' })]),
        menuItem('Protect my scroll position', { checked: settings.enabled, kbd: 'Alt+Shift+S', onClick: () => toggleEnabled() }),
        menuItem('Also protect the chat list', { checked: settings.protectChatList, onClick: () => setSetting('protectChatList', !settings.protectChatList) }),
        menuItem('Show notices', { checked: settings.notices, onClick: () => setSetting('notices', !settings.notices) }),
        h('div', { class: 'sep' }),
        menuItem('Find my place', {
          disabled: !lostState,
          onClick: () => {
            closeMenu();
            if (lostState) seek(lostState, lostState.lastLost);
          },
        }),
        menuItem('Reset button position', {
          disabled: !settings.badgePos,
          onClick: () => {
            setSetting('badgePos', null);
            placeBadge();
          },
        }),
        menuItem('Hide this button', {
          kbd: 'Alt+Shift+B',
          onClick: () => {
            closeMenu();
            setSetting('showBadge', false);
            notice('Scroll Guard button hidden. Alt+Shift+B brings it back.', { force: true });
          },
        }),
        h('div', { class: 'sep' }),
        menuItem('Debug logging (console)', { checked: settings.debug, onClick: () => setSetting('debug', !settings.debug) }),
        h('div', { class: 'foot', text: 'v' + VERSION + ' · ' + (engine === 'full' ? 'full protection' : 'fallback mode (correction only)') })
      );
    }

    function positionMenu() {
      const r = badge.getBoundingClientRect();
      const mw = menu.offsetWidth || 260;
      const mh = menu.offsetHeight || 320;
      let left = Math.min(Math.max(8, r.left), W.innerWidth - mw - 8);
      let top = r.top > W.innerHeight / 2 ? r.top - mh - 8 : r.bottom + 8;
      top = Math.min(Math.max(8, top), W.innerHeight - mh - 8);
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';
    }

    function openMenu(focusFirst) {
      buildMenu();
      menu.hidden = false;
      badge.classList.add('open');
      badge.setAttribute('aria-expanded', 'true');
      positionMenu();
      if (focusFirst) {
        const first = menu.querySelector('.item:not([disabled])');
        if (first) first.focus();
      }
    }
    function closeMenu() {
      if (!menu || menu.hidden) return;
      menu.hidden = true;
      badge.classList.remove('open');
      badge.setAttribute('aria-expanded', 'false');
    }

    return { mount, refresh, pulse, toast, hideToast, host: () => host };
  })();

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  function detectEngine(hooked) {
    try {
      if (typeof GM_info !== 'undefined' && GM_info && GM_info.injectInto === 'content') return 'fallback';
    } catch (_) {
      /* GM_info unavailable */
    }
    return hooked ? 'full' : 'fallback';
  }

  let hooked = false;
  try {
    hooked = installHooks();
  } catch (err) {
    log('could not install hooks; running in correction-only mode', err);
  }
  engine = detectEngine(hooked);

  try {
    hookHistory();
  } catch (err) {
    log('history hook failed', err);
  }

  const cap = { capture: true, passive: true };
  W.addEventListener('wheel', onWheel, cap);
  W.addEventListener('touchstart', onTouchStart, cap);
  W.addEventListener('touchend', onTouchEnd, cap);
  W.addEventListener('touchcancel', onTouchEnd, cap);
  W.addEventListener('pointerdown', onPointerDown, cap);
  W.addEventListener('pointerup', onPointerUp, cap);
  W.addEventListener('pointercancel', onPointerUp, cap);
  W.addEventListener('click', onClick, cap);
  W.addEventListener('keydown', onKeyDown, true);
  W.addEventListener('blur', () => {
    intent.pointerDown = false;
    intent.touching = false;
  });
  document.addEventListener('scroll', onScroll, cap);
  document.addEventListener(
    'focusin',
    (e) => {
      // Clicking into a reply box is a good moment to find the chat above it.
      if (isEditable(e.target)) setTimeout(discover, 0);
    },
    true
  );
  W.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY) return;
    Object.assign(settings, loadSettings());
    ui.refresh(true);
  });

  function tick() {
    if (document.hidden) return;
    try {
      checkNavigation();
      prune();
      discover();
      ui.refresh();
    } catch (err) {
      log('tick failed', err);
    }
  }

  function boot() {
    ui.mount();
    tick();
    setInterval(tick, CFG.tickMs);
    log('v' + VERSION + ' ready (' + engine + ')');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  // Small public surface for troubleshooting from the console.
  Object.defineProperty(W, '__messengerScrollGuard', {
    configurable: false,
    enumerable: false,
    value: Object.freeze({
      version: VERSION,
      get engine() {
        return engine;
      },
      get settings() {
        return Object.assign({}, settings);
      },
      setEnabled(on) {
        if (!!on !== settings.enabled) toggleEnabled();
      },
      status() {
        return Array.from(live, (s) => ({
          kind: s.kind,
          armed: s.armed,
          holding: isHolding(s),
          settling: !!s.settleUntil,
          distanceFromLatest: Math.round(distanceFromHome(s)),
          anchors: s.anchors.length,
          blocked: s.blocked,
          element: s.el,
        }));
      },
    }),
  });
})();
