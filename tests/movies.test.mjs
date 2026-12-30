import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { movieImports } from '../web/movies.js';

// Independent FFmpeg references. For each frame hash the 640x480 pal8 indices
// followed by 256 RGB triples (6 bits/channel). Mix unsigned 8-bit audio
// tracks as centered, unscaled mono float32 samples with zero-padded tails.
const references = {
  CLOSING5: ['5994be0d2f4005e60644328d48c293b1d71a9081b6f48118cc409ef53c6b5e36',
    '3266165123cac380ea3b81f601ccc5fd6a5823de7bd1b331e2dacb4338f57997'],
  OPENING5: ['18c097bea4b5e98b93a1e6901a87989c820c186f32c60e837c29ee4d9e9b4c84',
    '2be087447d05654e935321aa5f8f09dbdcbd3dfbc0bbc2c38401e92700db89ba'],
  PARACHUT: ['749b30fd3540175f055b8185d47a8e2bdf0b73cde71c0f5534b869777c328967',
    '9c6641fe7359a8cc8a4f6a1589986cb93e1a51e59093b6683eadeeb014aa6b98'],
  PARANOPZ: ['b550ab8228ea059a2381bea83f4b5c8d482c8eb2ef969ef2e771b0299a26d11b',
    '32e4a4e1722e64359228512521def90a9a338ce26f0eace91d873f5ecf421605'],
  SPLASH: ['c3999a770109b735c9a245f47920a58285f28bc6a29ed3cbec9cd8a058f5ede6',
    '744dc6715bd79c14706de2e4050a46d0588bbe0fc71953e90f21537a9e57161d'],
};

for (const [name, [video, sound]] of Object.entries(references)) {
  const file = new URL(`../web/game/${name}.SMK`, import.meta.url);
  test(`${name} decodes every movie frame and audio track`, { skip: !existsSync(file) }, () => {
    const u8 = new Uint8Array(4096 + 640 * 480);
    const dv = new DataView(u8.buffer);
    const data = readFileSync(file);
    let time = 0;
    const node = {
      connect() {}, disconnect() {},
      start() { this.playing = true; },
      stop() { this.playing = false; },
    };
    const host = {
      u8, dv, files: new Map([[name + '.SMK', data]]),
      str: () => 'D:\\DATA\\' + name + '.smk',
      alloc: () => 128, free: p => assert.equal(p, 128), now: () => time,
      audioContext: {
        createBuffer(ch, length, rate) {
          assert.deepEqual([ch, rate], [1, 22050]);
          const pcm = new Float32Array(length);
          return { getChannelData: () => pcm };
        },
        createBufferSource: () => node,
      },
    };
    const api = movieImports(host);
    const call = (n, ...args) => {
      const fn = api['smackw32.DLL#' + n];
      assert.equal(fn.length, args.length);
      return fn(...args);
    };
    const p = call(14, 0, 0xfe000, -1);
    assert.equal(dv.getUint32(p + 12, true), data.readUInt32LE(12));
    const hash = createHash('sha256');
    call(23, p, 0, 0, 640, 480, 4096, 0);
    for (let i = 0; i < data.readUInt32LE(12); i++) {
      if (i) {
        call(21, p);
        assert.equal(call(32, p), 1);
        assert.ok(host.yield);
        time = Math.ceil(-data.readInt32LE(16) * i / 100);
        assert.equal(call(32, p), 0);
      }
      assert.equal(dv.getUint32(p + 0x374, true), i);
      call(19, p);
      assert.equal(call(28, p, 0), 1);
      assert.equal(call(28, p, 0), 0);
      hash.update(u8.subarray(4096));
      hash.update(u8.subarray(p + 0x6c, p + 0x36c));
    }
    assert.equal(hash.digest('hex'), video);
    assert.equal(createHash('sha256').update(node.buffer.getChannelData(0)).digest('hex'), sound);
    assert.ok(node.playing);
    call(18, p);
    assert.ok(!node.playing);
  });
}
