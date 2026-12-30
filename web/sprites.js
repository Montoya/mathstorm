// Decompiled inner loops of the two 8-bit stamp routines, 0x4392a8 and
// 0x4395dc. Their translated prologues clip rows and choose DIB orientation.
// A row is composed of transparent skips, constant fills and literal colors.
export function stampRows(u8, source, dest, pitch, width, rows, mirrored) {
  const step = mirrored ? -1 : 1;
  for (let y = 0; y < rows; y++, dest += pitch) {
    let out = mirrored ? dest + width - 1 : dest;
    for (let remaining = width; remaining > 0;) {
      const op = u8[source++];
      if (op === undefined) throw new RangeError('Stamp outside game data');
      let length = op;
      if (op === 0) {
        length = u8[source++];
      } else if (op === 255) {
        const color = u8[source++];
        length = u8[source++];
        const start = mirrored ? out - length + 1 : out;
        u8.fill(color, start, start + length);
      } else if (mirrored) {
        for (let i = 0; i < length; i++) u8[out - i] = u8[source++];
      } else {
        u8.copyWithin(out, source, source + length);
        source += length;
      }
      remaining -= length;
      out += step * length;
    }
  }
  return source;
}
