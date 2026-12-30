import { startGame, bindInput } from './game.js';
import { request } from './assets.js';
import { prepareAssets } from './lazy-assets.js';

const launcher = document.querySelector('#launcher');
const button = launcher.querySelector('button');
const canvas = document.querySelector('canvas');
const output = launcher.querySelector('output');
const assetStatus = document.querySelector('#asset-status');

function fail(error) {
  console.error(error);
  if (assetStatus) assetStatus.hidden=true;
  launcher.hidden=false;
  output.hidden=false;
  output.textContent=error.message;
  button.textContent='Reload';
  button.disabled=false;
  button.onclick=()=>location.reload();
}

async function load() {
  const manifest=await (await request('manifest.json')).json();
  const compressed=document.querySelector?.('meta[name="game-asset-encoding"]')?.content==='gzip';
  const {files,ensure,preloadSignIn}=await prepareAssets(manifest,compressed);
  button.disabled=false;
  button.textContent='Play';
  button.focus();
  launcher.querySelector('.cover').onclick=()=>button.click();
  button.onclick=async ()=>{
    button.disabled=true;
    try {
      const audioContext = new AudioContext();
      await audioContext.resume();
      let storage;
      try { storage=window.localStorage; } catch { /* private browsing */ }
      const {host,program,frame,autosave}=startGame({manifest,files,image:files.get('image.bin'),
        canvas,audioContext,storage,loadAsset:ensure,bootTime:1000+(Date.now()%0x40000000)});
      bindInput(host);
      void preloadSignIn();
      launcher.hidden=true;
      canvas.focus({preventScroll:true});
      let ticks=0, previous, suspended=false, nextSave=0;
      function onVisibilityChange() {
        if (document.hidden) autosave();
        syncAudio();
      }
      function unbindLifecycle() {
        document.removeEventListener('visibilitychange',onVisibilityChange);
        window.removeEventListener('pagehide',autosave);
      }
      function syncAudio() {
        if (assetStatus) assetStatus.hidden=!host.assetPending;
        const pause=!!(document.hidden || host.paused || host.menuOpen || host.assetPending);
        if (pause===suspended || host.exited) return;
        suspended=pause;
        previous=undefined;
        if (pause) audioContext.suspend();
        else audioContext.resume();
      }
      function draw(now) {
        try {
          if (host.assetError) throw host.assetError;
          syncAudio();
          if (!suspended) {
            ticks+=previous===undefined ? 0 : Math.min(250,now-previous);
            frame(ticks);
            if (host.assetPending) syncAudio();
            // Backgrounded browsers can stop delivering animation frames.
            // Keep a recent checkpoint even if no final page event arrives.
            if (ticks>=nextSave) {
              autosave();
              nextSave=ticks+2000;
            }
          }
          previous=now;
          if (host.exited) {
            unbindLifecycle();
            host.closeMenus?.();
            audioContext.close();
            launcher.hidden=false;
            button.disabled=false;
            button.onclick=()=>location.reload();
            button.textContent='Restart';
            button.focus();
          } else requestAnimationFrame(draw);
        } catch (error) {
          unbindLifecycle();
          console.error(program.state);
          audioContext.close();
          fail(error);
        }
      }
      document.addEventListener('visibilitychange',onVisibilityChange);
      window.addEventListener('pagehide',autosave);
      requestAnimationFrame(draw);
    } catch (error) { fail(error); }
  };
}
load().catch(fail);
