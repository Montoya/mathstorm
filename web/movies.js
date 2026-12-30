// SMK2 decoder for the five 640x480 clips on TMSWINCD. Decode to the game's
// own indexed surface so its palette, blit and skip logic still run.
class Bits {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }

  read(count = 1) {
    const pos = this.pos;
    this.pos += count;
    if (this.pos > this.bytes.length * 8) throw new Error("Truncated SMK bitstream");
    const i = pos >> 3;
    const word = this.bytes[i] | this.bytes[i + 1] << 8 | this.bytes[i + 2] << 16;
    return (word >> (pos & 7)) & ((1 << count) - 1);
  }

  tree(leaf, depth = 0) {
    if (depth > 64) throw new Error("Invalid SMK tree depth");
    if (!this.read()) return leaf();
    return [this.tree(leaf, depth + 1), this.tree(leaf, depth + 1)];
  }

  byteTree() {
    if (!this.read()) return 0;
    const root = this.tree(() => this.read(8));
    this.read();
    return root;
  }

  symbol(node) {
    while (typeof node !== "number") node = node[this.read()];
    return node;
  }
}

// Each 16-bit codebook has two byte trees for its leaf values. Three
// special leaves refer to the most recently used words within the frame.
class WordTree {
  constructor(bits) {
    this.recent = new Uint16Array(3);
    this.root = 0;
    if (!bits.read()) return;
    const lo = bits.byteTree();
    const hi = bits.byteTree();
    const escapes = [bits.read(16), bits.read(16), bits.read(16)];
    this.root = bits.tree(() => {
      const word = bits.symbol(lo) | bits.symbol(hi) << 8;
      const slot = escapes.indexOf(word);
      return slot < 0 ? word : ~slot;
    });
    bits.read();
  }

  next(bits) {
    const code = bits.symbol(this.root);
    const recent = this.recent;
    const word = code < 0 ? recent[~code] : code;
    if (word !== recent[0]) {
      recent[2] = recent[1];
      recent[1] = recent[0];
      recent[0] = word;
    }
    return word;
  }
}

function decodeVideo(data, trees, pixels, width) {
  const bits = new Bits(data);
  for (const tree of trees) tree.recent.fill(0);
  const [masks, colors, pairs, types] = trees;
  const blocks = pixels.length / 16;
  const columns = width / 4;
  let block = 0;
  while (block < blocks) {
    const type = types.next(bits);
    const run = (type >> 2) & 63;
    const end = block + (run < 59 ? run + 1 : 128 << (run - 59));
    const mode = type & 3;
    if (mode === 2) {
      block = end; // unchanged from the previous frame
      continue;
    }
    for (; block < end; block++) {
      let dest = ((block / columns) | 0) * width * 4 + (block % columns) * 4;
      if (mode === 0) {
        const color = colors.next(bits);
        let mask = masks.next(bits);
        for (let y = 0; y < 4; y++, dest += width) {
          for (let x = 0; x < 4; x++, mask >>= 1) {
            pixels[dest + x] = mask & 1 ? color >> 8 : color;
          }
        }
      } else if (mode === 1) {
        for (let y = 0; y < 4; y++, dest += width) {
          const right = pairs.next(bits);
          const left = pairs.next(bits);
          pixels[dest] = left;
          pixels[dest + 1] = left >> 8;
          pixels[dest + 2] = right;
          pixels[dest + 3] = right >> 8;
        }
      } else {
        for (let y = 0; y < 4; y++, dest += width) {
          pixels.fill(type >> 8, dest, dest + 4);
        }
      }
    }
  }
}

// The disc uses 8-bit mono differential PCM on up to seven simultaneous
// tracks. A track's first packet includes a lead-in for subsequent frames.
function decodeAudio(data, size) {
  const bits = new Bits(data);
  const samples = new Uint8Array(size);
  if (!bits.read()) return samples.fill(128);
  if (bits.read(2)) throw new Error("Expected mono 8-bit SMK sound");
  const delta = bits.byteTree();
  samples[0] = bits.read(8);
  for (let i = 1; i < size; i++) samples[i] = samples[i - 1] + bits.symbol(delta);
  return samples;
}

function decodePalette(bytes, palette) {
  const prior = palette.slice();
  let p = 1;
  for (let i = 0; i < 768;) {
    const code = bytes[p++];
    if (code & 128) {
      i += 3 * ((code & 127) + 1);
    } else if (code & 64) {
      const count = 3 * ((code & 63) + 1);
      const src = 3 * bytes[p++];
      palette.set(prior.subarray(src, src + count), i);
      i += count;
    } else {
      palette[i++] = code;
      palette[i++] = bytes[p++];
      palette[i++] = bytes[p++];
    }
  }
}

class Movie {
  constructor(data) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const word = pos => view.getUint32(pos, true);
    this.width = word(4);
    this.height = word(8);
    this.count = word(12);
    const time = view.getInt32(16, true);
    this.duration = time < 0 ? -time / 100 : time;
    if (word(0) !== 0x324b4d53 || this.width !== 640 || this.height !== 480 || word(20)) {
      throw new Error("Expected TMSWINCD SMK2 clip");
    }

    this.pixels = new Uint8Array(this.width * this.height);
    this.palette = new Uint8Array(768);
    this.frame = 0;
    this.frames = [];
    this.tracks = Array.from({length: 7}, () => []);
    this.rate = word(72) & 0xffffff;
    const treeOffset = 104 + 5 * this.count;
    let p = treeOffset + word(52);
    const bits = new Bits(data.subarray(treeOffset, p));
    this.trees = Array.from({length: 4}, () => new WordTree(bits));
    for (let i = 0; i < this.count; i++) {
      const end = p + (word(104 + 4 * i) & ~3);
      const flags = data[104 + 4 * this.count + i];
      const palette = flags & 1 ? data.subarray(p, p + 4 * data[p]) : null;
      if (palette) p += palette.length;
      for (let t = 0; t < 7; t++) {
        if (!(flags & (2 << t))) continue;
        const next = p + word(p);
        const size = word(p + 4);
        if (next > end || next < p + 8 || size > word(24 + 4 * t)) {
          throw new Error("Invalid SMK audio packet");
        }
        this.tracks[t].push({data: data.subarray(p + 8, next), size});
        p = next;
      }
      if (p > end || end > data.length) throw new Error("Invalid SMK frame");
      this.frames.push({palette, video: data.subarray(p, end)});
      p = end;
    }
  }

  decode() {
    const {palette, video} = this.frames[this.frame];
    if (palette) decodePalette(palette, this.palette);
    decodeVideo(video, this.trees, this.pixels, this.width);
    return !!palette;
  }
}

function mixAudio(movie, context, flags) {
  const tracks = movie.tracks.filter((t, i) => (flags & (0x2000 << i)) && t.length);
  if (!context || !tracks.length) return null;
  const count = Math.max(...tracks.map(t => t.reduce((n, chunk) => n + chunk.size, 0)));
  const buffer = context.createBuffer(1, count, movie.rate);
  const output = buffer.getChannelData(0);
  for (const chunks of tracks) {
    let offset = 0;
    for (const {data, size} of chunks) {
      const samples = decodeAudio(data, size);
      for (let i = 0; i < size; i++) output[offset++] += (samples[i] - 128) / 128;
    }
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  return source;
}

// Offsets are from the installed Smacker 2.2e ABI as used by TMS32.EXE
// 0x40aa45..0x40aefc. Its caller checks zero-based frame numbers, processes
// dirty rectangles, then decides when to advance or close the movie.
export function movieImports(host) {
  const {u8, dv} = host;
  const opened = new Map();
  const put = (p, v) => dv.setUint32(p, v, true);
  // SmackWait (0x402dd4 in SMACKW32) follows the sound device when enabled,
  // otherwise it uses the system timer. Both clocks pause with the game.
  const clock = m => m.audio && host.audioContext.currentTime != null
    ? host.audioContext.currentTime * 1000 : host.now();

  function SmackOpen(path, flags, extra) {
    const name = host.str(path).split(/[\\/]/).pop().toUpperCase();
    const data = host.files.get(name);
    if (!data) {
      const pending = host.loadAsset?.(name);
      return pending?.then ? pending.then(()=>SmackOpen(path,flags,extra)) : 0;
    }
    const movie = new Movie(data);
    movie.audio = mixAudio(movie, host.audioContext, flags);
    const p = host.alloc(0x390);
    u8.fill(0, p, p + 0x390);
    u8.set(data.subarray(0, 104), p);
    opened.set(p, movie);
    return p;
  }

  function SmackToBuffer(p, x, y, pitch, height, address, flags) {
    const movie = opened.get(p);
    movie.pitch = (flags & 1) ? -pitch : pitch;
    movie.top = address + x + pitch * ((flags & 1) ? height - 1 - y : y);
    return 0;
  }

  function SmackDoFrame(p) {
    const m = opened.get(p);
    const newPalette = m.decode();
    put(p + 0x68, Number(newPalette));
    if (newPalette) u8.set(m.palette, p + 0x6c);
    if (m.pitch === m.width) {
      u8.set(m.pixels, m.top);
    } else {
      for (let y = 0; y < m.height; y++) {
        u8.set(m.pixels.subarray(y * m.width, (y + 1) * m.width), m.top + y * m.pitch);
      }
    }
    m.dirty = true;
    if (!m.frame) {
      m.start = clock(m);
      m.audio?.start();
    }
    return 0;
  }

  function SmackToBufferRect(p, flags) {
    const m = opened.get(p);
    if (!m.dirty) return 0;
    m.dirty = false;
    put(p + 0x380, 0);
    put(p + 0x384, 0);
    put(p + 0x388, m.width);
    put(p + 0x38c, m.height);
    return 1;
  }

  function SmackWait(p) {
    const m = opened.get(p);
    if (clock(m) - m.start >= m.frame * m.duration) return 0;
    host.yield = true;
    return 1;
  }

  function SmackNextFrame(p) {
    put(p + 0x374, ++opened.get(p).frame);
    return 0;
  }

  function SmackClose(p) {
    const movie = opened.get(p);
    if (movie?.audio) {
      if (movie.start !== undefined) movie.audio.stop();
      movie.audio.disconnect();
    }
    opened.delete(p);
    host.free(p);
    return 0;
  }

  return {
    "smackw32.DLL#14": SmackOpen,
    "smackw32.DLL#18": SmackClose,
    "smackw32.DLL#19": SmackDoFrame,
    "smackw32.DLL#21": SmackNextFrame,
    "smackw32.DLL#23": SmackToBuffer,
    "smackw32.DLL#28": SmackToBufferRect,
    "smackw32.DLL#31": () => 0, // SmackSoundCheck, Web Audio supplies its own clock
    "smackw32.DLL#32": SmackWait,
    "smackw32.DLL#33": driver => 1, // SmackSoundUseMSS
  };
}

