import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { lazyFixture, resumeFrame } from './lazy-fixture.mjs';

const game = new URL('../web/game/', import.meta.url);
const read = name => readFileSync(new URL(name, game));

for (const lazy of [false,true]) {
test('catch an elf, answer 3 + 1, buy nets and a pick, then reload the Store autosave' + (lazy ? ' with deferred assets' : ''), {
  skip: !existsSync(new URL('tms.js', game)),
}, async () => {
  const { startGame } = await import('../web/game.js');
  const manifest = JSON.parse(read('manifest.json'));
  const files = new Map(manifest.files.map(name => [name, read(name)]));
  const local = new Map();
  const storage = {
    getItem: key => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
    removeItem: key => local.delete(key),
  };
  const source=lazy ? lazyFixture(files) : {files};
  const session = () => startGame({ manifest, ...source, image: read('image.bin'), storage });
  let active = session();
  let { host, autosave } = active;
  let tick = 0, held = 0;
  const advance = async to => { while (tick < to) await resumeFrame(active,tick++ * 1000 / 60); };
  async function mouse(time, message, x, y) {
    await advance(time);
    if (message === 0x201) held = 1;
    if (message === 0x202) held = 0;
    host.post(message, held, (y << 16) | x);
  }
  async function click(time, x, y) {
    await mouse(time, 0x200, x, y);
    await mouse(time + 2, 0x201, x, y);
    await mouse(time + 5, 0x202, x, y);
  }
  function pixel(x, y) {
    const i = 4 * (640 * y + x);
    return Buffer.from(host.framebuffer.subarray(i, i + 3)).toString('hex');
  }

  await click(20, 300, 250); // splash
  await click(85, 300, 250); // opening
  await advance(170);
  for (const letter of 'Pat') {
    const vk = letter.toUpperCase().charCodeAt(0);
    host.post(0x100, vk, 1);
    host.queue.at(-1).input = { ch: letter.charCodeAt(0) };
    await advance(tick + 1);
    host.post(0x101, vk, 0xc0000001);
    await advance(tick + 2);
  }
  await click(259, 280, 370); // Start Game
  await click(344, 111, 423); // Continue
  await click(409, 177, 401); // clubhouse door
  await click(514, 110, 420); // Continue
  async function key(code, wait) {
    host.post(0x100, code, 1);
    host.queue.at(-1).input = { ch: code };
    await advance(tick + 2);
    host.post(0x101, code, 0xc0000001);
    await advance(tick + wait);
  }
  async function skate(duration, wait) {
    await mouse(tick, 0x200, 124, 421);
    await mouse(tick + 2, 0x201, 124, 421);
    await mouse(tick + duration, 0x200, 124, 421);
    await mouse(tick + 2, 0x202, 124, 421);
    await advance(tick + wait);
  }
  async function tap(x, y, wait) {
    await click(tick, x, y);
    await advance(tick + wait);
  }
  async function pay(pennies) {
    for (let i = 0; i < pennies; i++) await tap(292, 322, 45);
    await tap(115, 422, 330); // Enter
  }

  // Read the rendered inventory digits, independent of the player record.
  // Each pair of hex digits encodes one 8-pixel row of the game's typeface.
  const glyphs = {
    '3c7ee7c3c7060e1c3870ffff': 2,
    '3c7ee7c3071e1e07c3e77e3c': 3,
    '1c387060fcfee7c3c3e77e3c': 6,
    '3c7ee7c3c3e77f3b03030303': 9,
  };
  function digit(x) {
    let glyph = '';
    for (let y = 453; y < 465; y++) {
      let bits = 0;
      for (let i = 0; i < 8; i++) bits = 2 * bits + Number(pixel(x + i, y) !== '660060');
      glyph += bits.toString(16).padStart(2, '0');
    }
    assert.ok(glyph in glyphs, 'unexpected digit at ' + x + ' on frame ' + tick + ': ' + glyph);
    return glyphs[glyph];
  }
  function inventory() {
    // Money is centered. The extra digit shifts the units three pixels right.
    const tens = pixel(511, 453) !== '660060';
    const cents = tens ? 10 + digit(515) : digit(512);
    return [cents, digit(584), pixel(436, 420)];
  }

  const empty = '660060', pick = 'bf6f27';
  await advance(579);
  assert.deepEqual(inventory(), [9, 3, empty]);
  await skate(150, 10);
  await key(32, 130); // Space casts the net
  assert.deepEqual(inventory(), [9, 2, empty]);
  await key(52, 18); // 4
  await key(13, 430); // Enter
  assert.deepEqual(inventory(), [12, 2, empty]);

  await tap(111, 420, 90); // Continue
  await skate(285, 45);
  await skate(139, 8);
  await tap(175, 400, 150); // enter store
  await tap(113, 423, 110); // dismiss first shop hint
  assert.equal(host.read(0x44eb3c), 0);
  await tap(373, 115, 235); // four nets
  await tap(112, 420, 70); // dismiss payment hint
  await pay(3);
  assert.deepEqual(inventory(), [9, 6, empty]);
  await tap(455, 117, 130); // Tools
  await pay(6);
  assert.deepEqual(inventory(), [3, 6, pick]);

  // Reference recorded before adding autosave. On this same frame, post
  // WM_COMMAND 3 (File > Exit), answer Yes (6), then hash the decoded TLC file.
  assert.equal(tick, 3747);
  assert.equal(autosave(), true);
  const file = Buffer.from(storage.getItem('mathstorm:SAVEGAME.TLC'), 'base64');
  assert.equal(createHash('sha256').update(file).digest('hex'),
    '53a0e7cd978c86fa8752d9e936871e38ee899c3093abacfe77b6adc02553eb19');
  assert.equal(host.read(0x44eb3c), 0); // still shopping after autosave
  // Load the stored file into a fresh game before any room transition
  // can write another save. Also verify the original game can keep playing.
  const reopened = session();
  await tap(541, 116, 155); // Leave the Store
  assert.equal(host.read(0x44eb3c), 14);
  assert.deepEqual(inventory(), [3, 6, pick]);
  assert.ok(!host.exited);

  // Discard the live session without File > Exit. The game resumes on the
  // path outside the Store with the same player, position and inventory.
  active = reopened;
  ({ host, autosave } = active);
  tick = held = 0;
  await click(20, 300, 250);
  await click(85, 300, 250);
  await click(190, 274, 365); // Start Game with the saved player
  await advance(370);
  assert.equal(host.str(host.read(0x448188) + 0x98), 'Pat');
  assert.equal(host.read(0x44eb3c), 14);
  const seeker = host.read(0x4480f8);
  assert.equal(host.read(seeker + 0xd6), 2); // path segment
  assert.equal(host.read(seeker + 0xa6), 367); // horizontal position
  assert.deepEqual(inventory(), [3, 6, pick]);
  if (lazy) {
    assert.ok([...source.loaded].some(name=>name.startsWith('TMSSOUND.DAT.part')));
    assert.ok([...source.loaded].some(name=>name.startsWith('TMSDATA.DAT.part')));
    assert.ok(!source.loaded.has('CLOSING5.SMK'));
  }
});
}
