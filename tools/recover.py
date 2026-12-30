"""Recover call sites and original C/C++ assertion references for this build."""
import json
import re
from collections import defaultdict

# Descriptive labels inferred from callers, code and surviving resources.
# Addresses are preferred virtual addresses in the TMS32 image.
LABELS = {
    0x441b84: 'WinMainCRTStartup',
    0x42dd50: 'WinMain',
    0x42dea7: 'pumpMessages',
    0x42df4f: 'shutdownGame',
    0x42e07c: 'idleUpdate',
    0x42efa3: 'windowProc',
    0x42f7c1: 'createGameWindow',
    0x42f605: 'toggleMenu',
    0x42e0f1: 'keyOrContextHelp',
    0x42a41d: 'customizationDialogProc',
    0x412320: 'savePlayerState',
    0x4123dd: 'restorePlayerState',
    0x425405: 'saveRoomState',
    0x40898e: 'saveSeekerState',
    0x41267e: 'switchScene',
    0x41336a: 'currentScene',
    0x41337f: 'readPlayers',
    0x41366f: 'writePlayer',
    0x41399f: 'initSaveHeader',
    0x4139e2: 'validateSaveHeader',
    0x413a8b: 'clearPlayer',
    0x40aa45: 'openMovie',
    0x4051dc: 'playSoundResource',
    0x4057f8: 'streamMusic',
    0x413f83: 'updateCursor',
    0x40a77d: 'applyTripAndRank',
    0x408de4: 'getPreviousTotal',
    0x408e22: 'getTripCount',
    0x408e6e: 'getRank',
    0x437d2d: 'presentDirtyTiles',
    0x439098: 'drawStamp',
    0x4393bd: 'drawMirroredStamp',
    0x4404b0: 'timeInCentiseconds',
    0x440c1a: 'srand',
    0x440c24: 'rand',
    0x440ce2: 'assertionFailure',
    0x440c44: 'strcat',
    0x440c48: 'strcpy',
    0x440f53: 'fopen',
    0x440df9: 'fread',
    0x441176: 'fwrite',
    0x440fb5: 'fseek',
}
# 0x412d54 dispatches using a jump table. For scenes 0..4 and 6 the
# F1 handler at 0x42e1f9 identifies each scene with a WinHelp context.
SCENES = {0:'Store', 1:'Time Igloo', 2:'Gold Room', 3:'Crystal Cave',
          4:'Icy Gate', 6:'Sign-In', 8:'Opening', 10:'Ending or parachute',
          11:'Return after descent', 14:'Mountain path or elf question'}


def recover(image, code, work):
    addresses = sorted(code)
    assertions = {}
    refs = defaultdict(list)
    labels = dict(LABELS)
    for index, scene in SCENES.items():
        dest = image.u32(0x12d5b + index*4)
        labels[dest] = f'Scene {index} ({scene})'
    for i, pc in enumerate(addresses):
        nxt, op, args = code[pc]
        if op == 'call' and args == '0x440ce2':
            # _assert(expr, file, line) takes three adjacent immediate pushes.
            line, name, expr = [int(code[k][2],0) for k in addresses[i-3:i]]
            path = image.string(name-0x400000).split('\\')[-1]
            assertions[pc] = dict(file=path, line=line, expression=image.string(expr-0x400000))
        if op in ('call','jmp'):
            direct = re.fullmatch('0x[0-9a-f]+', args)
            slot = re.fullmatch(r'dword ptr \[(0x[0-9a-f]+)\]', args)
            if direct and op=='call':
                addr = int(args,16)
                refs[f'{addr:06x}'].append(f'{pc:06x}')
            elif slot and int(slot[1],16) in image.imports:
                refs[image.imports[int(slot[1],16)]].append(f'{pc:06x}')

    with (work/'tms32.asm').open('w') as f:
        for pc in addresses:
            _, op, args = code[pc]
            if pc in labels:
                f.write(f'\n; {labels[pc]}\n')
            note = ''
            if pc in assertions:
                item=assertions[pc]
                note = '  ; {file}:{line} assert({expression})'.format(**item)
            elif op in ('call','jmp') and args.startswith('0x'):
                name = labels.get(int(args,16))
                if name:
                    note = '  ; ' + name
            elif op in ('call','jmp') and args.startswith('dword ptr [0x'):
                name = image.imports.get(int(args[11:-1],16))
                if name:
                    note = '  ; ' + name
            f.write(f'{pc:06x}  {op:10} {args}{note}\n')
    info = dict(labels={f'{k:06x}':v for k,v in labels.items()},
                callers=refs, assertions={f'{k:06x}':v for k,v in assertions.items()})
    (work/'references.json').write_text(json.dumps(info,indent=2,sort_keys=True))
    print(f'Recovered {len(assertions)} assertions from {len({a["file"] for a in assertions.values()})} source files')


def catalog_resources(folder, work):
    """Index each named NE resource, leaving the original padding intact."""
    import struct
    catalog = {}
    for path in sorted(folder.glob('TMS*.DAT')):
        b = path.read_bytes()
        def word(offset):
            return struct.unpack_from('<H', b, offset)[0]
        ne, = struct.unpack_from('<I', b, 0x3c)
        if b[ne:ne+2] != b'NE':
            raise ValueError(f'Unknown resource container {path}')
        table = ne + word(ne+0x24)
        shift = word(table)
        pos = table + 2
        records = {}
        while word(pos):
            kind, count = struct.unpack_from('<HH', b, pos)
            pos += 8
            for i in range(count):
                offset, size, flags, resource = struct.unpack_from('<HHHH', b, pos)
                pos += 12
                records[kind,resource & 0x7fff] = (offset<<shift, size<<shift)
        # RT_NAMETABLE preserves the game's own tags such as ASEQ and LIPS.
        p, length = records.pop((0x800f,1))
        end = p + length
        named = {}
        while p+6 <= end and word(p):
            size, kind, resource = struct.unpack_from('<HHH',b,p)
            tag = b[p+6:p+size].split(b'\0')[0].decode('ascii')
            offset, allocated = records.pop((kind,resource))
            if offset+allocated > len(b):
                raise ValueError(f'Invalid range for {tag} {resource}')
            named.setdefault(tag,{})[resource] = [offset,allocated]
            p += size
        if records:
            raise ValueError(f'Unresolved records in {path.name}')
        catalog[path.name] = named
        print(path.name, ', '.join(f'{tag} {len(ids)}' for tag,ids in named.items()))
    (work/'resources.json').write_text(json.dumps(catalog,indent=2))
