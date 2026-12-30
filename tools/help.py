"""Read the WinHelp 3.1 streams in the supplied STORM.HLP."""
import base64
from bisect import bisect_right
import json
from pathlib import Path
import shutil
import struct
import subprocess
import zlib


def word(data, pos):
    return struct.unpack_from('<H', data, pos)[0]


def dword(data, pos):
    return struct.unpack_from('<I', data, pos)[0]


def leaf(tree):
    # All three B-trees in this pressing have a single leaf page.
    if word(tree, 0) != 0x293b or word(tree, 32) != 1:
        raise ValueError('Unexpected WinHelp directory')
    pos = 38 + 8
    for _ in range(word(tree, 40)):
        yield pos
        if tree[6:8] == b'L4':
            pos += 8
        elif tree[6:8] == b'Lz':
            pos = tree.index(0, pos + 4) + 1
        elif tree[6:8] == b'z4':
            pos = tree.index(0, pos) + 5
        else:
            raise ValueError('Unknown WinHelp directory format')


def streams(data):
    def content(offset):
        return data[offset + 9:offset + 9 + dword(data, offset + 4)]
    directory = content(dword(data, 4))
    result = {}
    for pos in leaf(directory):
        end = directory.index(0, pos)
        result[directory[pos + 1:end].decode('ascii')] = content(dword(directory, end + 1))
    return result


def picture(stream):
    """Unpack the HLP run-length stream and its embedded WMF StretchDIB."""
    base = dword(stream, 4)
    if stream[base:base + 2] != b'\x08\x01':
        raise ValueError('Unexpected help graphic')
    pos = base + dword(stream, base + 13)
    end = pos + (word(stream, base + 9) >> 1)
    wmf = bytearray()
    while pos < end:
        n = stream[pos]
        pos += 1
        if n & 128:
            wmf += stream[pos:pos + (n & 127)]
            pos += n & 127
        else:
            wmf += stream[pos:pos + 1] * n
            pos += 1
    pos = 18
    while word(wmf, pos + 4) != 0x0f43:
        size = dword(wmf, pos)
        if size < 3:
            raise ValueError('Missing StretchDIB')
        pos += size * 2
    dib = pos + 28
    size, width, height, planes, bits, mode = struct.unpack_from('<IIIHHI', wmf, dib)
    if (size, planes, bits) != (40, 1, 8) or mode not in (0, 1):
        raise ValueError('Unexpected help bitmap')
    pos = dib + 40
    palette = [wmf[i:i + 3][::-1] for i in range(pos, pos + 1024, 4)]
    pos += 1024
    if mode == 0:
        stride = (width + 3) & ~3
        rows = [wmf[i:i + width] for i in range(pos, pos + stride * height, stride)]
    else:
        # BI_RLE8. Runs are bottom-up, literal groups are word-aligned.
        rows = [bytearray(width) for _ in range(height)]
        x = y = 0
        while y < height:
            count, value = wmf[pos:pos + 2]
            pos += 2
            if count:
                rows[y][x:x + count] = bytes([value]) * count
                x += count
            elif value == 0:
                x, y = 0, y + 1
            elif value == 1:
                break
            elif value == 2:
                x += wmf[pos]
                y += wmf[pos + 1]
                pos += 2
            else:
                rows[y][x:x + value] = wmf[pos:pos + value]
                pos += value + value % 2
                x += value

    def chunk(tag, payload):
        return struct.pack('>I', len(payload)) + tag + payload + struct.pack('>I', zlib.crc32(tag + payload))
    pixels = b''.join(b'\0' + b''.join(palette[c] for c in row) for row in reversed(rows))
    if len(pixels) != (width * 3 + 1) * height:
        raise ValueError('Invalid bitmap length')
    header = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b'')
    return base64.b64encode(png).decode('ascii')


def paragraph(fmt, text, links):
    # Compact signed dimensions in half-points. The low bit distinguishes
    # a two-byte value from a one-byte value.
    pos = 7 + (fmt[2] & 1)
    flags = word(fmt, pos)
    pos += 2
    metrics = {}
    for bit in (2, 4, 8, 16, 32, 64, 128, 256):
        if flags & bit:
            value = word(fmt, pos) - 0x8000 if fmt[pos] & 1 else fmt[pos] - 0x80
            metrics[bit] = value >> 1
            pos += 1 + (fmt[pos] & 1)
    left = metrics.get(16, 0) + metrics.get(64, 0)
    tabs = []
    if flags & 512:
        count = (fmt[pos] - 128) >> 1
        pos += 1
        for _ in range(count):
            tabs.append(word(fmt, pos) >> 1)
            pos += 2
    row = [[]]
    font = 5
    target = None
    # Each NUL in the text stream corresponds to one formatting command.
    for value in text.decode('cp1252').split('\0')[:-1]:
        if value:
            run = {'text': value, 'font': font}
            if target is not None:
                run['link'] = target
            row[-1].append(run)
        op = fmt[pos]
        pos += 1
        if op == 0x80:
            font = word(fmt, pos)
            pos += 2
        elif op in (0x81, 0x82, 0xff):
            if any(isinstance(run, int) or run['text'].strip() for cell in row for run in cell):
                while not row[-1]:
                    row.pop()
                stops = [left] + tabs[:len(row) - 1]
                columns = [b - a for a, b in zip(stops, stops[1:])]
                if len(columns) != len(row) - 1 or any(w <= 0 for w in columns):
                    raise ValueError('Invalid help tab stops')
                yield dict(cells=row, left=left, right=metrics.get(32, 0),
                           top=metrics.get(2, 0), columns=columns)
            row = [[]]
        elif op == 0x83:
            row.append([])
        elif op == 0x86:
            row[-1].append(word(fmt, pos + 6))
            pos += 8
        elif op == 0xe3:
            target = links[dword(fmt, pos)]
            pos += 4
        elif op == 0x89:
            target = None
        else:
            raise ValueError(f'Unknown help command {op:#x}')
    if pos != len(fmt):
        raise ValueError('Incomplete help record')


def decode(data):
    files = streams(data)
    titles = files['TTLBTREE']
    offsets = [dword(titles, p) for p in leaf(titles)]

    def mapping(stream, positions):
        return {dword(stream, p): bisect_right(offsets, dword(stream, p + 4)) - 1 for p in positions}
    contexts = files['CTXOMAP']
    ids = mapping(contexts, range(2, len(contexts), 8))
    links = mapping(files['CONTEXT'], leaf(files['CONTEXT']))
    topics = []
    stream = files['TOPIC']
    address = 12
    while address != 0xffffffff:
        # Addresses reserve 14 bits per block. This HLP uses 4 KiB blocks,
        # each with 12 bytes of links that must be skipped on crossings.
        block, index = divmod(address, 1 << 14)
        p = block * 4096 + index
        length, n, _, address, split, kind = struct.unpack_from('<IIIIIB', stream, p)
        cut = min(length, 4096 - index)
        record = stream[p:p + cut] + stream[p + cut + 12:p + length + 12]
        text = record[split:]
        if len(text) != n:
            raise ValueError('Unexpected help compression')
        if kind == 2:
            topics.append({'title': text.decode('cp1252'), 'rows': []})
        elif kind == 0x20:
            topics[-1]['rows'].extend(paragraph(record[21:split], text, links))
        else:
            raise ValueError(f'Unknown help record {kind}')
    images = [picture(files[f'bm{i}']) for i in range(sum(k.startswith('bm') for k in files))]
    title = files['SYSTEM'][16:].split(b'\0')[0].decode('cp1252')
    return dict(title=title, contexts=ids, topics=topics, images=images)


def build_help(iso, out):
    tar = shutil.which('bsdtar') or shutil.which('tar')
    source = subprocess.check_output([tar, 'xOf', iso, 'STORM.HLP'])
    (out / 'help.json').write_text(json.dumps(decode(source), separators=(',', ':')))


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    build_help(root / 'TMSWINCD.ISO', root / 'web/game')
