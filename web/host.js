// Only the Win32 services actually used by this pressing. Guest file paths,
// library handles and pointers never address the browser's host filesystem.
const WINDOW = 0x200, MODULE = 0x400000;
const HEAP = 0x500000;
const executable = 'C:\\TLCWIN\\TMSCD\\TMS32.EXE';

function allocator(u8) {
  const live = new Map(), holes = [{p:HEAP, n:u8.length-HEAP}];
  function alloc(bytes) {
    const n = Math.max(16,Math.ceil(bytes/16)*16);
    const i = holes.findIndex(h=>h.n>=n);
    if (i<0) throw new RangeError('Out of game memory allocating '+bytes);
    const h = holes[i], p = h.p;
    h.p+=n;
    h.n-=n;
    if (!h.n) holes.splice(i,1);
    live.set(p,n);
    u8.fill(0,p,p+n);
    return p;
  }
  function free(p) {
    if (!live.has(p)) return;
    const n = live.get(p);
    live.delete(p);
    let i=0;
    while (i<holes.length && holes[i].p<p) i++;
    holes.splice(i,0,{p,n});
    for (let j=i;j>=Math.max(0,i-1);j--) {
      if (holes[j].p+holes[j].n===holes[j+1]?.p) {
        holes[j].n+=holes[j+1].n;
        holes.splice(j+1,1);
      }
    }
  }
  return {alloc,free};
}

export function createHost({manifest,image,files,canvas=null,audioContext=null,storage=null}) {
  const u8=new Uint8Array(192*1024*1024);
  const dv=new DataView(u8.buffer);
  u8.set(image,MODULE);
  const read=p=>dv.getUint32(p,true);
  const write=(p,v)=>dv.setUint32(p,v,true);
  function str(p) {
    if (!p) return '';
    const end=u8.indexOf(0,p);
    if (end<0 || end-p>65535) throw new Error('Invalid string '+p.toString(16));
    return String.fromCharCode(...u8.subarray(p,end));
  }
  function put(p,s,capacity=s.length+1) {
    if (!p || !capacity) return 0;
    const n=Math.min(s.length,capacity-1);
    for (let i=0;i<n;i++) u8[p+i]=s.charCodeAt(i);
    u8[p+n]=0;
    return n;
  }
  const queue=[];
  function post(msg,w=0,l=0,hwnd=WINDOW) {
    if (msg===0x200 && queue.at(-1)?.[1]===msg) queue.pop();
    queue.push([hwnd,msg,w,l]);
    return 1;
  }
  const resource=(type,id)=>manifest.resources[type+'/'+id] || 0;
  return {u8,dv,read,write,str,put,queue,post,resource,files,canvas,storage,audioContext,
    ...allocator(u8),lastError:0,modifiers:{},ticks:1000,now(){return this.ticks|0;}};
}

export function systemImports(h) {
  const {u8,dv,alloc,free,read,write,put,post,queue}=h;
  const command=alloc(256), env=alloc(128);
  put(command,executable);
  put(env,'PATH=C:\\WINDOWS\0');
  let wndProc, idle=false;
  function send(hwnd,msg,w,l,after) {
    return {address:wndProc,args:[hwnd,msg,w,l],after};
  }
  function rect(p,x,y,r,b) {
    write(p,x); write(p+4,y); write(p+8,r); write(p+12,b);
    return 1;
  }
  function screenRect(hwnd,p) { return rect(p,0,0,640,480); }
  function intersect(p,a,b) {
    const v=(off,fn)=>fn(read(a+off)|0,read(b+off)|0);
    const l=v(0,Math.max), t=v(4,Math.max), r=v(8,Math.min), d=v(12,Math.min);
    if (l<r && t<d) return rect(p,l,t,r,d);
    rect(p,0,0,0,0);
    return 0;
  }
  return {
    GetVersion:()=>0xc0000004,
    GetCommandLineA:()=>command,
    GetEnvironmentStrings:()=>env,
    GetStartupInfoA(p) { u8.fill(0,p,p+68); write(p,68); },
    GetStdHandle(id) { return id; },
    SetStdHandle(id,fd) { return 1; },
    GetModuleHandleA(name) { return MODULE; },
    LoadLibraryA(path) { return 0x100; },
    GetProcAddress(module,name) { return 0; },
    FreeLibrary(module) { return 1; },
    GetACP:()=>1252, GetOEMCP:()=>437,
    GetCPInfo(page,p) { u8.fill(0,p,p+20); write(p,1); u8[p+4]=63; return 1; },
    GetLastError:()=>h.lastError,
    SetUnhandledExceptionFilter(filter) { return 0; },
    IsBadCodePtr(p) { return 0; },
    IsBadReadPtr(p,n) { return +(!p || p+n>u8.length); },
    IsBadWritePtr(p,n) { return +(!p || p+n>u8.length); },
    AllocConsole:()=>1,
    ExitProcess(code) { h.exited=true; h.exitCode=code; },
    VirtualAlloc(p,size,kind,protect) { return p || alloc(size); },
    VirtualFree(p,n,kind) { if (kind===0x8000) free(p); return 1; },
    GlobalAlloc(flags,n) { return alloc(n); },
    GlobalLock(p) { return p; },
    GlobalUnlock(p) { return 0; },
    GlobalFree(p) { free(p); return 0; },
    MultiByteToWideChar(cp,flags,src,n,dest,cap) {
      if (n===0xffffffff) n=h.str(src).length+1;
      if (cap) for (let i=0;i<Math.min(n,cap);i++) dv.setUint16(dest+i*2,u8[src+i],true);
      return n;
    },
    WideCharToMultiByte(cp,flags,src,n,dest,cap,def,used) {
      if (n===0xffffffff) { n=0; while (dv.getUint16(src+2*n++,true)) {} }
      if (cap) for (let i=0;i<Math.min(n,cap);i++) u8[dest+i]=u8[src+i*2];
      if (used) write(used,0);
      return n;
    },
    timeGetTime:()=>h.now(),
    timeGetDevCaps(p,n) { write(p,1); write(p+4,1000); return 0; },
    timeBeginPeriod(ms) { return 0; },
    timeEndPeriod(ms) { return 0; },
    timeKillEvent(id) { return 0; },
    waveOutGetNumDevs:()=>1,
    FindWindowA(cls,title) { return 0; },
    GetSystemMetrics(index) { return ({0:640,1:480,16:640,17:480})[index]||0; },
    GetDesktopWindow:()=>1, GetClientRect:screenRect, GetWindowRect:screenRect,
    SetRect:rect, IntersectRect:intersect,
    RegisterClassA(p) { wndProc=read(p+4); return 1; },
    UnregisterClassA(name,module) { return 1; },
    LoadIconA(instance,id) { return id; },
    LoadStringA(module,id,p,n) {
      let src=h.resource(6,1+(id>>4));
      if (!src) return 0;
      const len=()=>dv.getUint16(src,true);
      for (let i=0;i<(id&15);i++) src+=2*(1+len());
      let s='';
      for (let i=0;i<len();i++) s+=String.fromCharCode(dv.getUint16(src+2+i*2,true));
      return put(p,s,n);
    },
    CreateWindowExA(ex,cls,title,style,x,y,w,d,parent,menu,module,params) {
      return send(WINDOW,1,0,0,()=>WINDOW);
    },
    ShowWindow(hwnd,cmd) { post(6,1); return 1; },
    UpdateWindow(hwnd) { return send(hwnd,15,0,0,()=>1); },
    GetCapture:()=>0, ReleaseCapture:()=>1,
    IsIconic(hwnd) { return 0; },
    SetForegroundWindow(hwnd) { return 1; },
    SetWindowPos(hwnd,after,x,y,w,d,flags) { return 1; },
    SetWindowTextA(hwnd,title) { h.setDialogTitle?.(hwnd,title); return 1; },
    DestroyWindow(hwnd) { return send(hwnd,2,0,0,()=>1); },
    DefWindowProcA(hwnd,msg,w,l) {
      if (msg===0x10) return send(hwnd,2,0,0);
      return 0;
    },
    PostMessageA(hwnd,msg,w,l) { return post(msg,w,l,hwnd); },
    PostQuitMessage(code) { post(0x12,code); },
    PeekMessageA(p,hwnd,min,max,remove) {
      if (!queue.length) {
        // Let one original idle update run per turn, including at startup.
        if (idle) h.yield=true;
        idle=true;
        return 0;
      }
      idle=false;
      const m=remove&1 ? queue.shift() : queue[0];
      h.modifiers=m.input || {};
      m.forEach((v,i)=>write(p+i*4,v));
      write(p+16,h.now()); write(p+20,h.x||0); write(p+24,h.y||0);
      return 1;
    },
    TranslateMessage(p) {
      const ch=h.modifiers.ch;
      if (read(p+4)===0x100 && ch) post(0x102,ch,read(p+12));
      return 1;
    },
    DispatchMessageA(p) { return send(read(p),read(p+4),read(p+8),read(p+12)); },
    WinHelpA(hwnd,file,command,data) { h.help?.(command,data); return 1; },
  };
}
