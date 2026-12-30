import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const game = new URL('../web/game/', import.meta.url);
const read = name => readFileSync(new URL(name, game));

const skip = !existsSync(new URL('tms.js', game));

async function setup() {
  const { startGame } = await import('../web/game.js');
  const manifest = JSON.parse(read('manifest.json'));
  const files = new Map(manifest.files.map(name => [name, read(name)]));
  const image = read('image.bin');
  const local = new Map(), saves = [];
  const storage = {
    getItem: key => local.get(key) ?? null,
    removeItem: key => local.delete(key),
    setItem(key, value) {
      local.set(key, value);
      if (key === 'mathstorm:SAVEGAME.TLC') saves.push(Buffer.from(value, 'base64'));
    },
  };

  function session() {
    const {host, frame, autosave} = startGame({manifest, files, image, storage});
    let tick = 0;
    function advance(to) {
      while (tick < to) frame(tick++ * 1000 / 60);
    }
    function click(time, x, y) {
      const point = (y << 16) | x;
      advance(time);
      host.post(0x200, 0, point);
      advance(time + 2);
      host.post(0x201, 1, point);
      advance(time + 5);
      host.post(0x202, 0, point);
    }
    function key(vk, ch) {
      host.post(0x100, vk, 1);
      host.queue.at(-1).input = {ch};
      advance(tick + 1);
      host.post(0x101, vk, 0xc0000001);
      advance(tick + 1);
    }
    click(20, 200, 200); // skip the two opening clips
    click(90, 200, 200);
    advance(190);
    function newPlayer(name) {
      click(190, 174, 368); // New Player
      advance(220);
      for (const c of name) key(c.charCodeAt(0), c.charCodeAt(0));
      assert.equal(autosave(), false, 'still at sign-in');
      click(280, 274, 365); // Start Game
      click(435, 114, 421); // Continue after Chirp's first hint
      advance(480);
    }
    return {host, advance, click, key, newPlayer, autosave};
  }
  return {session, saves, storage};
}

test('F2 saves a player, reloading restores the level, Exit updates the same player', {skip}, async () => {
  const {session, saves} = await setup();
  const first = session();
  first.newPlayer('EVAN');

  const commands = [26, 30, 1]; // level 5, remain on this level, Done
  const confirmations = [7, 6]; // decline, then accept
  first.host.onDialog = (id, dialog) => {
    if (id === 104) return commands.shift();
    if (dialog.title === 'Level Changes') return 1;
    assert.equal(dialog.title, 'Start Another Game');
    return confirmations.shift();
  };
  first.host.post(0x111, 11); // Customization > Elf Questions
  first.advance(520);
  assert.deepEqual(commands, []);
  first.key(113); // F2
  assert.equal(saves.length, 0);
  first.key(113);
  first.advance(620);
  assert.deepEqual(confirmations, []);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].length, 8 + 0xa04);
  assert.equal(saves[0].toString('ascii', 0, 4), 'TL&C');
  assert.equal(saves[0].toString('ascii', 8, 13), 'Evan\0');

  const second = session();
  second.click(190, 274, 365); // existing player is selected
  second.advance(340);
  let restored;
  second.host.onDialog = (id, dialog) => {
    if (id === 104) {
      restored = dialog.items.filter(item => item.checked).map(item => item.id);
      return 2; // Cancel
    }
    assert.equal(dialog.title, 'Exit');
    return 6;
  };
  second.host.post(0x111, 11);
  second.advance(410);
  assert.deepEqual(restored, [26, 30]);
  second.host.post(0x111, 3); // File > Exit
  second.advance(490);
  assert.ok(second.host.exited);
  assert.equal(saves.length, 2);
  assert.equal(saves[1].length, saves[0].length);
  assert.deepEqual(saves[1].subarray(0, 13), saves[0].subarray(0, 13));
});

test('autosave preserves the roster and ignores stale tabs', {skip}, async () => {
  const {session, saves} = await setup();
  const first = session();
  first.newPlayer('EVAN');
  assert.equal(first.autosave(), true);
  const original = saves.at(-1).subarray(8);
  assert.equal(original.toString('ascii', 0, 5), 'Evan\0');

  const second = session();
  second.newPlayer('SAM');
  assert.equal(second.autosave(), true);
  function checkPlayers() {
    const file = saves.at(-1);
    assert.equal(file.length, 8 + 2 * 0xa04);
    assert.equal(file.readUInt16LE(4), 2);
    assert.deepEqual(file.subarray(8, 8 + 0xa04), original);
    assert.equal(file.toString('ascii', 8 + 0xa04, 12 + 0xa04), 'Sam\0');
  }
  checkPlayers();
  // Change a live inventory field as a purchase would.
  const money = host => host.read(0x4480f8) + 0xee;
  second.host.write(money(second.host), 17);
  assert.equal(second.autosave(), true);
  checkPlayers();
  assert.equal(saves.at(-1).readUInt32LE(8 + 0xa04 + 20), 17);
  const writes = saves.length;
  first.host.write(money(first.host), 13);
  assert.equal(first.autosave(), false);
  assert.equal(saves.length, writes);
});

test('a failed autosave leaves the last checkpoint intact and can be retried', {skip}, async t => {
  const {session, saves, storage} = await setup();
  const {host, newPlayer, autosave} = session();
  newPlayer('PAT');
  assert.equal(autosave(), true);
  const last = storage.getItem('mathstorm:SAVEGAME.TLC');
  const warnings = t.mock.method(console, 'warn', () => {});
  const savedSetItem = storage.setItem;
  storage.setItem = () => { throw new Error('quota exceeded'); };
  host.write(host.read(0x4480f8) + 0xee, 25);
  assert.equal(autosave(), false);
  assert.equal(warnings.mock.callCount(), 1);
  assert.equal(storage.getItem('mathstorm:SAVEGAME.TLC'), last);
  storage.setItem = savedSetItem;
  assert.equal(autosave(), true);
  assert.equal(saves.at(-1).readUInt32LE(8 + 20), 25);
});
