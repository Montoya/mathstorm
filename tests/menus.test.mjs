import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { menuImports } from '../web/menus.js';
import { menuDocument, mockFullscreen } from './menu-dom.mjs';

const image = new URL('../web/game/image.bin', import.meta.url);

function loadMenu(canvas) {
  const u8 = new Uint8Array(0x500000), dv = new DataView(u8.buffer);
  u8.set(readFileSync(image), 0x400000);
  const { resources } = JSON.parse(readFileSync(new URL('manifest.json', image)));
  const posted = [];
  const host = {
    canvas, dv, resource: (type, id) => resources[type + '/' + id], str: () => '&Sign-In',
    post: (...args) => posted.push(args),
  };
  const m = menuImports(host);
  const menu = m.LoadMenuA(1, 102);
  m.SetMenu(1, menu);
  assert.deepEqual(posted.shift(), [5, 2, (480 << 16) | 640]);
  return {host, dv, m, menu, posted};
}

test('TMS menu flags, help topic and accelerator table follow the Windows resources', {
  skip: !existsSync(image),
}, () => {
  const {host, dv, m, menu, posted} = loadMenu();
  const table = m.LoadAcceleratorsA(1, 103);
  assert.equal(m.EnableMenuItem(menu, 2, 0x401), 0); // Customization
  assert.equal(m.EnableMenuItem(menu, 2, 0x400), 1);
  for (const id of [4, 5, 10, 37]) {
    assert.equal(m.CheckMenuItem(menu, id, 0), 8);
    assert.equal(m.CheckMenuItem(menu, id, 8), 0);
  }
  assert.equal(m.ModifyMenuA(menu, 20, 0, 20, 32), 1);
  function key(vk, modifiers = {}) {
    host.modifiers = modifiers;
    dv.setUint32(36, modifiers.alt ? 0x104 : 0x100, true);
    dv.setUint32(40, vk, true);
    return m.TranslateAcceleratorA(1, table, 32);
  }
  assert.equal(key(83), 0);
  assert.equal(key(86, { ctrl: true, shift: true }), 0);
  assert.equal(m.EnableMenuItem(menu, 0, 0x401), 0); // File is disabled during the intro
  assert.equal(key(113), 1);
  assert.deepEqual(posted, []);
  assert.equal(m.EnableMenuItem(menu, 0, 0x400), 1);
  assert.equal(m.EnableMenuItem(menu, 2, 1), 0); // File > Start New Player...
  assert.equal(key(113), 1);
  assert.deepEqual(posted, []);
  assert.equal(m.EnableMenuItem(menu, 2, 0), 1);
  assert.equal(key(113), 1);
  assert.equal(key(115, { alt: true }), 1);
  assert.equal(key(83, { ctrl: true }), 1);
  assert.equal(key(86, { ctrl: true }), 1);
  assert.deepEqual(posted, [2, 3, 4, 5].map(id => [0x111, 0x10000 | id, 0]));
  assert.equal(m.DestroyMenu(menu), 1);
});

function browserMenu(t, {supported = true, denied = false} = {}) {
  const { doc, stage, canvas, press, choose } = menuDocument();
  doc.querySelector = () => null;
  const change = mockFullscreen(doc, stage, {supported, denied});
  const previous = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  t.after(() => {
    if (previous) globalThis.ResizeObserver = previous;
    else delete globalThis.ResizeObserver;
  });
  const { host, m, posted } = loadMenu(canvas);
  t.after(() => host.closeMenus());
  function openView() {
    const bar = stage.find(el => el.role === 'menubar');
    press(bar.children.find(el => el.dataset.mnemonic === 'v'));
    const popup = bar.find(el => el.role === 'menu');
    assert.equal(popup.children.length, 1);
    return popup.children[0];
  }
  return {doc, canvas, host, m, posted, change, openView, press, choose};
}

test('View enters fullscreen, Escape exits and the game receives no menu command', t => {
  const { doc, canvas, host, m, posted, openView, press, change } = browserMenu(t);
  const enter = openView();
  const label = item => item.children[0].children[0].textContent + item.children[0].textContent;
  assert.equal(label(enter), 'Enter Fullscreen');
  press(enter);
  assert.equal(doc.fullscreenElement, doc.documentElement);
  assert.equal(doc.activeElement, canvas);
  assert.equal(host.menuOpen, false);

  // A native redraw must keep one working View menu and the live browser state.
  m.DrawMenuBar(1);
  const exit = openView();
  assert.equal(label(exit), 'Exit Fullscreen');
  press(exit);
  assert.equal(doc.fullscreenElement, null);
  doc.dispatch('keydown', {key: 'v', altKey: true});
  doc.dispatch('keydown', {key: 'Enter'});
  assert.equal(doc.fullscreenElement, doc.documentElement);
  const escape = doc.dispatch('keydown', {key: 'Escape'});
  assert.ok(escape.stopped, 'Escape must not reach the game');
  assert.ok(doc.dispatch('keydown', {key: 'Escape', repeat: true}).stopped);
  assert.ok(doc.dispatch('keyup', {key: 'Escape'}).stopped);
  assert.ok(!doc.dispatch('keydown', {key: 'Escape'}).stopped, 'normal Escape returns to game');
  assert.equal(doc.fullscreenElement, null);
  assert.equal(host.menuOpen, false);
  assert.deepEqual(posted, []);

  // Browsers can also leave fullscreen without delivering a key event.
  change(doc.documentElement);
  openView();
  change(null);
  assert.equal(host.menuOpen, false);
  assert.equal(label(openView()), 'Enter Fullscreen');
  doc.dispatch('keydown', {key: 'Escape'});
  assert.equal(host.menuOpen, false);
});

test('an unavailable fullscreen API disables the View command', t => {
  const {openView} = browserMenu(t, {supported: false});
  assert.equal(openView().disabled, true);
});

test('a denied fullscreen request leaves the game and menus usable', async t => {
  const {doc, host, posted, openView, press, choose} = browserMenu(t, {denied: true});
  t.mock.method(console, 'warn', () => {});
  press(openView());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.menuOpen, false);
  assert.equal(doc.fullscreenElement, null);
  choose('f', 'x');
  assert.deepEqual(posted, [[0x111, 3, 0]]);
});
