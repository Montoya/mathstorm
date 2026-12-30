import { createHost, systemImports } from './host.js';
import { displayImports } from './display.js';
import { movieImports } from './movies.js';
import { audioImports } from './audio.js';
import { fileImports } from './files.js';
import { menuImports } from './menus.js';
import { dialogImports } from './dialogs.js';
import { installHelp } from './help.js';
import { createProgram } from './game/tms.js';

export function startGame(options) {
  const host = createHost(options);
  host.referenceStamps = options.referenceStamps;
  host.loadAsset = options.loadAsset;
  installHelp(host);
  // WinMain seeds the original random number generator from timeGetTime.
  // Tests can replay an exact timeline, including the initial seed.
  const bootTime = options.bootTime ?? 1000;
  const imports = Object.assign({}, ...[
    systemImports, fileImports, displayImports, audioImports, movieImports, menuImports, dialogImports,
  ].map(layer => layer(host)));
  const program = createProgram(host, options.manifest, imports);

  function frame(ticks) {
    if (host.assetError) throw host.assetError;
    if (host.exited || host.paused || host.menuOpen || host.assetPending) return;
    host.ticks = Math.floor(ticks) + bootTime;
    program.run();
    if (!host.assetPending) host.present();
  }
  return { host, program, frame, autosave: host.autosave };
}

// Retain Win32 client coordinates regardless of browser zoom or letterboxing.
export function point(rect, x, y) {
  return [
    Math.max(0, Math.min(639, Math.floor((x-rect.left)*640/rect.width))),
    Math.max(0, Math.min(479, Math.floor((y-rect.top)*480/rect.height))),
  ];
}

export function bindInput(host) {
  const canvas = host.canvas;
  function pointer(e) {
    if (host.exited || host.paused || host.menuOpen || !e.isPrimary) return;
    e.preventDefault();
    const [x,y] = point(canvas.getBoundingClientRect(),e.clientX,e.clientY);
    host.x=x; host.y=y;
    let msg = 0x200;
    if (e.type==='pointerdown') {
      canvas.focus({preventScroll:true});
      canvas.setPointerCapture(e.pointerId);
      msg = e.button===2 ? 0x204 : 0x201;
    } else if (e.type!=='pointermove') msg = e.button===2 ? 0x205 : 0x202;
    const flags = (e.buttons&3) | (e.shiftKey ? 4 : 0) | (e.ctrlKey ? 8 : 0);
    host.post(msg, flags, (y<<16)|x);
  }
  for (const event of ['pointermove','pointerdown','pointerup','pointercancel']) {
    canvas.addEventListener(event,pointer);
  }
  canvas.addEventListener('contextmenu',e=>e.preventDefault());

  function key(e) {
    if (host.exited || host.paused || host.menuOpen || e.metaKey || e.defaultPrevented) return;
    if (e.ctrlKey && !['s','v'].includes(e.key.toLowerCase())) return;
    if (e.altKey && e.key!=='F4') return;
    e.preventDefault();
    const vk=e.keyCode;
    const ch=e.key.length===1 ? e.key.charCodeAt(0) :
      ({Backspace:8,Tab:9,Enter:13,Escape:27})[e.key];
    const up=e.type==='keyup';
    host.post((e.altKey ? 0x104 : 0x100)+Number(up),vk,up ? 0xc0000001 : e.repeat ? 0x40000001 : 1);
    host.queue.at(-1).input = {ch,ctrl:e.ctrlKey,alt:e.altKey,shift:e.shiftKey};
  }
  window.addEventListener('keydown',key);
  window.addEventListener('keyup',key);
}
