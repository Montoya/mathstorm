import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { point } from '../web/game.js';
import { createProgram } from '../web/game/tms.js';
import { createHost, systemImports } from '../web/host.js';

const base = new URL('../web/game/',import.meta.url);
const read = name => readFileSync(new URL(name,base));
const manifest = JSON.parse(read('manifest.json'));
const image = read('image.bin');

test('client coordinates include offsets and non-integer viewport scales',()=>{
  for (const width of [320,640,874.25,1920,2560]) {
    const rect={left:37,top:13.25,width,height:width*3/4};
    for (const [x,y] of [[0,0],[639,479],[173,368],[319,243],[26,10]]) {
      assert.deepEqual(point(rect,37+(x+0.5)*width/640,13.25+(y+0.5)*rect.height/480),[x,y]);
    }
    assert.deepEqual(point(rect,0,9999),[0,479]);
  }
});

function draw(referenceStamps, mirrored, bottomUp) {
  const h=createHost({manifest,image,files:new Map()});
  h.referenceStamps=referenceStamps;
  const program=createProgram(h,{...manifest,entry:mirrored ? 0x4393bd : 0x439098},systemImports(h));
  const bits=h.alloc(40*10), src=h.alloc(96);
  h.u8.fill(7,bits,bits+400);
  h.dv.setUint16(0x44a054,10,true);
  h.dv.setUint16(0x44a056,40,true);
  h.dv.setInt16(0x44a058,bottomUp?1:-1,true);
  h.dv.setUint16(0x44a098,1,true);
  h.dv.setUint16(0x44a3c6,5,true);
  h.write(0x44a094,bits);
  h.dv.setUint16(src+2,12,true);
  h.dv.setUint16(src+4,7,true);
  let offset=src+6;
  // Both boundaries clip, each visible row uses all three kinds of runs.
  for (let y=0;y<7;y++) {
    const row=[3,31,y,47,0,2,255,200+y,4,3,13,15,20];
    h.u8.set(row,offset);
    offset+=row.length;
  }
  const exit=Number(Object.keys(manifest.imports).find(k=>manifest.imports[k]==='ExitProcess'));
  [exit,5,0,src].forEach((v,i)=>h.write(program.state.esp+4*i,v));
  program.run();
  assert.ok(h.exited);
  return h.u8.slice(bits,bits+400);
}

test('direct sprite drawing matches translated x86 for clipping, row order and mirroring',()=>{
  for (const mirrored of [false,true]) for (const bottomUp of [false,true]) {
    const reference=draw(true,mirrored,bottomUp);
    assert.ok(reference.includes(201));
    assert.deepEqual(draw(false,mirrored,bottomUp),reference);
  }
});
