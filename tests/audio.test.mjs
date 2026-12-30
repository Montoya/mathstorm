import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { audioImports } from '../web/audio.js';

function miles(host) {
  const api = {};
  for (const [name, handler] of Object.entries(audioImports(host))) {
    const [symbol, bytes] = name.split('@');
    assert.equal(handler.length * 4, Number(bytes), name);
    api[symbol.slice(5)] = handler;
  }
  return api;
}

test('sample lifetime, user data, looping and resume use the game clock without a device', () => {
  let time = 0;
  const m = miles({ now: () => time });
  const id = m.allocate_sample_handle(1);
  m.set_sample_user_data(id, 0, 0x1234);
  m.init_sample(id);
  assert.equal(m.sample_user_data(id, 0), 0x1234);
  m.set_sample_address(id, 128, 22050);
  m.set_sample_type(id, 0, 0);
  m.set_sample_playback_rate(id, 22050);
  m.set_sample_loop_count(id, 0);
  m.start_sample(id);
  time = 5250;
  assert.equal(m.sample_status(id), 4);
  m.set_sample_loop_count(id, 1);
  m.stop_sample(id);
  time += 10000;
  assert.equal(m.sample_status(id), 8);
  m.resume_sample(id);
  time += 749;
  assert.equal(m.sample_status(id), 4);
  ++time;
  assert.equal(m.sample_status(id), 2);
  m.release_sample_handle(id);
  assert.equal(m.sample_status(id), 1);
});

test('alternating stream buffers are copied, queued back to back and released in order', () => {
  const starts = [];
  const audioContext = {
    currentTime: 1,
    createBuffer(channels, length, rate) {
      assert.deepEqual([channels, rate], [1, 22050]);
      const pcm = new Float32Array(length);
      return { getChannelData: () => pcm };
    },
    createBufferSource() {
      return {
        connect() {},
        stop() { this.stopped = true; },
        start(time, offset) { starts.push({ time, offset, node: this }); },
      };
    },
  };
  const u8 = new Uint8Array(32768).fill(128);
  u8[0] = 255;
  const m = miles({ u8, audioContext });
  const id = m.allocate_sample_handle(1);
  m.set_sample_playback_rate(id, 22050);
  assert.equal(m.sample_buffer_ready(id), 0);
  m.load_sample_buffer(id, 0, 0, 32768);
  u8[0] = 0;
  assert.equal(m.sample_buffer_ready(id), 1);
  m.load_sample_buffer(id, 1, 0, 32768);
  assert.equal(m.sample_buffer_ready(id), 0xffffffff);
  assert.equal(starts[0].time, 1);
  assert.equal(starts[1].time, 1 + 32768 / 22050);
  assert.ok(starts[0].node.buffer.getChannelData(0)[0] > 0);
  assert.ok(starts[1].node.buffer.getChannelData(0)[0] < 0);
  audioContext.currentTime = starts[1].time;
  assert.equal(m.sample_buffer_ready(id), 0);
  m.release_sample_handle(id);
  assert.ok(starts[1].node.stopped);
});

const resource = new URL('../web/game/TMSSOUND.DAT', import.meta.url);
test('all disc PCM resources play for their declared length', { skip: !existsSync(resource) }, () => {
  const u8 = readFileSync(resource);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let time = 0;
  const m = miles({ u8, dv, now: () => time });
  let count = 0;
  for (let addr = 512; addr < u8.length; addr += 512) {
    if (dv.getUint32(addr) !== 0x52494646) continue;
    const id = m.allocate_file_sample(1, addr, 0);
    assert.ok(id);
    time = 0;
    m.start_sample(id);
    time = dv.getUint32(addr + 40, true) * 1000 / dv.getUint32(addr + 24, true) - 0.01;
    assert.equal(m.sample_status(id), 4);
    time += 0.02;
    assert.equal(m.sample_status(id), 2);
    m.release_sample_handle(id);
    ++count;
  }
  assert.equal(count, 862);
});
