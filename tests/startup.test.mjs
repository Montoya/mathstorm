import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { startGame } from '../web/game.js';

const read = name => readFileSync(new URL('../web/game/'+name,import.meta.url));
const manifest = JSON.parse(read('manifest.json'));
const files = new Map(manifest.files.map(name=>[name,read(name)]));
const image = read('image.bin');

test('uninterrupted opening follows the audio clock into Sign-In and starts music',()=>{
  const sounds=[];
  const audioContext={
    currentTime:0,
    createBuffer(channels,length,sampleRate) {
      assert.equal(channels,1);
      const data = new Float32Array(length);
      return {getChannelData:()=>data,sampleRate,length};
    },
    createBufferSource() {
      return {
        connect(){}, disconnect(){}, stop(){},
        start() { sounds.push(this.buffer); },
      };
    },
  };
  const game=startGame({manifest,files,image,audioContext,bootTime:456789012});
  const {host}=game;
  const movies=[];
  let n=0;
  host.trace=(name,args)=>{
    if (name==='smackw32.DLL#14') movies.push(host.str(args[0]).split('\\').pop().toLowerCase());
    if (name==='smackw32.DLL#19') n++;
  };
  host.onDialog=(id,dialog)=>assert.fail(dialog.title);
  for (let i=0;i<=54*60;i++) {
    audioContext.currentTime=i/60;
    game.frame(i*1000/60);
  }
  assert.deepEqual(movies,['splash.smk','opening5.smk']);
  assert.equal(n,44+325);
  assert.equal(host.read(0x44eb3c),6);
  assert.ok(sounds.length>=4);
  assert.ok(sounds.every(b=>b.length && b.getChannelData(0).some(v=>v!==0)));
  assert.ok(host.framebuffer.some((v,i)=>i%4!==3 && v!==0));
  assert.ok(!host.exited);
});
