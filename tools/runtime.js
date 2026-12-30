import { rankForTotal, descentBranch } from '../progression.js';
import { stampRows } from '../sprites.js';

// Build template for the translated TMS32 module. Original pointers and Win32
// structures live in a little-endian byte buffer. Every translated function
// returns the address of the next block, including across browser frame yields.
export function createProgram(host, manifest, imports, framePointer=0) {
  const { u8, dv } = host;
  const r8 = p => dv.getUint8(p);
  const r16 = p => dv.getUint16(p,true);
  const r32 = p => dv.getUint32(p,true);
  const w8 = (p,v) => dv.setUint8(p,v);
  const w16 = (p,v) => dv.setUint16(p,v,true);
  const w32 = (p,v) => dv.setUint32(p,v,true);
  let eax=0, ebx=0, ecx=0, edx=0, esi=0, edi=0, ebp=framePointer, esp=0x3ffff0;
  let zf=false, cf=false, sf=false, of=false, direction=1;
  let tmp, fp=0, status=0, control=0x27f;
  let pc = manifest.entry;
  w32(0x10000, 0xffffffff); // FS:[0] exception chain terminator

  function push(x) { esp-=4; w32(esp,x); }
  function pop(extra=0) { const v=r32(esp); esp+=4+extra; return v; }
  function mask(x,n) { return n===32 ? x>>>0 : x&((1<<n)-1); }
  function flags(x,n) {
    const v = mask(x,n);
    zf = v===0;
    sf = !!(v & (1<<(n-1)));
    return v;
  }
  function add(a,b,n,carry=0,keep=false) {
    const v=mask(a,n)+mask(b,n)+carry;
    if (!keep) cf=v>mask(-1,n);
    of=!!(~(a^b)&(a^v)&(1<<(n-1)));
    return flags(v,n);
  }
  function sub(a,b,n,carry=0,keep=false) {
    const v=mask(a,n)-mask(b,n)-carry;
    if (!keep) cf=v<0;
    of=!!((a^b)&(a^v)&(1<<(n-1)));
    return flags(v,n);
  }
  function logic(x,n) { cf=of=false; return flags(x,n); }
  function shift(op,x,k,n) {
    k &= 31;
    if (!k) return x;
    if (op==='ror' || op==='rcr') {
      const high=op==='ror' ? x<<(n-k) : +cf<<(n-1);
      cf=!!(x & (1<<(k-1)));
      return mask(high|(x>>>k),n);
    }
    if (op==='shl') {
      cf=!!(x&(1<<(n-k)));
      const v=flags(x<<k,n);
      of=sf!==cf;
      return v;
    }
    cf=!!(x&(1<<(k-1)));
    of=op==='shr' && !!(x&(1<<(n-1)));
    return flags(op==='shr' ? x>>>k : (x<<(32-n))>>(32-n)>>k,n);
  }
  function multiply(v) {
    const wide=BigInt(eax)*BigInt(v);
    eax=Number(wide&0xffffffffn);
    edx=Number(wide>>32n);
    cf=of=edx!==0;
  }
  function divide(v,signed) {
    if (!v) throw new Error('Divide by zero');
    const num=(signed ? edx|0 : edx)*4294967296+eax;
    const den=signed ? v|0 : v;
    if (Number.isSafeInteger(num)) {
      edx=(num%den)>>>0;
      eax=(num/den)>>>0;
    } else {
      const wide=(BigInt(signed ? edx|0 : edx)<<32n)+BigInt(eax);
      edx=Number(wide%BigInt(den))>>>0;
      eax=Number(BigInt.asUintN(32,wide/BigInt(den)));
    }
  }
  function copy(size,count) {
    if (!count) return;
    const bytes=size*count, delta=(direction===1 ? 0 : size-bytes);
    // REP MOVS is used both for memmove and for propagating repeated pixels.
    if ((edi-esi)*direction>0 && Math.abs(edi-esi)<bytes) {
      for (let i=0;i<count;i++) {
        u8.copyWithin(edi,esi,esi+size);
        edi+=direction*size; esi+=direction*size;
      }
      return;
    }
    u8.copyWithin(edi+delta,esi+delta,esi+delta+bytes);
    edi+=direction*bytes; esi+=direction*bytes;
  }
  function fill(size,count) {
    if (size===1 && direction===1) {
      u8.fill(eax,edi,edi+count);
      edi+=count;
      return;
    }
    for (let i=0;i<count;i++) {
      if (size===4) w32(edi,eax);
      else w8(edi,eax);
      edi+=direction*size;
    }
  }
  function scan() {
    while (ecx) {
      sub(eax,r8(edi),8);
      edi+=direction; ecx--;
      if (zf) break;
    }
  }
  function compareBytes() {
    while (ecx) {
      sub(r8(esi),r8(edi),8);
      esi+=direction; edi+=direction; ecx--;
      if (!zf) break;
    }
  }

  const blocks = new Array(0x54000);
  // INSERT BLOCKS

  // Retain the original blocks for differential tests against the direct port.
  function stamp(mirrored) {
    const y=dv.getInt32(ebp-0x20,true), end=dv.getInt32(ebp-0x14,true);
    const src=stampRows(u8,r32(ebp+16),r32(ebp-24),dv.getInt16(ebp-28,true),
                        r16(ebp-8),end-y,mirrored);
    w32(ebp+16,src);
    eax=Math.max(y,end)>>>0;
    sub(end,eax,32);
    return mirrored ? 0x4396f7 : 0x4393b8;
  }
  if (!host.referenceStamps) {
    blocks[0x392a8]=()=>stamp(false);
    blocks[0x395dc]=()=>stamp(true);
  }

  if (!host.referenceProgression) {
    blocks[0xa7c7]=()=>{
      ecx=r32(0x4481c4)*4;
      edx=r32(ebp-16);
      w32(ebp-12,rankForTotal(dv,edx|0,ecx/4));
      return 0x40a806;
    };
    blocks[0x12bb3]=()=>{
      const player=r32(r32(ebp-0x3c)+0x2a10);
      return descentBranch(r32(player+0x12a)|0,r32(player+0x132)|0);
    };
  }

  // Returning to an OS call can enter another original routine (window
  // procedure, dialog procedure). Keep continuations off the native JS stack.
  const returns = [];
  const resume = 0x400001;
  function result(value, dest) {
    if (value?.then) {
      // Keep the translated stack and return address intact while a read
      // is in flight. Resume the same import continuation on completion.
      host.assetPending=host.yield=true;
      Promise.resolve(value).then(answer=>{
        host.assetPending=false;
        // The import completed but the script has not reached its next
        // idle update. Do not mistake this continuation for a save point.
        host.yield=false;
        pc=result(answer,dest);
      }).catch(error=>{
        host.assetError=error;
        host.assetPending=false;
      });
      return dest;
    }
    if (value?.wait) {
      host.paused=host.yield=true;
      host.resumeDialog=choice=>{
        host.paused=false;
        host.resumeDialog=null;
        pc=result(choice,dest);
      };
      return dest;
    }
    if (value && typeof value==='object') {
      const {address,args,after}=value;
      returns.push({dest,after});
      for (let j=args.length-1;j>=0;j--) push(args[j]);
      push(resume);
      return address;
    }
    eax=value>>>0;
    return dest;
  }
  blocks[1]=()=>{
    const {dest,after}=returns.pop();
    return result(after ? after(eax) : eax,dest);
  };
  for (const [slot,name] of Object.entries(manifest.imports)) {
    const address=Number(slot);
    w32(address,address);
    const fn=imports[name];
    const arity=name.includes('@') ? Number(name.split('@')[1])/4 : fn?.length;
    blocks[address-0x400000]=()=>{
      if (!fn) throw new Error('Missing import '+name);
      const args=[];
      for (let i=1;i<=arity;i++) args.push(r32(esp+i*4));
      const dest=pop(4*arity);
      host.trace?.(name,args,dest);
      return result(fn(...args),dest);
    };
  }
  return {
    get state() { return {pc,eax,ebx,ecx,edx,esi,edi,esp,ebp}; },
    run(limit=300000) {
      if (host.assetError) throw host.assetError;
      if (host.assetPending) return 0;
      host.yield=false;
      let count=0;
      while (count<limit && !host.yield && !host.exited) {
        const fn=blocks[pc-0x400000];
        if (!fn) throw new Error('No translated block at 0x'+pc.toString(16));
        host.onBlock?.(pc);
        pc=fn();
        count++;
      }
      return count;
    }
  };
}
