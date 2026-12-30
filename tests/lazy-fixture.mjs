import assert from 'node:assert/strict';
import { ChunkedFile } from '../web/lazy-assets.js';

// Exercise the same deferred file interface against the on-disk originals
// without a network, including actual reads that straddle chunks.
export function lazyFixture(original, chunkSize = 1048576) {
  const files = new Map(), loaded = new Set();
  for (const [name, bytes] of original) {
    if (/\.(DAT|WAV)$/.test(name)) {
      files.set(name,new ChunkedFile(bytes.length,chunkSize,async part=>{
        loaded.add(name+'.part'+part);
        return bytes.subarray(part*chunkSize,(part+1)*chunkSize);
      }));
    }
  }
  async function loadAsset(name) {
    if (!original.has(name)) return undefined;
    const bytes = original.get(name);
    loaded.add(name);
    files.set(name,bytes);
    return bytes;
  }
  return {files,loaded,loadAsset: name=>original.has(name) ? loadAsset(name) : undefined};
}

// The translated frame should resume at the same game time after each
// asynchronous read, even if real wall time elapsed while awaiting it.
export async function resumeFrame(session, time) {
  session.frame(time);
  while (session.host.assetPending) {
    assert.equal(session.autosave(),false,'cannot save during an incomplete native read');
    await new Promise(resolve=>setImmediate(resolve));
    session.frame(time);
  }
  if (session.host.assetError) throw session.host.assetError;
}
