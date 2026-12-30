// The offline build embeds the same disc files in non-executable script tags.
export async function request(name) {
  const chunk=document.getElementById('asset-'+name);
  if (chunk) {
    const binary=atob(chunk.textContent);
    const bytes=new Uint8Array(binary.length);
    for (let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream);
  }
  // The development files are raw. Pages serves each resource as its own
  // gzip file so it can be downloaded and cached separately.
  const compressed=document.querySelector?.('meta[name="game-asset-encoding"]')?.content==='gzip';
  const response=await fetch('./game/'+name+(compressed ? '.gz' : ''));
  if (!response.ok) throw new Error('Could not load '+name+'. Run npm run build in the project directory.');
  if (compressed) {
    const bytes=new Uint8Array(await response.arrayBuffer());
    // Fetch may already have decoded a server-provided Content-Encoding.
    if (bytes[0]===0x1f && bytes[1]===0x8b) {
      return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')));
    }
    return new Response(bytes);
  }
  return response;
}
