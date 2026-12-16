'use strict';
// End-to-end tests: the userscript runs in Chromium against test/harness.html,
// a stand-in for Messenger that reproduces each way the view gets hijacked.
// Real input (wheel, clicks, typing) is used, so "user intent" detection is
// exercised the same way it is on facebook.com.
//
//   npm test
//   CHROMIUM_PATH=/path/to/chrome npm test   (use an existing Chromium)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer } = require('./serve.cjs');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'messenger-scroll-guard.user.js'), 'utf8');
const STORE_KEY = 'messenger-scroll-guard:settings:v1';
const TOLERANCE = 4; // px

let browser;
let server;
let base;

before(async () => {
  server = await startServer(0);
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

async function open(query, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e));
  if (opts.settings) {
    await page.addInitScript(([key, s]) => localStorage.setItem(key, JSON.stringify(s)), [STORE_KEY, opts.settings]);
  }
  if (opts.noHooks) await page.addInitScript(() => (window.__MSG_SCROLL_GUARD_NO_HOOKS__ = true));
  if (!opts.noScript) await page.addInitScript(SCRIPT);
  await page.goto(`${base}/t/1?${query || ''}`);
  if (opts.noScript) await page.waitForTimeout(600);
  else await waitReady(page);
  page.errors = errors;
  return page;
}

async function waitReady(page) {
  await page.waitForFunction(
    () => {
      const g = window.__messengerScrollGuard;
      return g && g.status().some((s) => s.kind === 'conversation' && !s.settling);
    },
    null,
    { timeout: 10000 }
  );
}

async function wheelOver(page, selector, dy, steps = 1) {
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let k = 0; k < steps; k++) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(40);
  }
}

// Scroll up like a person would, then wait until that input is "old".
async function scrollUp(page, px = 1500) {
  await wheelOver(page, '#scroller', -300, Math.ceil(px / 300));
  await page.waitForTimeout(1200);
}

async function reference(page) {
  const i = await page.evaluate(() => window.harness.centerRow());
  assert.ok(i, 'a message is visible in the middle of the chat');
  return { i, off: await offset(page, i) };
}
const offset = (page, i) => page.evaluate((x) => window.harness.rowOffset(x), i);
const distance = (page) => page.evaluate(() => window.harness.distanceFromBottom());

async function sendReply(page, text = 'Thanks, sounds good!') {
  await page.click('#composer');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1300);
}

async function assertHeld(page, ref, what) {
  const now = await offset(page, ref.i);
  assert.notEqual(now, null, `message ${ref.i} is still on the page (${what})`);
  assert.ok(Math.abs(now - ref.off) <= TOLERANCE, `message ${ref.i} stayed in place (${what}): was ${ref.off}px, now ${now}px`);
}

async function done(page) {
  assert.deepEqual(page.errors.map(String), [], 'no page errors');
  await page.context().close();
}

// ---------------------------------------------------------------------------
// The bug, reproduced
// ---------------------------------------------------------------------------
test('baseline: without the guard, sending a reply jumps to the latest message', async () => {
  const page = await open('mode=scrollTop', { noScript: true });
  await scrollUp(page);
  const ref = await reference(page);
  await sendReply(page);
  assert.ok((await distance(page)) < 5, 'harness jumped to the bottom');
  assert.ok(Math.abs((await offset(page, ref.i)) - ref.off) > 300, 'reference message moved away');
  await done(page);
});

test('baseline: with protection switched off, Messenger behaves normally', async () => {
  const page = await open('mode=scrollTop', { settings: { enabled: false } });
  await scrollUp(page);
  await sendReply(page);
  assert.ok((await distance(page)) < 5);
  await done(page);
});

// ---------------------------------------------------------------------------
// Holding the position against every hijack style
// ---------------------------------------------------------------------------
for (const mode of ['scrollTop', 'smooth', 'intoView', 'focus', 'rerender', 'remount', 'stick', 'all']) {
  test(`holds your place when Messenger uses "${mode}"`, async () => {
    const page = await open(`mode=${mode}`);
    await scrollUp(page);
    const ref = await reference(page);
    await sendReply(page);
    if (mode === 'remount') await page.waitForTimeout(800);
    await assertHeld(page, ref, mode);
    // Replying again (the "one by one" workflow) keeps holding.
    await sendReply(page, 'And another reply');
    await assertHeld(page, ref, mode + ', second reply');
    await done(page);
  });
}

for (const mode of ['scrollTop', 'intoView', 'stick']) {
  test(`column-reverse chat lists are held too ("${mode}")`, async () => {
    const page = await open(`mode=${mode}&reverse=1`);
    await scrollUp(page);
    const ref = await reference(page);
    await sendReply(page);
    await assertHeld(page, ref, 'reverse ' + mode);
    await done(page);
  });
}

for (const mode of ['scrollTop', 'smooth', 'intoView', 'focus', 'stick', 'rerender']) {
  test(`fallback engine (no API hooks) still corrects "${mode}"`, async () => {
    const page = await open(`mode=${mode}`, { noHooks: true });
    assert.equal(await page.evaluate(() => window.__messengerScrollGuard.engine), 'fallback');
    await scrollUp(page);
    const ref = await reference(page);
    await sendReply(page);
    await assertHeld(page, ref, 'fallback ' + mode);
    await done(page);
  });
}

test('incoming messages and older history inserted above do not move the view', async () => {
  for (const query of ['mode=none', 'mode=none&nocomp=1', 'mode=none&reverse=1']) {
    const page = await open(query);
    await scrollUp(page);
    const ref = await reference(page);
    await page.evaluate(() => {
      window.harness.incoming();
      window.harness.incoming();
      window.harness.loadOlder();
    });
    await page.waitForTimeout(400);
    await assertHeld(page, ref, query);
    await done(page);
  }
});

// ---------------------------------------------------------------------------
// Normal Messenger behaviour keeps working
// ---------------------------------------------------------------------------
test('at the latest message, Messenger still follows new messages', async () => {
  const page = await open('mode=scrollTop');
  assert.ok((await distance(page)) < 5);
  await sendReply(page);
  assert.ok((await distance(page)) < 5, 'still at the bottom after sending');
  await page.evaluate(() => window.harness.incoming());
  await page.waitForTimeout(200);
  assert.ok((await distance(page)) < 5, 'still at the bottom after an incoming message');
  await done(page);
});

test('your own wheel scrolling is never blocked or corrected', async () => {
  const page = await open('mode=stick');
  await scrollUp(page);
  const top0 = await page.evaluate(() => window.harness.scroller.scrollTop);
  await wheelOver(page, '#scroller', -400);
  await page.waitForTimeout(300);
  const top1 = await page.evaluate(() => window.harness.scroller.scrollTop);
  assert.ok(Math.abs(top0 - 400 - top1) < 2, `scrolled up by 400px (${top0} → ${top1})`);
  await page.waitForTimeout(1200); // idle: nothing should pull it back
  assert.equal(await page.evaluate(() => window.harness.scroller.scrollTop), top1);
  await wheelOver(page, '#scroller', 300, 20);
  await page.waitForTimeout(300);
  assert.ok((await distance(page)) < 5, 'scrolled all the way down by hand');
  await done(page);
});

test('keyboard scrolling (End) works while holding', async () => {
  const page = await open('mode=scrollTop');
  await scrollUp(page);
  const box = await page.locator('#scroller').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 40);
  await page.waitForTimeout(2700); // let the click's permission window lapse
  await page.keyboard.press('End');
  await page.waitForTimeout(600);
  assert.ok((await distance(page)) < 5);
  await done(page);
});

test('scrolling while the mouse button is held on the chat (scrollbar drag) is never blocked', async () => {
  // Headless Chromium draws no scrollbar, so emulate a drag: hold the button
  // down on the scroller while its position changes.
  const page = await open('mode=stick');
  await scrollUp(page);
  const box = await page.locator('#scroller').boundingBox();
  const before = await page.evaluate(() => window.harness.scroller.scrollTop);
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2);
  await page.mouse.down();
  for (let k = 0; k < 6; k++) {
    await page.evaluate(() => (window.harness.scroller.scrollTop -= 40));
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const after = await page.evaluate(() => window.harness.scroller.scrollTop);
  assert.equal(after, before - 240, `dragged position kept (${before} → ${after})`);
  await done(page);
});

test('the "jump to latest" button still works', async () => {
  const page = await open('mode=scrollTop');
  await scrollUp(page);
  await page.click('#jump');
  await page.waitForTimeout(1500);
  assert.ok((await distance(page)) < 5);
  await done(page);
});

test('clicking a quoted reply still jumps to the original message', async () => {
  const page = await open('mode=scrollTop');
  await scrollUp(page, 900);
  const quote = await page.evaluate(() => {
    const sc = window.harness.scroller.getBoundingClientRect();
    for (const q of document.querySelectorAll('.quote')) {
      const r = q.getBoundingClientRect();
      if (r.top > sc.top + 10 && r.bottom < sc.bottom - 10) return { x: r.left + 10, y: r.top + r.height / 2, target: q.dataset.target };
    }
    return null;
  });
  assert.ok(quote, 'a quoted reply is visible');
  await page.mouse.click(quote.x, quote.y);
  await page.waitForTimeout(1500);
  const off = await offset(page, quote.target);
  const h = await page.evaluate(() => window.harness.scroller.clientHeight);
  assert.ok(off > 0 && off < h, `quoted message ${quote.target} is on screen (offset ${off})`);
  await done(page);
});

test('switching chats opens the new chat at its latest message, then protects it', async () => {
  const page = await open('mode=scrollTop');
  await scrollUp(page);
  await page.click('#inbox a:nth-child(2)');
  await page.waitForTimeout(1000);
  assert.match(page.url(), /\/t\/2/);
  assert.ok((await distance(page)) < 5, 'new chat opened at the bottom');
  await waitReady(page);
  await scrollUp(page);
  const ref = await reference(page);
  await sendReply(page);
  await assertHeld(page, ref, 'after switching chats');
  await done(page);
});

test('the chat list keeps its place when Messenger scrolls it to the top', async () => {
  const page = await open('mode=none');
  await wheelOver(page, '#inbox', 300, 3);
  await page.waitForTimeout(1200);
  const top = await page.evaluate(() => document.getElementById('inbox').scrollTop);
  assert.ok(top > 200);
  await page.evaluate(() => (document.getElementById('inbox').scrollTop = 0));
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.getElementById('inbox').scrollTop), top);
  await done(page);
});

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------
// The guard remembers the messages at 20%, 45% (the one you are reading) and
// 75% of the chat's height. These tests decide exactly which of them survive a
// reload, so the outcome doesn't depend on fonts or line wrapping.
async function prepareReload(page, keepBottomAnchor) {
  return page.evaluate((keepBottom) => {
    const { scroller, list } = window.harness;
    const r = scroller.getBoundingClientRect();
    const rowAt = (f) => document.elementFromPoint(r.left + r.width / 2, r.top + r.height * f).closest('[data-i]');
    const rows = Array.from(list.children);
    const bottom = rows.indexOf(rowAt(0.75));
    const reading = rows.indexOf(rowAt(0.45));
    // After sending there is one extra row; reload keeps the newest __keep rows.
    window.__keep = rows.length + 1 - (keepBottom ? bottom : bottom + 1);
    return { bottom: rows[bottom].dataset.i, reading: rows[reading].dataset.i };
  }, keepBottomAnchor);
}

async function findMyPlace(page, ref) {
  const find = page.locator('messenger-scroll-guard .toast button', { hasText: 'Find my place' });
  await find.waitFor({ timeout: 8000 });
  await page.evaluate(() => (window.__noAutoLoad = false)); // Messenger loads history on request
  await find.click();
  await page.waitForFunction((i) => window.harness.rowOffset(i) !== null, ref.i, { timeout: 15000 });
  await page.waitForTimeout(300);
  await assertHeld(page, ref, 'after Find my place');
}

test('"Find my place" brings you back after Messenger throws the history away', async () => {
  const page = await open('mode=reload');
  await scrollUp(page, 2400);
  const ref = await reference(page);
  await prepareReload(page, false);
  await page.evaluate(() => (window.__noAutoLoad = true));
  await sendReply(page);
  assert.equal(await offset(page, ref.i), null, 'the message you were reading was unloaded');
  await findMyPlace(page, ref);
  await done(page);
});

test('"Find my place" is offered when only the message you were reading was unloaded', async () => {
  const page = await open('mode=reload');
  await scrollUp(page, 2400);
  const ref = await reference(page);
  const rows = await prepareReload(page, true);
  await page.evaluate(() => (window.__noAutoLoad = true));
  await sendReply(page);
  assert.equal(await offset(page, ref.i), null, 'the message you were reading was unloaded');
  const survivor = await offset(page, rows.bottom);
  const height = await page.evaluate(() => window.harness.scroller.clientHeight);
  assert.ok(survivor >= 0 && survivor < height, `the surviving message is still on screen, no jump to the latest (${survivor}px)`);
  await findMyPlace(page, ref);
  await done(page);
});

test('the message you were reading comes back in place by itself when Messenger reloads older history', async () => {
  const page = await open('mode=reload');
  await scrollUp(page, 2400);
  const ref = await reference(page);
  await prepareReload(page, true);
  await sendReply(page);
  await page.waitForFunction((i) => window.harness.rowOffset(i) !== null, ref.i, { timeout: 8000 });
  await page.waitForTimeout(300);
  await assertHeld(page, ref, 'after history reloaded');
  await done(page);
});

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
test('Alt+Shift+S turns protection off and on', async () => {
  const page = await open('mode=scrollTop');
  await page.keyboard.press('Alt+Shift+KeyS');
  assert.equal(await page.evaluate(() => window.__messengerScrollGuard.settings.enabled), false);
  assert.equal(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).enabled, STORE_KEY), false, 'setting persisted');
  await scrollUp(page);
  await sendReply(page);
  assert.ok((await distance(page)) < 5, 'Messenger default behaviour while off');
  await page.keyboard.press('Alt+Shift+KeyS');
  assert.equal(await page.evaluate(() => window.__messengerScrollGuard.settings.enabled), true);
  await done(page);
});

test('the badge toggles protection, opens a menu, and can be dragged', async () => {
  const page = await open('mode=scrollTop');
  const badge = page.locator('messenger-scroll-guard .badge');
  await badge.waitFor();
  assert.equal(await badge.getAttribute('data-status'), 'on');
  await scrollUp(page);
  await page.waitForTimeout(100);
  assert.equal(await badge.getAttribute('data-status'), 'holding');

  await badge.click();
  assert.equal(await badge.getAttribute('data-status'), 'off');
  await badge.click();
  assert.notEqual(await badge.getAttribute('data-status'), 'off');

  await badge.click({ button: 'right' });
  const menu = page.locator('messenger-scroll-guard .menu');
  await menu.waitFor();
  assert.match(await menu.innerText(), /Protect my scroll position/);
  await page.keyboard.press('Escape');
  assert.equal(await menu.isVisible(), false);

  const box = await badge.boundingBox();
  await page.mouse.move(box.x + 17, box.y + 17);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y - 200, { steps: 8 });
  await page.mouse.up();
  const moved = await badge.boundingBox();
  assert.ok(Math.abs(moved.x - (box.x + 283)) < 3 && Math.abs(moved.y - (box.y - 217)) < 3, 'badge followed the drag');
  assert.equal(await page.evaluate(() => window.__messengerScrollGuard.settings.enabled), true, 'drag did not toggle');
  await done(page);
});
