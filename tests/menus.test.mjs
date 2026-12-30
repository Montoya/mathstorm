import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { menuImports } from '../web/menus.js';

const image = new URL('../web/game/image.bin', import.meta.url);

test('TMS menu flags, help topic and accelerator table follow the Windows resources', {
  skip: !existsSync(image),
}, () => {
  const u8 = new Uint8Array(0x500000), dv = new DataView(u8.buffer);
  u8.set(readFileSync(image), 0x400000);
  const { resources } = JSON.parse(readFileSync(new URL('manifest.json', image)));
  const posted = [];
  const host = {
    dv, resource: (type, id) => resources[type + '/' + id], str: () => '&Sign-In',
    post: (...args) => posted.push(args),
  };
  const m = menuImports(host);
  const menu = m.LoadMenuA(1, 102);
  const table = m.LoadAcceleratorsA(1, 103);
  m.SetMenu(1, menu);
  assert.deepEqual(posted.shift(), [5, 2, (480 << 16) | 640]);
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

