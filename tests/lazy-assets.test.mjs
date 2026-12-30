import assert from 'node:assert/strict';
import test from 'node:test';
import { ChunkedFile } from '../web/lazy-assets.js';

test('read-through chunks combine exact ranges, deduplicate and clamp at EOF',async()=>{
  const bytes=Uint8Array.from({length:19},(_,i)=>i);
  const calls=[];
  const file=new ChunkedFile(bytes.length,8,async part=>{
    calls.push(part);
    return bytes.subarray(part*8,(part+1)*8);
  });
  assert.deepEqual(file.subarray(19,30),new Uint8Array());
  const a=file.subarray(6,13), b=file.subarray(10,30);
  assert.deepEqual(await a,bytes.subarray(6,13));
  assert.deepEqual(await b,bytes.subarray(10,30));
  assert.deepEqual(calls,[0,1,2]);
  const cached=file.subarray(3,17);
  assert.ok(cached instanceof Uint8Array);
  assert.deepEqual(cached,bytes.subarray(3,17));
  assert.deepEqual(calls,[0,1,2]);
});

test('failed or truncated chunks can be retried without caching bad bytes',async()=>{
  let tries=0;
  const file=new ChunkedFile(5,8,async()=>{
    if (++tries===1) throw new Error('network failed');
    if (tries===2) return Uint8Array.of(1,2);
    return Uint8Array.of(1,2,3,4,5);
  });
  await assert.rejects(file.subarray(1,4),/network failed/);
  await assert.rejects(file.subarray(1,4),/Incomplete asset chunk/);
  assert.deepEqual(await file.subarray(1,4),Uint8Array.of(2,3,4));
  assert.equal(tries,3);
});

test('a required asset failure stops the translated import without publishing a save',async()=>{
  const { readFileSync } = await import('node:fs');
  const {startGame}=await import('../web/game.js');
  const read=name=>readFileSync(new URL('../web/game/'+name,import.meta.url));
  const manifest=JSON.parse(read('manifest.json'));
  const files=new Map(manifest.files.filter(name=>name!=='SPLASH.SMK').map(name=>[name,read(name)]));
  const game=startGame({manifest,files,image:read('image.bin'),
    loadAsset: name=>name==='SPLASH.SMK' ? Promise.reject(new Error('network failed')) : undefined});
  game.frame(0);
  assert.equal(game.host.assetPending,true);
  assert.equal(game.autosave(),false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.throws(()=>game.frame(0),/network failed/);
  assert.equal(game.autosave(),false);
});
