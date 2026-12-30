import { checkpoint } from './checkpoint.js';

// Virtual Win32 file APIs for TMS32. All names resolve within the game.
// The original CRT handles fopen modes, buffering and text conversions.
const CWD = 'C:\\TLCWIN\\TMSCD';
const WINDOWS = 'C:\\WINDOWS';
const SYSTEM = WINDOWS + '\\SYSTEM';
const SAVE = CWD + '\\SAVEGAME.TLC';
const SAVE_KEY = 'mathstorm:SAVEGAME.TLC';
const INI_KEY = 'mathstorm:TMSCD.INI';
const INVALID = 0xffffffff;
const READ = 0x80000000, WRITE = 0x40000000;
const CREATE_NEW = 1, CREATE_ALWAYS = 2, OPEN_EXISTING = 3, OPEN_ALWAYS = 4, TRUNCATE = 5;

function fullPath(name) {
  let tail = name.toUpperCase().replaceAll('/', '\\');
  const drive = tail[1] === ':' ? tail.slice(0, 2) : 'C:';
  if (tail[1] === ':') tail = tail.slice(2);
  const parts = drive === 'C:' && !tail.startsWith('\\') ? CWD.slice(3).split('\\') : [];
  for (const part of tail.split('\\')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return drive + '\\' + parts.join('\\');
}

function encode(bytes) {
  let binary = '';
  for (let off = 0; off < bytes.length; off += 8192) {
    binary += String.fromCharCode(...bytes.subarray(off, off + 8192));
  }
  return btoa(binary);
}

export function fileImports(host) {
  const handles = new Map();
  let nextHandle = 0x400;
  const directories = new Set(['C:\\', WINDOWS, SYSTEM, 'C:\\TLCWIN', CWD]);
  const local = new Map();
  // The WinG implementation is in JS. Startup only tests that the DLL
  // can be opened before asking LoadLibrary for its handle (0x42ddf0).
  const wing = new Uint8Array();
  const ini = new Map([['TMSCD.INI/TREASURE MATHSTORM!/CDDRIVE', 'D:\\']]);
  const output = (p, n) => { if (p) host.dv.setUint32(p, n, true); };
  const pathAt = p => fullPath(host.str(p));
  const basename = path => path.slice(path.lastIndexOf('\\') + 1);
  const fail = (code, result = 0) => { host.lastError = code; return result; };
  const consoleHandle = id => id >= 244 && id <= 246; // GetStdHandle(-12..-10)

  // Keep the exact 8-byte TL&C header and 0xa04-byte player records written
  // by 0x41366f. Both native saves and browser checkpoints commit a
  // complete file in one storage write, never a partial player record.
  let storage = host.storage, committedSave;
  try {
    committedSave = storage?.getItem(SAVE_KEY);
    if (committedSave) local.set(SAVE, Uint8Array.from(atob(committedSave), c => c.charCodeAt(0)));
    const settings = storage?.getItem(INI_KEY);
    if (settings) for (const [key, value] of JSON.parse(settings)) ini.set(key, value);
  } catch (error) {
    console.warn('MathStorm could not restore local data. Continuing in memory.', error);
    storage = null;
  }

  function persist(key, value, { automatic = false } = {}) {
    if (!storage) return 1;
    try {
      // A background autosave must not roll back a newer file from another tab.
      if (automatic && storage.getItem(key) !== committedSave) return 0;
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      if (key === SAVE_KEY) committedSave = value;
      return 1;
    } catch (error) {
      console.warn('MathStorm could not save local data.', error);
      return automatic ? 0 : fail(112); // Only report ERROR_DISK_FULL to a Win32 caller.
    }
  }

  host.autosave = () => {
    if (!storage) return false;
    for (const f of handles.values()) if (f.path === SAVE && f.writable) return false;
    const previous = local.get(SAVE);
    const next = checkpoint(host, previous);
    if (!next) return false;
    if (next === previous) return true;
    if (!persist(SAVE_KEY, encode(next), { automatic: true })) return false;
    local.set(SAVE, next);
    return true;
  };

  function bytes(path) {
    if (path === SYSTEM + '\\WING32.DLL') return wing;
    return local.get(path) ?? host.files.get(basename(path));
  }

  function open(path, access, mode) {
    if (!bytes(path)) {
      const pending = host.loadAsset?.(basename(path));
      if (pending?.then) return pending.then(()=>open(path,access,mode));
    }
    const exists = !!bytes(path);
    const writable = !!(access & WRITE);
    if (exists && mode === CREATE_NEW) return fail(80, INVALID);
    if (!exists && (mode === OPEN_EXISTING || mode === TRUNCATE)) return fail(2, INVALID);
    const reset = !exists || mode === CREATE_ALWAYS || mode === TRUNCATE;
    if ((reset || writable) && path !== SAVE) return fail(5, INVALID);
    if (reset) local.set(path, new Uint8Array());
    const id = nextHandle++;
    handles.set(id, { path, writable, pos: 0, dirty: reset });
    host.lastError = exists && (mode === CREATE_ALWAYS || mode === OPEN_ALWAYS) ? 183 : 0;
    return id;
  }

  function flush(id) {
    const file = handles.get(id);
    if (!file) return consoleHandle(id) ? 1 : fail(6);
    if (file.dirty && !persist(SAVE_KEY, encode(local.get(file.path)))) return 0;
    file.dirty = false;
    return 1;
  }

  function close(id) {
    const result = flush(id);
    handles.delete(id);
    return result;
  }

  function resize(file, size) {
    const original = local.get(file.path);
    const updated = new Uint8Array(size);
    updated.set(original.subarray(0, size));
    local.set(file.path, updated);
    file.dirty = true;
  }

  function directory(name, out, capacity) {
    return name.length >= capacity ? name.length + 1 : host.put(out, name, capacity);
  }

  function setting(file, section, key) {
    return [basename(pathAt(file)), host.str(section), key ? host.str(key) : '']
      .join('/').toUpperCase();
  }

  return {
    GetLogicalDrives: () => 0x0c, // C: installation, D: CD
    GetCurrentDirectoryA: (n, out) => directory(CWD, out, n),
    GetWindowsDirectoryA: (out, n) => directory(WINDOWS, out, n),
    GetSystemDirectoryA: (out, n) => directory(SYSTEM, out, n),
    GetModuleFileNameA: (module, out, n) => host.put(out, CWD + '\\TMS32.EXE', n),
    GetFullPathNameA(name, n, out, filePart) {
      const path = pathAt(name);
      const start = path.lastIndexOf('\\') + 1;
      if (path.length < n) output(filePart, start === path.length ? 0 : out + start);
      return directory(path, out, n);
    },
    CreateDirectoryA(name, attributes) {
      const path = pathAt(name);
      if (directories.has(path)) return fail(183);
      if (!path.startsWith('C:\\')) return fail(5);
      directories.add(path);
      return 1;
    },
    CreateFileA(name, access, share, security, mode, flags, template) {
      return open(pathAt(name), access, mode);
    },
    _lopen(name, style) {
      return open(pathAt(name), (style & 3) ? WRITE : READ, OPEN_EXISTING);
    },
    _lclose: id => close(id) ? 0 : INVALID,
    CloseHandle: close,
    FlushFileBuffers: flush,
    GetFileType: id => handles.has(id) ? 1 : consoleHandle(id) ? 2 : fail(6),
    SetFilePointer(id, distance, high, origin) {
      const f = handles.get(id);
      if (!f) return fail(6, INVALID);
      const base = origin === 2 ? bytes(f.path).length : origin === 1 ? f.pos : 0;
      const delta = high ? host.dv.getInt32(high, true) * 0x100000000 + (distance >>> 0) : distance | 0;
      const next = base + delta;
      if (next < 0) return fail(131, INVALID);
      if (next > 0x7fffffff || origin > 2) return fail(87, INVALID);
      output(high, 0);
      f.pos = next;
      return next;
    },
    ReadFile(id, out, count, read, overlapped) {
      output(read, 0);
      const f = handles.get(id);
      if (!f) return fail(6);
      const chunk = bytes(f.path).subarray(f.pos, f.pos + count);
      const copy = data => {
        host.u8.set(data, out);
        f.pos += data.length;
        output(read, data.length);
        return 1;
      };
      return chunk?.then ? chunk.then(copy) : copy(chunk);
    },
    WriteFile(id, ptr, count, written, overlapped) {
      output(written, 0);
      if (!consoleHandle(id)) {
        const f = handles.get(id);
        if (!f) return fail(6);
        if (!f.writable) return fail(5);
        if (count) {
          const end = f.pos + count;
          if (end > host.u8.length || ptr + count > host.u8.length) return fail(87);
          if (end > bytes(f.path).length) resize(f, end);
          local.get(f.path).set(host.u8.subarray(ptr, ptr + count), f.pos);
          f.pos = end;
          f.dirty = true;
        }
      }
      output(written, count);
      return 1;
    },
    SetEndOfFile(id) {
      const f = handles.get(id);
      if (!f) return fail(6);
      if (!f.writable) return fail(5);
      if (f.pos > host.u8.length) return fail(87);
      resize(f, f.pos);
      return 1;
    },
    DeleteFileA(name) {
      const path = pathAt(name);
      if (!bytes(path)) return fail(2);
      if (path !== SAVE) return fail(5);
      for (const f of handles.values()) if (f.path === path) return fail(32);
      local.delete(path);
      return persist(SAVE_KEY, null);
    },
    GetPrivateProfileStringA(section, key, fallback, out, n, file) {
      const value = ini.get(setting(file, section, key)) ?? (fallback ? host.str(fallback) : '');
      return n ? host.put(out, value, n) : 0;
    },
    GetPrivateProfileIntA(section, key, fallback, file) {
      const value = ini.get(setting(file, section, key));
      return value == null ? fallback : parseInt(value, 10) >>> 0;
    },
    WritePrivateProfileStringA(section, key, value, file) {
      if (!section) return 1;
      const name = setting(file, section, key);
      if (!key) {
        for (const k of ini.keys()) if (k.startsWith(name)) ini.delete(k);
      } else if (!value) ini.delete(name);
      else ini.set(name, host.str(value));
      return persist(INI_KEY, JSON.stringify([...ini]));
    },
  };
}
