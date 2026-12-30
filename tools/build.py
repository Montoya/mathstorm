"""Build the web copy from the local Windows CD. No installer or Windows code is run."""
from hashlib import sha256
from pathlib import Path
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web/game"
WORK = ROOT / ".work"
BASE = 0x400000
EXE_HASH = "3b0be27deb7a30faf5b3319f83a8a5006351261b65a035850ad9454440845652"
ISO_HASH = "3bb3d877689d71b2041cf873b2a994fd30afedef77e89159e81607a33fee768c"


def extract(iso):
    digest = sha256()
    with iso.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != ISO_HASH:
        raise ValueError("This translator targets the TMSWINCD 1998 pressing. See README.")
    tar = shutil.which('bsdtar')
    if not tar:
        raise RuntimeError('Install bsdtar (libarchive) to extract ISO 9660 images.')
    with tempfile.TemporaryDirectory(dir=WORK) as staging:
        subprocess.run([tar, 'xf', iso, '-C', staging, 'DATA'], check=True)
        files = sorted(p for p in (Path(staging) / 'DATA').rglob('*') if p.is_file())
        for f in files:
            shutil.copyfile(f, OUT / f.name)
    exe = WORK / 'TMS32.EXE'
    exe.write_bytes(subprocess.check_output([tar, 'xOf', iso, 'TMS32.EXE']))
    for src in ('INSTALL/AUTO256.BMP','TMSCD.ICO'):
        (OUT / Path(src).name).write_bytes(subprocess.check_output([tar, 'xOf', iso, src]))
    return sorted(f.name for f in files)


class Image:
    def __init__(self, data):
        if sha256(data).hexdigest() != EXE_HASH:
            raise ValueError('Unknown executable')
        pe = struct.unpack_from('<I', data, 60)[0]
        opt = pe + 24
        self.entry = BASE + struct.unpack_from('<I', data, opt+16)[0]
        size = struct.unpack_from('<I', data, opt+56)[0]
        self.mem = bytearray(size)
        self.mem[:1024] = data[:1024]
        sections = opt + struct.unpack_from('<H', data, pe+20)[0]
        for i in range(struct.unpack_from('<H', data, pe+6)[0]):
            name, length, rva, n, offset = struct.unpack_from('<8sIIII', data, sections+i*40)
            self.mem[rva:rva+n] = data[offset:offset+n]
            if name.startswith(b'.text'):
                self.code = range(BASE+rva, BASE+rva+length)
        self.imports = {}
        self.resources = {}
        self.targets = {self.entry}
        self.read_imports(self.u32(opt+104))
        self.read_resources(self.u32(opt+112))
        self.read_relocs(self.u32(opt+136), self.u32(opt+140))

    def u32(self, offset):
        return struct.unpack_from('<I', self.mem, offset)[0]

    def string(self, offset):
        return self.mem[offset:self.mem.index(0, offset)].decode('ascii')

    def read_relocs(self, p, n):
        end = p+n
        while p < end:
            page = self.u32(p)
            size = self.u32(p+4)
            if not size:
                break
            for (entry,) in struct.iter_unpack('<H', self.mem[p+8:p+size]):
                if entry >> 12 == 3:
                    address = self.u32(page + (entry & 4095))
                    if address in self.code:
                        self.targets.add(address)
            p += size

    def read_imports(self, p):
        while self.u32(p+12):
            name = self.string(self.u32(p+12))
            iat = self.u32(p+16)
            thunk = self.u32(p) or iat
            while self.u32(thunk):
                entry = self.u32(thunk)
                self.imports[BASE+iat] = (f'{name}#{entry & 65535}' if entry >> 31
                                          else self.string(entry+2))
                thunk += 4
                iat += 4
            p += 20

    def read_resources(self, base):
        def walk(p, path):
            count = sum(struct.unpack_from('<HH', self.mem, p+12))
            for i in range(count):
                key, value = struct.unpack_from('<II', self.mem, p+16+i*8)
                if value >> 31:
                    walk(base + (value & 0x7fffffff), path+[str(key)])
                else:
                    self.resources['/'.join(path)] = BASE + self.u32(base+value)
        walk(base, [])


def disassemble(exe, image):
    # LLVM's linear sweep also disassembles jump tables. Re-decode from known
    # instruction boundaries when the sweep crosses a target in the table.
    tool = shutil.which('llvm-objdump') or shutil.which('objdump')
    if not tool or 'LLVM' not in subprocess.check_output([tool,'--version'], text=True):
        raise RuntimeError('The translator requires LLVM objdump with Intel syntax.')
    instructions = {}
    def decode(*opts):
        data = subprocess.check_output([tool, '-d', '-M', 'intel', *opts, exe], text=True)
        for line in data.splitlines():
            match = re.match(r'^\s*([0-9a-f]+):\s+((?:[0-9a-f]{2}\s+)+)(\S.*)', line)
            if not match:
                continue
            pc = int(match[1], 16)
            length = len(bytes.fromhex(match[2]))
            asm = match[3].split(' <.text')[0].strip().lower()
            op, *rest = asm.split(None, 1)
            args = rest[0] if rest else ''
            if op in ('rep', 'repne', 'repe'):
                op += '_' + args.split()[0]
                args = ''
            instructions.setdefault(pc, (pc+length, op, args))
    decode()
    visited = {}
    # Absolute references used as indexed memory operands address inline
    # lookup tables, not executable blocks. The table entries remain roots.
    tables = {int(m[1], 16) for _, _, arg in instructions.values()
              if (m := re.search(r'\+ (0x4[0-9a-f]{5})\]', arg))}
    starts = image.targets - tables
    todo = list(starts)
    while todo:
        pc = todo.pop()
        while pc in image.code and pc not in visited:
            if pc not in instructions:
                decode(f'--start-address={pc:#x}', f'--stop-address={pc+512:#x}')
            nxt, op, args = visited[pc] = instructions[pc]
            if op.startswith(('j', 'loop')) or op == 'call':
                if args.startswith('0x'):
                    dest = int(args.split()[0], 16)
                    starts.add(dest)
                    todo.append(dest)
                if op != 'jmp':
                    starts.add(nxt)
            if op in ('jmp','ret','int3','<unknown>'):
                break
            pc = nxt
    from recover import recover
    recover(image, visited, WORK)
    return visited, starts


def build():
    WORK.mkdir(exist_ok=True)
    OUT.mkdir(exist_ok=True)
    if '--translate-only' not in sys.argv:
        from help import build_help
        iso = ROOT / 'TMSWINCD.ISO'
        files = extract(iso)
        build_help(iso, OUT)
        from recover import catalog_resources
        catalog_resources(OUT, WORK)
    else:
        files = json.loads((OUT/'manifest.json').read_text())['files']
    exe = WORK / 'TMS32.EXE'
    image = Image(exe.read_bytes())
    (OUT/'image.bin').write_bytes(image.mem)
    manifest = dict(entry=image.entry, imports=image.imports, resources=image.resources,
                    files=files)
    (OUT/'manifest.json').write_text(json.dumps(manifest, indent=2))
    code, starts = disassemble(exe, image)
    print(f'{len(code)} reachable instructions, {len(starts)} block starts')
    from translate import generate
    js = (ROOT/'tools/runtime.js').read_text().replace('// INSERT BLOCKS', generate(code, starts))
    (OUT/'tms.js').write_text(js)


if __name__ == '__main__':
    build()
