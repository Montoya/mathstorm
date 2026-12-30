import assert from 'node:assert/strict';
import test from 'node:test';
import { createHost } from '../web/host.js';
import { fileImports } from '../web/files.js';

function fixture() {
  const storage = new Map();
  const host = createHost({
    image: [],
    files: new Map([['TMSDATA.DAT', Uint8Array.of(77, 90, 80, 0, 2, 0)]]),
    storage: {
      getItem: k => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
  });
  return { host, storage, f: fileImports(host) };
}

test('startup locates WinG and the CD, profile overrides survive restart', () => {
  const { host: h, f } = fixture();
  f.GetSystemDirectoryA(100, 260);
  h.put(100, h.str(100) + '\\WING32.DLL');
  const dll = f.CreateFileA(100, 0x80000000, 1, 0, 3, 0, 0);
  assert.equal(f.GetFileType(dll), 1);
  assert.equal(f.CloseHandle(dll), 1);
  h.put(100, 'c:.');
  f.GetFullPathNameA(100, 260, 500, 800);
  assert.equal(h.str(500), 'C:\\TLCWIN\\TMSCD');
  assert.equal(h.str(h.read(800)), 'TMSCD');
  h.put(100, 'Treasure MathStorm!');
  h.put(200, 'CDDrive');
  h.put(300, h.str(500) + '\\TMSCD.INI');
  assert.equal(f.GetPrivateProfileStringA(100, 200, 0, 500, 256, 300), 3);
  assert.equal(h.str(500), 'D:\\');
  h.put(200, 'CheckDisplay');
  assert.equal(f.GetPrivateProfileIntA(100, 200, 0, 300), 0);
  h.put(400, '1');
  assert.equal(f.WritePrivateProfileStringA(100, 200, 400, 300), 1);
  h.put(200, 'checkdisplay');
  assert.equal(fileImports(h).GetPrivateProfileIntA(100, 200, 0, 300), 1);
});

test('disc handles have independent cursors and cannot alter original data', () => {
  const { host: h, f } = fixture();
  h.put(100, 'data\\tmsdata.dat');
  const a = f._lopen(100, 0);
  h.put(100, 'D:\\DATA\\TMSDATA.DAT');
  const b = f._lopen(100, 0);
  assert.notEqual(a, b);
  assert.equal(f.SetFilePointer(a, -2 >>> 0, 0, 2), 4);
  assert.equal(f.ReadFile(a, 400, 8, 500, 0), 1);
  assert.equal(h.read(500), 2);
  assert.equal(h.u8[400], 2);
  assert.equal(f.ReadFile(a, 400, 8, 500, 0), 1);
  assert.equal(h.read(500), 0);
  f.ReadFile(b, 400, 2, 500, 0);
  assert.equal(h.str(400), 'MZ');
  assert.equal(f.SetFilePointer(b, -3 >>> 0, 0, 1), 0xffffffff);
  assert.equal(h.lastError, 131);
  assert.equal(f.WriteFile(b, 400, 2, 500, 0), 0);
  assert.equal(f.DeleteFileA(100), 0);
  assert.equal(f._lclose(a), 0);
  assert.equal(f._lclose(b), 0);
});

test('save records round-trip and only complete writes reach persistent storage', () => {
  const { host: h, storage, f } = fixture();
  h.put(100, 'savegame.tlc');
  const rw = 0xc0000000;
  assert.equal(f.CreateFileA(100, rw, 0, 0, 3, 0, 0), 0xffffffff);
  assert.equal(h.lastError, 2);
  const fd = f.CreateFileA(100, rw, 0, 0, 2, 0, 0);
  const record = 0xa04;
  h.u8.set([84, 76, 38, 67, 1, 0, 252, 26], 400);
  h.u8.fill(0xab, 408, 408 + record);
  f.WriteFile(fd, 400, 8, 200, 0);
  f.WriteFile(fd, 408, record, 200, 0);
  assert.equal(storage.size, 0);
  assert.equal(f.CloseHandle(fd), 1);
  assert.equal(storage.size, 1);
  const next = fileImports(h);
  h.put(100, 'C:\\TLCWIN\\TMSCD\\SAVEGAME.TLC');
  const reopened = next.CreateFileA(100, rw, 0, 0, 3, 0, 0);
  next.ReadFile(reopened, 4096, 4096, 200, 0);
  assert.equal(h.read(200), 8 + record);
  assert.deepEqual(h.u8.slice(4096, 4104 + record), h.u8.slice(400, 408 + record));
  next.SetFilePointer(reopened, 8, 0, 0);
  assert.equal(next.SetEndOfFile(reopened), 1);
  assert.equal(next.SetFilePointer(reopened, 0, 0, 2), 8);
  assert.equal(next.CloseHandle(reopened), 1);
  assert.equal(next.DeleteFileA(100), 1);
  assert.equal(storage.size, 0);
});
