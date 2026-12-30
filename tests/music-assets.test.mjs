import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decodeMusic } from '../web/music-assets.js';

const directory=new URL('../web/game/',import.meta.url);
const metadata=JSON.parse(readFileSync(new URL('music/index.json',directory)));

test('music decode preserves the original WAV header, sample offsets and padded tail',async()=>{
  const original=readFileSync(new URL('789.WAV',directory));
  const track=metadata['789.WAV'];
  const bytes=Uint8Array.from(readFileSync(new URL(track.file,directory)));
  class Decoder {
    constructor(channels,frames,rate) {
      assert.deepEqual([channels,frames,rate],[1,track.frames,22050]);
    }
    async decodeAudioData(buffer) {
      assert.deepEqual(new Uint8Array(buffer),bytes);
      const samples=new Float32Array(track.frames);
      samples.set([-1,0,0.5,1]);
      return {numberOfChannels:1,sampleRate:22050,getChannelData:()=>samples};
    }
  }
  const decoded=await decodeMusic(track,original.length,async()=>bytes,Decoder);
  assert.equal(decoded.length,original.length);
  assert.deepEqual(decoded.slice(0,44),new Uint8Array(original.subarray(0,44)));
  assert.deepEqual(decoded.slice(44,48),Uint8Array.of(0,128,192,255));
  assert.deepEqual(decoded.slice(44+track.frames),new Uint8Array(original.subarray(44+track.frames)));
});

test('unsupported or non-gapless music decoding falls back to the original chunks',async t=>{
  const track=metadata['789.WAV'];
  let calls=0;
  const download=async()=>{calls++;return new Uint8Array(16);};
  const length=44+track.frames+12;
  assert.equal(await decodeMusic(track,length,download,null),null);
  assert.equal(calls,0);
  t.mock.method(console,'warn',()=>{});
  class Decoder {
    async decodeAudioData() {
      return {numberOfChannels:1,sampleRate:track.rate,getChannelData:()=>new Float32Array(track.frames+576)};
    }
  }
  assert.equal(await decodeMusic(track,length,download,Decoder),null);
  assert.equal(calls,1);
});
