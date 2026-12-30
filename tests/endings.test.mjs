import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { startGame } from '../web/game.js';
import { lazyFixture, resumeFrame } from './lazy-fixture.mjs';

const read = name => readFileSync(new URL('../web/game/' + name, import.meta.url));
const manifest = JSON.parse(read('manifest.json'));
const files = new Map(manifest.files.map(name => [name, read(name)]));
const image = read('image.bin');

async function session(storage, source) {
  const active=startGame({ manifest, ...source, image, storage });
  const { host, autosave } = active;
  let tick = 0;
  async function advance(to, step = 1) {
    while (tick < to) {
      await resumeFrame(active,tick * 1000 / 60);
      tick += step;
    }
  }
  async function click(time, x, y) {
    const point = (y << 16) | x;
    await advance(time);
    host.post(0x200, 0, point);
    await advance(time + 2);
    host.post(0x201, 1, point);
    await advance(time + 5);
    host.post(0x202, 0, point);
  }
  async function type(text) {
    for (const c of text) {
      const key = c.toUpperCase().charCodeAt(0);
      host.post(0x100, key, 1);
      host.queue.at(-1).input = { ch: c.charCodeAt(0) };
      await advance(tick + 1);
      host.post(0x101, key, 0xc0000001);
      await advance(tick + 2);
    }
  }
  await click(20, 300, 250); // skip splash
  await click(85, 300, 250); // skip intro
  await advance(170);
  assert.equal(host.read(0x44eb3c), 6);
  return { host, advance, click, type, autosave, now: () => tick };
}

// Use a normal saved player and real game loop. Only the climb is simulated.
// The fields here are those used by the Seeker getters at 0x408de4..0x408e8c.
// Queue scene 10 as the castle does at 0x425289 via 0x41263a.
function queueDescent(host, previous, collected, rank) {
  const game = host.read(0x448188);
  const player = host.read(game + 0x2a10);
  assert.equal(player, host.read(0x4480f8));
  assert.equal(host.read(game + 0x2a00), 0xffffffff); // no pending scene
  host.write(player + 0x12a, previous);
  host.write(player + 0x12e, previous + collected);
  host.write(player + 0x132, collected);
  host.write(player + 0x136, rank);
  host.write(0x44eb10, 1);
  host.write(game + 0x2a00, 10);
  host.write(game + 0x2a04, 0);
}

function checkProgress(host, total, rank) {
  const player = host.read(0x4480f8);
  assert.equal(host.read(player + 0x12a), total, 'lifetime total');
  assert.equal(host.read(player + 0x132), 0, 'trip cleared');
  assert.equal(host.read(player + 0x136), rank, 'rank');
}

for (const [movie, previous, collected, rank, newRank] of [
  ['PARANOPZ.SMK', 0, 0, 1, 1],
  ['PARACHUT.SMK', 9, 1, 1, 2],
  ['CLOSING5.SMK', 449, 1, 6, 7],
]) {
  test(movie + ' loads on demand, plays to completion and restores progress', async () => {
    const local = new Map();
    const storage = {
      getItem: key => local.get(key) ?? null,
      setItem: (key, value) => local.set(key, value),
      removeItem: key => local.delete(key),
    };
    const source=lazyFixture(files);
    const { host, type, click, advance, autosave, now } = await session(storage,source);
    await type('Pat');
    await click(259, 280, 370); // Start Game
    await click(344, 111, 423); // Continue
    await click(409, 177, 401); // leave the clubhouse
    await click(514, 110, 420); // Continue
    await advance(600);
    assert.equal(host.read(0x44eb3c), 14);

    assert.equal(source.loaded.has(movie),false);
    const opened = [];
    let decoded = 0;
    host.trace = (name, args) => {
      if (name === 'smackw32.DLL#14') opened.push(host.str(args[0]).split('\\').pop().toUpperCase());
      if (name === 'smackw32.DLL#19') decoded++;
    };
    assert.equal(autosave(), true);
    queueDescent(host, previous, collected, rank);
    assert.equal(autosave(), false, 'a scene switch is pending');
    const game = host.read(0x448188);
    // Run at 30 Hz during the descent, waiting for scene 11's Continue prompt.
    while (now() < 6000 && !(host.read(0x44eb3c) === 11 && host.read(game + 4) === 5)) {
      await advance(now() + 2, 2);
      if (host.read(0x44eb3c) === 10) assert.equal(autosave(), false);
    }
    assert.ok(now() < 6000, 'the return scene never became interactive');
    assert.deepEqual(opened, [movie]);
    assert.ok(source.loaded.has(movie));
    for (const name of ['PARANOPZ.SMK','PARACHUT.SMK','CLOSING5.SMK']) if (name!==movie) assert.ok(!source.loaded.has(name));
    assert.equal(decoded, files.get(movie).readUInt32LE(12), 'Smacker frame count');
    checkProgress(host, previous + collected, newRank);
    assert.equal(autosave(), true);
    const record = Buffer.from(local.get('mathstorm:SAVEGAME.TLC'), 'base64').subarray(8 + 20);
    assert.equal(record.readUInt32LE(9 * 4), previous + collected, 'autosaved total');
    assert.equal(record.readUInt32LE(13 * 4), newRank, 'autosaved rank');
    await click(now() + 100, 111, 423);
    await advance(now() + 120);
    assert.equal(host.read(0x44eb3c), 14);

    host.onDialog = (id, dialog) => {
      assert.equal(dialog.title, 'Exit');
      return 6; // Yes
    };
    host.post(0x111, 3); // File > Exit
    await advance(now() + 90);
    assert.ok(host.exited);
    assert.ok(local.has('mathstorm:SAVEGAME.TLC'));
    const restored = await session(storage,source);
    await restored.click(190, 274, 365); // Start Game with the saved player
    await restored.advance(370);
    assert.equal(restored.host.read(0x44eb3c), 14);
    checkProgress(restored.host, previous + collected, newRank);
  });
}
