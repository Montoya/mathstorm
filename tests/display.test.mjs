import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { displayImports } from '../web/display.js';

test('WinG draws clipped indexed rectangles from packed DIB records and cycles palette entries', () => {
  const u8 = new Uint8Array(8192), dv = new DataView(u8.buffer);
  let freed;
  const host = { u8, dv, alloc: size => { assert.equal(size, 8); return 4096; }, free: p => { freed = p; } };
  const gdi = displayImports(host);
  const screen = gdi.GetDC(1), src = gdi.WinGCreateDC();
  gdi.WinGRecommendDIBFormat(64);
  assert.equal(dv.getInt32(72, true), -1);
  assert.equal(dv.getUint16(78, true), 8);
  dv.setInt32(68, 3, true);
  dv.setInt32(72, -2, true);
  const bmp = gdi.WinGCreateBitmap(src, 64, 10);
  gdi.SelectObject(src, bmp);
  const p = dv.getUint32(10, true);
  u8.set([11, 12, 12, 0, 12, 11, 11, 0], p);
  u8.set([1, 2, 3, 0, 4, 5, 6, 0], 2048);
  assert.equal(gdi.WinGSetDIBColorTable(src, 11, 2, 2048), 2);
  gdi.WinGBitBlt(screen, -1 >>> 0, 478, 3, 2, src, 0, 0);
  gdi.WinGBitBlt(screen, 639, 479, 3, 2, src, 0, 0);
  u8.fill(0, p, p + 8);
  host.present();
  function pixel(x, y) {
    const i = (640 * y + x) * 4;
    return [...host.framebuffer.subarray(i, i + 4)];
  }
  assert.deepEqual(pixel(0, 478), [6, 5, 4, 255]);
  assert.deepEqual(pixel(1, 479), [3, 2, 1, 255]);
  assert.deepEqual(pixel(2, 479), [0, 0, 0, 255]);
  assert.deepEqual(pixel(639, 479), [3, 2, 1, 255]);
  gdi.WinGSetDIBColorTable(src, 11, 1, 2052);
  host.present();
  assert.deepEqual(pixel(639, 479), [6, 5, 4, 255]);
  gdi.DeleteObject(bmp);
  gdi.DeleteDC(src);
  assert.equal(freed, p);
});

const image = new URL('../web/game/image.bin', import.meta.url);
test('all five original cursors preserve mask, hotspot and scale', { skip: !existsSync(image) }, () => {
  const u8 = new Uint8Array(0x500000), dv = new DataView(u8.buffer);
  u8.set(readFileSync(image), 0x400000);
  const { resources } = JSON.parse(readFileSync(new URL('manifest.json', image)));
  let frame;
  const context = {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: img => { frame = img.data; },
  };
  const canvas = { getContext: () => context, style: {}, toDataURL: () => 'cursor',
    ownerDocument: { createElement: () => ({ ...canvas }) } };
  const host = { u8, dv, canvas, resource: (type, id) => resources[type + '/' + id] };
  const gdi = displayImports(host);
  host.present();
  for (const [index, [hx, hy, area]] of [[2,4,403], [6,15,367], [6,15,254], [25,15,367], [25,15,254]].entries()) {
    gdi.SetCursor(gdi.LoadCursorA(1, 101 + index));
    assert.equal(canvas.style.cursor, `url("cursor") ${hx} ${hy}, default`);
    assert.equal(frame.filter((v, i) => i % 4 === 3 && v === 255).length, area);
  }
  canvas.clientWidth = 1280;
  host.present();
  assert.equal(canvas.style.cursor, 'url("cursor") 50 30, default');
  assert.equal(gdi.ShowCursor(0) | 0, -1);
  assert.equal(canvas.style.cursor, 'none');
  assert.equal(gdi.ShowCursor(1), 0);
  assert.equal(canvas.style.cursor, 'url("cursor") 50 30, default');
});

