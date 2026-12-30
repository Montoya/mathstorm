"""Package the local web build for browsers that block modules over file:."""
from base64 import b64encode
import gzip
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'web'
GAME = WEB / 'game'
OUTPUT = ROOT / 'TreasureMathstorm.html'


def bundle(entry):
    # This project uses named ES exports without aliases or cyclic dependencies.
    # Isolate module-private variables, retaining each public name exactly once.
    seen = set()
    modules = []
    exported = set()

    def visit(p):
        p = p.resolve()
        if p in seen:
            return
        seen.add(p)
        code = p.read_text()
        imports = r"^import \{.*?\} from ['\"](.+?)['\"];\s*$"
        for path in re.findall(imports, code, re.M):
            visit(p.parent / path)
        code = re.sub(imports, '', code, flags=re.M)
        names = re.findall(r'^export (?:async )?(?:function|class|const) (\w+)', code, re.M)
        if set(names) & exported:
            raise ValueError('Duplicate public name in ' + p.name)
        exported.update(names)
        code = re.sub('^export ', '', code, flags=re.M)
        if names:
            fields = '{' + ','.join(names) + '}'
            code = f'const {fields} = (()=>{{\n{code}\nreturn {fields};\n}})();'
        modules.append(code)
    visit(entry)
    return '\n'.join(modules)


def package():
    html = (WEB/'index.html').read_text()
    for name in ['style.css','dialogs.css']:
        tag = f'<link rel="stylesheet" href="./{name}">'
        html = html.replace(tag, '<style>\n'+(WEB/name).read_text()+'</style>')
    for name, mime in [('AUTO256.BMP','image/bmp'),('TMSCD.ICO','image/x-icon')]:
        data = b64encode((GAME/name).read_bytes()).decode('ascii')
        html = html.replace('./game/'+name, f'data:{mime};base64,{data}')
    before, after = html.split('<script type="module" src="./main.js"></script>')
    manifest = json.loads((GAME/'manifest.json').read_text())
    files = ['manifest.json','image.bin',*manifest['files']]
    if (GAME/'help.json').exists():
        files.append('help.json')
    js = bundle(WEB/'main.js')
    if '</script' in js.lower():
        raise ValueError('Unescaped script terminator')
    scratch = OUTPUT.with_suffix('.html.tmp')
    with scratch.open('w') as out:
        out.write(before)
        for name in files:
            compressed = gzip.compress((GAME/name).read_bytes(),compresslevel=4,mtime=0)
            data = b64encode(compressed).decode('ascii')
            out.write(f'<script type="application/octet-stream" id="asset-{name}">{data}</script>\n')
        out.write('<script type="module">\n'+js+'</script>\n'+after)
    scratch.replace(OUTPUT)
    print(f'Wrote {OUTPUT.name} ({OUTPUT.stat().st_size/1048576:.1f} MiB)')


if __name__ == '__main__':
    package()
