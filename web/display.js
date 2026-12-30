// TMS32 creates two 8-bit WinG DIBs at 0x421db0. The game draws into their
// memory and sends horizontal runs of dirty 16x16 tiles to 0x436ee0.
const WIDTH = 640, HEIGHT = 480;
const SCREEN = 1, STOCK = 0x100;

// Static slots of the Windows 256-color palette. TMS replaces slots 10..245.
const system = new Uint32Array(256);
system.set([0x000000, 0x800000, 0x008000, 0x808000, 0x000080, 0x800080,
  0x008080, 0xc0c0c0, 0xc0dcc0, 0xa6caf0]);
system.set([0xfffbf0, 0xa0a0a4, 0x808080, 0xff0000, 0x00ff00, 0xffff00,
  0x0000ff, 0xff00ff, 0x00ffff, 0xffffff], 246);

function rgba(r, g, b) {
  return r | (g << 8) | (b << 16) | 0xff000000;
}

// 0x413ffe loads cursor groups 101..105. Each has one 32x32 monochrome
// RT_CURSOR with a hotspot, a bottom-up XOR bitmap and its AND mask.
function cursorStyle(host, id, size) {
  const { dv, u8, canvas } = host;
  const group = host.resource(12, id);
  const p = group && host.resource(1, dv.getUint16(group + 18, true));
  if (!p || !canvas.ownerDocument) return 'default';
  const cursor = canvas.ownerDocument.createElement('canvas');
  cursor.width = cursor.height = size;
  const context = cursor.getContext('2d');
  const image = context.createImageData(size, size);
  const pixels = new Uint32Array(image.data.buffer);
  for (let y = 0; y < size; y++) {
    const row = p + 52 + (31 - Math.floor((y + 0.5) * 32 / size)) * 4;
    for (let x = 0; x < size; x++) {
      const sx = Math.floor((x + 0.5) * 32 / size);
      const offset = row + (sx >> 3), mask = 0x80 >> (sx & 7);
      if (!(u8[offset + 128] & mask)) {
        pixels[y * size + x] = u8[offset] & mask ? 0xffffffff : 0xff000000;
      }
    }
  }
  context.putImageData(image, 0, 0);
  const hotspot = off => Math.round(dv.getUint16(p + off, true) * size / 32);
  return `url("${cursor.toDataURL()}") ${hotspot(0)} ${hotspot(2)}, default`;
}

export function displayImports(host) {
  const { canvas, dv, u8 } = host;
  const context = canvas?.getContext('2d', { alpha: false });
  const image = context?.createImageData(WIDTH, HEIGHT);
  host.framebuffer = image?.data ?? new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const pixels = new Uint32Array(host.framebuffer.buffer);
  pixels.fill(0xff000000);
  const indices = new Uint8Array(WIDTH * HEIGHT);
  const dcBitmaps = new Map(), bitmaps = new Map(), palettes = new Map();
  const defaultTable = system.map(c => rgba(c >> 16, (c >> 8) & 255, c & 255));
  let next = 0x1000, selected = 0, displayed = defaultTable, dirty = false;
  let cursor = 0x7f00, visibility = 0, cursorSize = 0;
  const cursors = new Map();

  function updateCursor() {
    if (!canvas?.style) return;
    let style = 'default';
    if (visibility < 0 || !cursor) style = 'none';
    else if (cursor === 0x7f02) style = 'wait';
    else if (cursor >= 101 && cursor <= 105) {
      if (!cursors.has(cursor)) cursors.set(cursor, cursorStyle(host, cursor, cursorSize));
      style = cursors.get(cursor);
    }
    if (canvas.style.cursor !== style) canvas.style.cursor = style;
  }

  host.present = () => {
    if (canvas?.style) {
      const size = Math.max(1, Math.min(128, Math.round((canvas.clientWidth || WIDTH) * 32 / WIDTH)));
      if (size !== cursorSize) {
        cursors.clear();
        cursorSize = size;
        updateCursor();
      }
    }
    if (!dirty) return;
    for (let i = 0; i < indices.length; i++) pixels[i] = displayed[indices[i]];
    context?.putImageData(image, 0, 0);
    dirty = false;
  };

  function colors(table, start, count, p, bgr) {
    if (!table || start >= 256) return 0;
    const n = Math.min(count, 256 - start);
    for (let i = 0; i < n; i++, p += 4) {
      table[start + i] = bgr ? rgba(u8[p + 2], u8[p + 1], u8[p]) : rgba(u8[p], u8[p + 1], u8[p + 2]);
    }
    if (table === displayed) dirty = true;
    return n;
  }

  function bitmap(info) {
    const width = dv.getInt32(info + 4, true), height = dv.getInt32(info + 8, true);
    return { width, height: Math.abs(height), stride: (width + 3) & ~3, topDown: height < 0,
      table: defaultTable.slice() };
  }

  function blit(src, dx, dy, w, h, sx, sy) {
    if (!src) return 0;
    const left = Math.max(0, -dx, -sx), right = Math.min(w, WIDTH - dx, src.width - sx);
    const top = Math.max(0, -dy, -sy), bottom = Math.min(h, HEIGHT - dy, src.height - sy);
    if (right <= left || bottom <= top) return 1;
    for (let y = top; y < bottom; y++) {
      const row = src.topDown ? sy + y : src.height - 1 - sy - y;
      const from = src.bits + src.stride * row + sx + left;
      indices.set(u8.subarray(from, from + right - left), (dy + y) * WIDTH + dx + left);
    }
    displayed = src.table;
    dirty = true;
    return 1;
  }

  return {
    GetDC(hwnd) { return SCREEN; },
    ReleaseDC(hwnd, dc) { return 1; },
    BeginPaint(hwnd, ps) {
      u8.fill(0, ps, ps + 64);
      dv.setUint32(ps, SCREEN, true);
      dv.setInt32(ps + 16, WIDTH, true);
      dv.setInt32(ps + 20, HEIGHT, true);
      return SCREEN;
    },
    EndPaint(hwnd, ps) { return 1; },
    GetDeviceCaps(dc, index) {
      return ({ 8: WIDTH, 10: HEIGHT, 12: 8, 14: 1, 24: 20 })[index] ?? 0;
    },
    GetStockObject(id) { return STOCK + id; },
    FillRect(dc, rect, brush) {
      const x0 = Math.max(0, dv.getInt32(rect, true)), y0 = Math.max(0, dv.getInt32(rect + 4, true));
      const x1 = Math.min(WIDTH, dv.getInt32(rect + 8, true)), y1 = Math.min(HEIGHT, dv.getInt32(rect + 12, true));
      if (x0 < x1 && y0 < y1) {
        const color = [255, 7, 248, 247, 0][brush - STOCK] ?? 0;
        for (let y = y0; y < y1; y++) indices.fill(color, y * WIDTH + x0, y * WIDTH + x1);
        dirty = true;
      }
      return 1;
    },
    GetSystemPaletteUse(dc) { return 1; },
    GetSystemPaletteEntries(dc, start, count, p) {
      if (!p) return 256;
      const n = Math.max(0, Math.min(count, 256 - start));
      for (let i = 0; i < n; i++) dv.setUint32(p + 4 * i, defaultTable[start + i] & 0xffffff, true);
      return n;
    },
    CreatePalette(p) {
      const table = defaultTable.slice();
      colors(table, 0, dv.getUint16(p + 2, true), p + 4, false);
      palettes.set(++next, table);
      return next;
    },
    SelectPalette(dc, palette, background) {
      const old = selected;
      selected = palette;
      return old || STOCK + 15;
    },
    SetPaletteEntries(palette, start, count, p) {
      return colors(palettes.get(palette), start, count, p, false);
    },
    RealizePalette(dc) { return 0; },
    WinGRecommendDIBFormat(info) {
      u8.fill(0, info, info + 40);
      dv.setUint32(info, 40, true);
      dv.setInt32(info + 8, -1, true); // TMS multiplies the sign by its height at 0x4371dd.
      dv.setUint16(info + 12, 1, true);
      dv.setUint16(info + 14, 8, true);
      return 1;
    },
    WinGCreateDC() {
      dcBitmaps.set(++next, 0);
      return next;
    },
    WinGCreateBitmap(dc, info, out) {
      const b = bitmap(info);
      b.bits = host.alloc(b.stride * b.height);
      if (!b.bits) return 0;
      dv.setUint32(out, b.bits, true); // TMS packs this pointer at offset 10 of a 28-byte record.
      colors(b.table, 0, 256, info + 40, true);
      bitmaps.set(++next, b);
      return next;
    },
    SelectObject(dc, object) {
      const old = dcBitmaps.get(dc);
      dcBitmaps.set(dc, object);
      return old || STOCK + 21;
    },
    DeleteObject(object) {
      const b = bitmaps.get(object);
      if (b) host.free(b.bits);
      return +(bitmaps.delete(object) || palettes.delete(object));
    },
    DeleteDC(dc) { return +dcBitmaps.delete(dc); },
    WinGSetDIBColorTable(dc, start, count, p) {
      return colors(bitmaps.get(dcBitmaps.get(dc))?.table, start, count, p, true);
    },
    WinGBitBlt(dc, x, y, w, h, src, sx, sy) {
      return blit(bitmaps.get(dcBitmaps.get(src)), x | 0, y | 0, w | 0, h | 0, sx | 0, sy | 0);
    },
    // The non-WinG path at 0x436f3e always calls this with equal extents.
    StretchDIBits(dc, x, y, w, h, sx, sy, sw, sh, bits, info, usage, rop) {
      if (w !== sw || h !== sh || rop !== 0xcc0020) return 0;
      const b = bitmap(info);
      b.bits = bits;
      if (usage === 0) colors(b.table, 0, 256, info + 40, true);
      else b.table = palettes.get(selected) ?? defaultTable;
      return blit(b, x | 0, y | 0, w | 0, h | 0, sx | 0, b.height - (sy | 0) - h) * h;
    },
    LoadCursorA(instance, id) { return id; },
    SetCursor(id) {
      const old = cursor;
      cursor = id;
      if (cursorSize && old !== cursor) updateCursor();
      return old;
    },
    ShowCursor(show) {
      visibility += show ? 1 : -1;
      if (cursorSize) updateCursor();
      return visibility >>> 0;
    },
    ClipCursor(rect) { return 1; }, // Only called with NULL on exit.
  };
}

