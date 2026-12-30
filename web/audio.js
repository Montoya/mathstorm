// TMS32 uses three Miles paths: complete WAV resources (0x405346),
// concatenated speech (0x405175), and double-buffered music (0x4057f8).
// All use unsigned, mono 8-bit PCM. The game itself handles music loops.
const FREE = 1, DONE = 2, PLAYING = 4, STOPPED = 8;
const VOLUME = 100 / 127; // MSS32 preference 1, set at 0x20001029

export function audioImports(host) {
  const samples = new Map();
  let nextHandle = 1;
  const now = () => host.audioContext?.currentTime ?? host.now() / 1000;

  function reset(id) {
    const old = samples.get(id);
    if (old) cancel(old);
    samples.set(id, {
      user: old?.user ?? [], rate: 11025, loops: 1, addr: 0, length: 0,
      clips: [], nextBuffer: 0, paused: null,
    });
    return 0;
  }

  function allocate(driver) {
    const id = nextHandle++;
    reset(id);
    return id;
  }

  function allocateFile(driver, address, block) {
    // All 862 WAVs in TMSSOUND.DAT have a 44-byte PCM header. TMS32
    // copies exactly that header plus the byte count at offset 40.
    const { dv, u8 } = host;
    if (!address || address + 44 > u8.length ||
        dv.getUint32(address) !== 0x52494646 || // RIFF
        dv.getUint32(address + 8) !== 0x57415645 || // WAVE
        dv.getUint32(address + 36) !== 0x64617461) return 0; // data
    const length = dv.getUint32(address + 40, true);
    const rate = dv.getUint32(address + 24, true);
    if (!length || address + 44 + length > u8.length || !rate) return 0;
    const id = allocate(driver);
    Object.assign(samples.get(id), { addr: address + 44, length, rate });
    return id;
  }

  function cancel(s) {
    for (const clip of s.clips) clip.node?.stop();
    s.clips.length = 0;
    s.paused = null;
  }

  function release(id) {
    const s = samples.get(id);
    if (s) cancel(s);
    samples.delete(id);
    return 0;
  }

  function close() {
    for (const id of samples.keys()) release(id);
    return 0;
  }

  function status(id) {
    const s = samples.get(id);
    if (!s) return FREE;
    if (s.paused !== null) return STOPPED;
    const t = now();
    while (s.clips.length && s.clips[0].end <= t) s.clips.shift();
    return s.clips.length ? PLAYING : DONE;
  }

  function play(clip, offset = 0) {
    const ctx = host.audioContext;
    if (!ctx) return;
    const node = ctx.createBufferSource();
    node.buffer = clip.buffer;
    node.loop = clip.end === Infinity;
    node.connect(ctx.destination);
    node.start(clip.start + offset, offset % clip.duration);
    clip.node = node;
  }

  function enqueue(s, address, length, loop) {
    if (!length) return;
    const duration = length / s.rate;
    const ctx = host.audioContext;
    let buffer;
    if (ctx) {
      // The game recycles this memory as soon as the slot is free.
      buffer = ctx.createBuffer(1, length, s.rate);
      const pcm = buffer.getChannelData(0);
      for (let i = 0; i < length; ++i) {
        pcm[i] = (host.u8[address + i] - 128) * (VOLUME / 128);
      }
    }
    const start = Math.max(now(), s.clips.at(-1)?.end ?? 0);
    const clip = { buffer, duration, start, end: loop ? Infinity : start + duration };
    s.clips.push(clip);
    play(clip);
  }

  function stop(id) {
    if (status(id) === PLAYING) {
      const s = samples.get(id);
      s.paused = now();
      for (const clip of s.clips) clip.node?.stop();
    }
    return 0;
  }

  function resume(id) {
    const s = samples.get(id);
    if (s && s.paused !== null) {
      const t = now();
      const delay = t - s.paused;
      for (const clip of s.clips) {
        clip.start += delay;
        clip.end += delay;
        play(clip, Math.max(t - clip.start, 0));
      }
      s.paused = null;
    }
    return 0;
  }

  return {
    '_AIL_startup@0': () => 1,
    '_AIL_shutdown@0': close,
    '_AIL_set_preference@8': (key, value) => 0, // TMS32 only requests a device backend
    '_AIL_waveOutOpen@16'(out, device, index, format) {
      host.dv.setUint32(out, 1, true);
      return 0;
    },
    '_AIL_waveOutClose@4': driver => close(),
    '_AIL_mem_alloc_lock@4': n => host.alloc(n),
    '_AIL_mem_free_lock@4'(ptr) { host.free(ptr); return 0; },
    '_AIL_allocate_sample_handle@4': allocate,
    '_AIL_allocate_file_sample@12': allocateFile,
    '_AIL_init_sample@4': reset,
    '_AIL_set_sample_user_data@12'(id, key, value) {
      samples.get(id).user[key] = value;
      return 0;
    },
    '_AIL_sample_user_data@8': (id, key) => samples.get(id)?.user[key] ?? 0,
    '_AIL_sample_status@4': status,
    '_AIL_set_sample_type@12'(id, format, flags) {
      if (format || flags) throw new Error('Expected unsigned 8-bit mono PCM');
      return 0;
    },
    '_AIL_set_sample_playback_rate@8'(id, rate) { samples.get(id).rate = rate; return 0; },
    '_AIL_set_sample_address@12'(id, addr, length) {
      Object.assign(samples.get(id), { addr, length });
      return 0;
    },
    '_AIL_set_sample_loop_count@8'(id, loops) {
      const s = samples.get(id);
      if (!s) return 0;
      s.loops = loops;
      // TMS32 switches between looping forever (0) and one play (1).
      if (s.length && status(id) === PLAYING) {
        const clip = s.clips[0];
        const cycle = Math.floor((now() - clip.start) / clip.duration);
        clip.end = loops ? clip.start + (cycle + 1) * clip.duration : Infinity;
        if (clip.node) clip.node.loop = !loops;
      }
      return 0;
    },
    '_AIL_start_sample@4'(id) {
      const s = samples.get(id);
      cancel(s);
      enqueue(s, s.addr, s.length, !s.loops);
      return 0;
    },
    '_AIL_sample_buffer_ready@4'(id) {
      // The original mixer hands out 0, 1, then -1 until a slot drains.
      const s = samples.get(id);
      if (!s || status(id) === STOPPED || s.clips.length >= 2) return 0xffffffff;
      return s.nextBuffer;
    },
    '_AIL_load_sample_buffer@16'(id, slot, address, length) {
      const s = samples.get(id);
      enqueue(s, address, length, false);
      s.nextBuffer = slot ^ 1;
      return 0;
    },
    '_AIL_stop_sample@4': stop,
    '_AIL_resume_sample@4': resume,
    '_AIL_release_sample_handle@4': release,
  };
}
