import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const game = new URL('../web/game/', import.meta.url);
const read = name => readFileSync(new URL(name, game));

test('skate to the Time Igloo, set both clocks and earn two tools', {
  skip: !existsSync(new URL('tms.js', game)),
}, async () => {
  const { startGame } = await import('../web/game.js');
  const manifest = JSON.parse(read('manifest.json'));
  const files = new Map(manifest.files.map(name => [name, read(name)]));
  const { host, frame } = startGame({ manifest, files, image: read('image.bin') });
  let tick = 0, held = 0;
  const advance = to => { while (tick < to) frame(tick++ * 1000 / 60); };
  function mouse(time, message, x, y) {
    advance(time);
    if (message === 0x201) held = 1;
    if (message === 0x202) held = 0;
    host.post(message, held, (y << 16) | x);
  }
  function click(time, x, y) {
    mouse(time, 0x200, x, y);
    mouse(time + 2, 0x201, x, y);
    mouse(time + 5, 0x202, x, y);
  }
  function pixel(x, y) {
    const i = 4 * (640 * y + x);
    return Buffer.from(host.framebuffer.subarray(i, i + 3)).toString('hex');
  }

  click(20, 300, 250); // splash
  click(85, 300, 250); // opening
  advance(170);
  for (const letter of 'Pat') {
    const vk = letter.toUpperCase().charCodeAt(0);
    host.post(0x100, vk, 1);
    host.queue.at(-1).input = { ch: letter.charCodeAt(0) };
    advance(tick + 1);
    host.post(0x101, vk, 0xc0000001);
    advance(tick + 2);
  }
  click(259, 280, 370); // Start Game
  click(344, 111, 423); // Continue
  click(409, 177, 401); // clubhouse door
  click(514, 110, 420); // Continue
  mouse(579, 0x200, 124, 421);
  mouse(581, 0x201, 124, 421); // hold Skate Right across the screen boundary
  mouse(849, 0x200, 124, 421);
  mouse(851, 0x202, 124, 421);
  click(866, 179, 400); // enter Time Igloo
  click(991, 111, 420); // Continue

  // The first task asks for 11:30. Drag the hour hand from 10 to 11,
  // then check the gold handle of the first hammer in the Tools panel.
  advance(1356);
  const tools = () => [pixel(436, 420), pixel(468, 420)];
  const empty = '660060', handle = 'bf6f27', purpleHand = 'a02bcb';
  assert.deepEqual(tools(), [empty, empty]);
  assert.equal(pixel(453, 214), purpleHand);
  mouse(1356, 0x200, 453, 214);
  mouse(1358, 0x201, 453, 214);
  mouse(1364, 0x200, 465, 200);
  mouse(1369, 0x200, 467, 195);
  mouse(1371, 0x202, 467, 195);
  advance(1381);
  assert.equal(pixel(468, 208), purpleHand);
  click(1381, 112, 420); // Enter
  advance(2066);
  assert.deepEqual(tools(), [handle, empty]);

  // For the second task set the digital clock back half an hour to 6:30.
  click(2066, 309, 321);
  click(2101, 61, 296); // click the elf to submit
  advance(2716);
  assert.deepEqual(tools(), [handle, handle]);
  assert.ok(!host.exited);
});

