"""Lift TMS32's reachable x86 basic blocks to static ES module functions.

Keep original virtual addresses for indirect calls, jump tables and debugging.
An unsupported instruction is a build error, never a silently skipped operation.
"""
import re

REGS = 'eax ebx ecx edx esi edi esp ebp'.split()
PARTS = {r[1:]: (r, 16, 0) for r in REGS}
for r in REGS[:4]:
    PARTS[r[1]+'l'] = r, 8, 0
    PARTS[r[1]+'h'] = r, 8, 8

COND = dict(e='zf', ne='!zf', b='cf', ae='!cf', a='!cf&&!zf', be='cf||zf',
            s='sf', ns='!sf', l='sf!==of', ge='sf===of', g='!zf&&sf===of',
            le='zf||sf!==of', ecxz='ecx===0')


class Operand:
    def __init__(self, name):
        self.name = name
        self.bits = 32
        self.addr = None
        if name in REGS:
            self.val = name
        elif name in PARTS:
            r, self.bits, shift = PARTS[name]
            self.val = f'(({r}>>>{shift})&{(1<<self.bits)-1})'
        elif '[' in name:
            self.bits = {'byte':8, 'word':16, 'dword':32, 'qword':64}.get(name.split()[0],32)
            addr = name.split('[')[1].split(']')[0].replace(' ', '')
            if 'fs:' in name:
                addr = '0x10000+' + addr
            if not re.fullmatch(r'[0-9a-fxspibd+*\-]+', addr):
                raise ValueError(name)
            self.addr = f'(({addr})>>>0)'
            self.val = f'r{self.bits}({self.addr})'
        else:
            self.val = hex(int(name, 0))

    def put(self, expr):
        if self.addr:
            return f'w{self.bits}({self.addr},{expr});'
        if self.name in PARTS:
            r, n, shift = PARTS[self.name]
            mask = (1<<n)-1
            return f'{r}=(({r}&~{mask<<shift})|((({expr})&{mask})<<{shift}))>>>0;'
        assert self.name in REGS
        return f'{self.name}=({expr})>>>0;'


def translate(pc, nxt, op, args):
    simple = {
        'wait':'', 'nop':'', 'leave':'esp=ebp;ebp=pop();', 'cdq':'edx=eax>>>31?0xffffffff:0;',
        'cld':'direction=1;', 'std':'direction=-1;', 'stc':'cf=true;', 'clc':'cf=false;',
        'sahf':'zf=!!(eax&0x4000);cf=!!(eax&0x100);sf=!!(eax&0x8000);',
        'fldz':'fp=0;', 'lodsb':Operand('al').put('r8(esi)')+'esi+=direction;',
        'repne_scasb':'scan();', 'rep_cmpsb':'compareBytes();',
    }
    if op in simple:
        return simple[op]
    string = re.fullmatch(r'(rep_)?(movs|stos)([bwd])', op)
    if string:
        size = dict(b=1,w=2,d=4)[string[3]]
        method = 'copy' if string[2]=='movs' else 'fill'
        return f'{method}({size},ecx);ecx=0;' if string[1] else f'{method}({size},1);'
    if op == 'ret':
        return f'return pop({args});'
    operands = [Operand(s.strip()) for s in args.split(',')]
    a = operands[0]
    x = a.val
    b = operands[1] if len(operands)>1 else None
    y = b.val if b else '1'
    n = a.bits
    if op == 'mov' or op == 'movzx':
        return a.put(y)
    if op == 'movsx':
        shift = 32-b.bits
        return a.put(f'({y}<<{shift})>>{shift}')
    if op == 'lea':
        return a.put(b.addr)
    if op == 'push':
        return f'push({x});'
    if op == 'pop':
        return a.put('pop()')
    if op == 'xchg':
        return f'tmp={x};'+a.put(y)+b.put('tmp')
    if op == 'call':
        return f'tmp={x};push({nxt:#x});return tmp;'
    if op == 'jmp':
        return f'return {x};'
    if op.startswith('j'):
        return f'return ({COND[op[1:]]})?{x}:{nxt:#x};'
    if op.startswith('set'):
        return a.put(f'+({COND[op[3:]]})')
    if op in ('test','cmp'):
        return f'logic({x}&{y},{n});' if op=='test' else f'sub({x},{y},{n});'
    if op in ('add','sub','sbb','adc','inc','dec','neg'):
        if op == 'neg':
            return a.put(f'sub(0,{x},{n})')
        fn = 'add' if op in ('adc','add','inc') else 'sub'
        opt = dict(sbb=',+cf',adc=',+cf',inc=',0,true',dec=',0,true').get(op,'')
        return a.put(f'{fn}({x},{y},{n}{opt})')
    if op in ('xor','and','or'):
        symbol = {'xor':'^', 'and':'&', 'or':'|'}[op]
        return a.put(f'logic({x}{symbol}{y},{n})')
    if op == 'not':
        return a.put('~'+x)
    if op in ('shl','shr','sar','ror','rcr'):
        return a.put(f"shift('{op}',{x},{y},{n})")
    if op == 'imul':
        lhs, rhs = (y,operands[2].val) if len(operands)==3 else (x,y)
        return a.put(f'Math.imul({lhs},{rhs})')
    if op=='mul':
        return f'multiply({x});'
    if op in ('div','idiv'):
        return f'divide({x},{str(op=="idiv").lower()});'
    if op.startswith('f'):
        f = f'dv.getFloat{n}({a.addr},true)'
        return {'fild':f'fp={x}|0;', 'fld':f'fp={f};',
                'fcomp':f'tmp={f};status=fp<tmp?256:fp===tmp?16384:0;',
                'fmul':f'fp*={f};', 'fidiv':f'fp/=({x}|0);', 'fdiv':f'fp/={f};',
                'fsubr':f'fp={f}-fp;', 'fnstsw':a.put('status'),
                'fst':f'dv.setFloat{n}({a.addr},fp,true);',
                'fstp':f'dv.setFloat{n}({a.addr},fp,true);',
                'fistp':f'dv.setBigInt64({a.addr},BigInt(Math.trunc(fp)),true);',
                'fnstcw':a.put('control'), 'fldcw':f'control={x};'}[op]
    raise ValueError(f'Unsupported {op}')


def generate(code, starts):
    blocks = []
    for start in sorted(starts):
        if start not in code:
            continue
        pc = start
        lines = [f'blocks[{start-0x400000:#x}] = function b{start:x}() {{']
        while True:
            nxt, op, args = code[pc]
            try:
                line = translate(pc, nxt, op, args)
            except Exception as e:
                raise ValueError(f'{pc:#x} {op} {args}') from e
            if line:
                lines.append('  '+line)
            if op.startswith('j') or op in ('ret','call'):
                break
            if nxt in starts:
                lines.append(f'  return {nxt:#x};')
                break
            pc = nxt
        lines.append('};')
        blocks.append('\n'.join(lines))
    return '\n'.join(blocks)

