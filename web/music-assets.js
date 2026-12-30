// Optional lossy copies of the six supplied music streams. The engine
// still receives the original WAV header, sample count, offsets and tail.
export async function decodeMusic(track, length, download,
    Context=globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext) {
  if (!track || !Context) return null;
  try {
    const header=Uint8Array.from(atob(track.header),c=>c.charCodeAt(0));
    const tail=Uint8Array.from(atob(track.tail),c=>c.charCodeAt(0));
    if (header.length!==44 || header.length+track.frames+tail.length!==length) {
      throw new Error('Music stream size mismatch');
    }
    const info=new DataView(header.buffer);
    if (info.getUint32(24,true)!==track.rate || info.getUint32(40,true)!==track.frames) {
      throw new Error('Music stream header mismatch');
    }
    const encoded=await download(track.file);
    const audio=await new Context(1,track.frames,track.rate).decodeAudioData(
      encoded.buffer.slice(encoded.byteOffset,encoded.byteOffset+encoded.byteLength));
    const samples=audio.getChannelData(0);
    // A decoder that does not honor LAME's gapless metadata could shift
    // the original loop boundaries. In that case use the exact WAV.
    if (audio.numberOfChannels!==1 || audio.sampleRate!==track.rate ||
        samples.length!==track.frames) throw new Error('Music decoder did not preserve sample count');
    const result=new Uint8Array(length);
    result.set(header);
    for (let i=0; i<samples.length; i++) result[44+i]=Math.max(0,Math.min(255,Math.round(samples[i]*128+128)));
    result.set(tail,44+track.frames);
    return result;
  } catch (error) {
    console.warn('Using the original WAV because the optimized music could not be decoded.',error);
    return null;
  }
}
