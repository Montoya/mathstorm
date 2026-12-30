// GAME.CPP, 0x412320..0x4123c1. The engine keeps the player's name and
// some progress in Game::pi, but fills in other fields only at save time.
// Work on a private copy, leaving the active game and its RNG untouched.
const PLAYER_SIZE = 0xa04;
const NAME_SIZE = 20;
const OBJECTS = 0x1c8;
const OBJECT_WORDS = 9;
const MAX_OBJECTS = ((PLAYER_SIZE - NAME_SIZE) / 4 - OBJECTS) / OBJECT_WORDS;

function playerRecord(host, game) {
  const { read, u8 } = host;
  const valid = (p, size) => p > 0 && p + size <= u8.length;
  const room = read(game + 0x2a0c), seeker = read(0x4480f8);
  const sound = read(0x44e210), progress = read(0x448140), objects = read(0x44859c);
  if (!valid(room, 0xa8) || !valid(seeker, 0x25e) || !valid(sound, 12) ||
      !valid(progress, 0x50) || !valid(objects, 0x90)) return null;

  // 0x4137ee writes Game+0x98. The setter at 0x412569 indexes the
  // 636 little-endian data words at Game+0xac, after the name.
  const start = game + 0x98;
  const record = new Uint8Array(u8.subarray(start, start + PLAYER_SIZE));
  const data = new DataView(record.buffer, NAME_SIZE);
  function put(index, value) { data.setUint32(index * 4, value, true); }
  function copy(index, from, words) {
    record.set(u8.subarray(from, from + words * 4), NAME_SIZE + index * 4);
  }

  // 0x412345, 0x405c57. Two six-element customization arrays, player
  // hints, Snowbullies and the three SoundMgr fields.
  copy(25, game + 0x2a64, 12);
  put(20, read(0x450b3c));
  put(24, read(0x450b38));
  copy(21, sound, 3);

  // 0x425405, 0x40898e. Room state, Seeker's inventory, position and
  // progress. 0x429db9 reports -640 for an object without a visible frame.
  put(18, read(room + 0xa4));
  put(19, read(room + 0x8c));
  copy(0, seeker + 0xee, 4);
  copy(4, seeker + 0x122, 2);
  put(6, read(seeker + 0xd6));
  put(7, read(seeker + 0x80) ? read(seeker + 0xa6) : -640);
  put(8, read(seeker + 0x84));
  copy(9, seeker + 0x12a, 3); // previous total, current total, trip count
  put(12, read(seeker + 0x11e));
  put(13, read(seeker + 0x136)); // rank
  put(14, read(seeker + 0x256));
  put(15, read(seeker + 0x14a));
  put(16, read(seeker + 0x146));
  put(17, read(seeker + 0x25a));

  // 0x4329ee, 0x404300, 0x404330. Walk the linked list in its original
  // order. 0x412614 uses nine words per entry. Reject a cycle or overflow
  // instead of publishing a truncated player record.
  const list = read(objects + 0x8c);
  if (list && !valid(list, 4)) return null;
  let count = 0;
  for (let node = list && read(list); node; node = read(node)) {
    if (count >= MAX_OBJECTS || !valid(node, 12)) return null;
    const item = read(node + 8);
    if (!valid(item, 0x10e)) return null;
    const base = OBJECTS + OBJECT_WORDS * count++;
    put(base, read(item + 0x84));
    put(base + 1, read(item + 0x10a));
    put(base + 2, read(item + 0x106));
    put(base + 3, read(0x448060));
    copy(base + 4, item + 0xfa, 2);
    copy(base + 6, item + 0xa6, 2);
    put(base + 8, read(item + 0xd6));
  }
  put(0x1c7, count);
  if (!read(0x4481c4)) {
    copy(0x29, 0x448410, 2);
    copy(0x25, 0x448438, 2);
    copy(0x2b, 0x448420, 2);
  }

  // 0x40c2f4 stores one scalar and entries 1..5 of three arrays.
  put(0x2d, read(progress + 4));
  copy(0x2e, progress + 0xc, 5);
  copy(0x33, progress + 0x24, 5);
  copy(0x38, progress + 0x3c, 5);
  return record;
}

// 0x41399f initializes this header. Bytes 4 and 5 hold the player count.
const EMPTY_SAVE = Uint8Array.of(0x54, 0x4c, 0x26, 0x43, 0, 0, 0xfc, 0x1a);

// Match 0x41366f, updating one slot or appending a newly signed-in player.
// Return the previous file for an unchanged record, or null if unsafe to save.
export function checkpoint(host, previous = EMPTY_SAVE) {
  // Only save between updates. Skip unfinished names, transitions, and the
  // descent movie (scene 10) until the game applies its rewards in scene 11.
  if (host.exited || host.assetPending || host.assetError || !host.yield) return null;
  const game = host.read(0x448188), scene = host.read(0x44eb3c);
  if (!game || game + 0x2a94 > host.u8.length) return null;
  if (!(scene <= 4 || scene === 11 || scene === 14)) return null;
  if (!host.u8[game + 0x98] || host.read(game + 0x2a00) !== 0xffffffff) return null;

  const count = previous[4] | (previous[5] << 8);
  const slot = host.read(game + 0x94);
  const offset = EMPTY_SAVE.length + slot * PLAYER_SIZE;
  if (slot > count || previous.length !== EMPTY_SAVE.length + count * PLAYER_SIZE ||
      EMPTY_SAVE.some((v, i) => i !== 4 && i !== 5 && previous[i] !== v)) return null;

  const record = playerRecord(host, game);
  if (!record) return null;
  if (slot < count) {
    // Never replace a different player, even if the roster was reordered.
    for (let i = 0; i < NAME_SIZE; i++) {
      if (previous[offset + i] !== record[i]) return null;
      if (!record[i]) break;
    }
    if (record.every((v, i) => previous[offset + i] === v)) return previous;
  }

  const next = new Uint8Array(Math.max(previous.length, offset + PLAYER_SIZE));
  next.set(previous);
  if (slot === count) new DataView(next.buffer).setUint16(4, count + 1, true);
  next.set(record, offset);
  return next;
}
