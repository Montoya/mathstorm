import { request } from './assets.js';
import { decodeMusic } from './music-assets.js';

// A ranged, read-only file backed by independently compressed static chunks.
// A cache hit remains synchronous, just like the original file APIs.
export class ChunkedFile {
  constructor(length, size, download) {
    this.length = length;
    this.size = size;
    this.download = download;
    this.chunks = new Map();
    this.pending = new Map();
  }
  part(index) {
    if (this.chunks.has(index)) return this.chunks.get(index);
    if (!Number.isInteger(index) || index < 0 || index * this.size >= this.length) {
      throw new RangeError('Invalid asset chunk ' + index);
    }
    if (!this.pending.has(index)) {
      const task = Promise.resolve().then(() => this.download(index)).then(bytes => {
        if (bytes.length !== Math.min(this.size, this.length-index*this.size)) {
          throw new Error('Incomplete asset chunk ' + index);
        }
        this.chunks.set(index, bytes);
        return bytes;
      }).finally(() => this.pending.delete(index));
      this.pending.set(index, task);
    }
    return this.pending.get(index);
  }
  subarray(start, end) {
    start = Math.min(this.length, Math.max(0, start));
    end = Math.min(this.length, Math.max(start, end));
    if (end === start) return new Uint8Array();
    const first = Math.floor(start/this.size);
    const last = Math.floor((end-1)/this.size);
    const parts = [];
    for (let index=first; index<=last; index++) parts.push(this.part(index));
    const combine = chunks => {
      const offset = start-first*this.size;
      if (chunks.length === 1) return chunks[0].subarray(offset, offset+end-start);
      const result = new Uint8Array(end-start);
      let pos=0;
      for (let i=0; i<chunks.length; i++) {
        const from = i===0 ? offset : 0;
        const bytes = chunks[i].subarray(from,from+result.length-pos);
        result.set(bytes,pos);
        pos+=bytes.length;
      }
      return result;
    };
    return parts.some(part => part?.then) ? Promise.all(parts).then(combine) : combine(parts);
  }
}

export async function prepareAssets(manifest, compressed) {
  const files = new Map(), pending = new Map();
  const known = new Set([...manifest.files,'image.bin']);
  const download = async name => new Uint8Array(await (await request(name)).arrayBuffer());
  const index = compressed ? await (await request('asset-index.json')).json() : null;
  if (index) {
    if (!Number.isSafeInteger(index.chunkSize) || index.chunkSize <= 0) throw new Error('Invalid asset index');
    for (const [name,length] of Object.entries(index.files)) {
      if (!known.has(name) || !Number.isSafeInteger(length) || length<=0) throw new Error('Invalid indexed file '+name);
      // Decode an optimized music stream only if that stream is read.
      // If the browser can't decode it, fall back to exact original chunks.
      const track=index.music?.[name];
      let decoded;
      files.set(name,new ChunkedFile(length,index.chunkSize,async part=>{
        if (track) {
          decoded ??= decodeMusic(track,length,download);
          const bytes=await decoded;
          if (bytes) return bytes.subarray(part*index.chunkSize,(part+1)*index.chunkSize);
        }
        return download(name+'.part'+part);
      }));
    }
  }
  function ensure(name) {
    if (files.has(name)) return files.get(name);
    if (!known.has(name)) return undefined;
    if (!pending.has(name)) {
      const task = download(name).then(bytes => { files.set(name,bytes); return bytes; })
        .finally(()=>pending.delete(name));
      pending.set(name,task);
    }
    return pending.get(name);
  }
  function prefetch(name, parts) {
    const file=ensure(name);
    return file instanceof ChunkedFile ? Promise.all(parts.map(part=>file.part(part))) : Promise.resolve(file);
  }
  // Only the mapped executable, splash and the three archive chunks read
  // before that splash are necessary before enabling Play.
  await Promise.all([ensure('image.bin'), ensure('SPLASH.SMK'),
    prefetch('TMSDATA.DAT',[0,10]), prefetch('TMSSOUND.DAT',[0])]);
  async function preloadSignIn() {
    // The opening clip is small. Start fetching the observed sign-in reads
    // during the movie; a failed speculative request can be retried on use.
    await Promise.allSettled([ensure('OPENING5.SMK')]);
    return Promise.allSettled([
      prefetch('TMSDATA.DAT',[5,6,7,8,9]),
      prefetch('TMSSOUND.DAT',[1]),
      prefetch('789.WAV',[0]),
    ]);
  }
  return {files, ensure, preloadSignIn};
}
