import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createHost } from '../web/host.js';
import { createProgram } from '../web/game/tms.js';

const read = name => readFileSync(new URL('../web/game/'+name,import.meta.url));
const manifest = JSON.parse(read('manifest.json'));
const image = read('image.bin');
const frame = 0x3fff00;

// Replay a branch with the same local variables and stop at its join point.
// The reference version uses just the generated blocks from the executable.
function run(h, entry, stop, referenceProgression) {
  h.referenceProgression = referenceProgression;
  const program = createProgram(h, {...manifest,entry}, {}, frame);
  for (let i=0;i<200 && program.state.pc!==stop;i++) program.run(1);
  assert.equal(program.state.pc,stop);
  return program.state;
}

test('rank boundaries agree with the original code in both columns',()=>{
  const h=createHost({manifest,image});
  const minima=[[10,50,100,175,300,450,451],[5,25,70,115,170,230,300]];
  for (const [column,limits] of minima.entries()) {
    h.write(0x4481c4,column);
    for (const [index,min] of limits.entries()) for (const delta of [-1,0]) {
      h.write(frame-16,min+delta);
      for (const reference of [true,false]) {
        h.write(frame-12,0);
        run(h,0x40a7c7,0x40a806,reference);
        assert.equal(h.read(frame-12),index+2+delta);
      }
    }
  }
});

test('all three descent movies match the original choice at the 450 threshold',()=>{
  const h=createHost({manifest,image});
  const game=h.alloc(0x2a64), player=h.alloc(0x140);
  h.write(frame-0x3c,game);
  h.write(game+0x2a10,player);
  for (const [previous,gain,name] of [[0,0,'paranopz'],[442,7,'parachut'],
    [442,8,'closing5'],[449,5,'closing5'],[450,1,'parachut'],[451,0,'paranopz']]) {
    h.write(player+0x12a,previous);
    h.write(player+0x132,gain);
    for (const reference of [true,false]) {
      h.put(frame-0x14,'');
      run(h,0x412bb3,0x412c59,reference);
      assert.equal(h.str(frame-0x14),name+'.smk');
    }
  }
});
