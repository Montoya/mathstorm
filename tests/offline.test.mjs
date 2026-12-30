import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { menuDocument, mockFullscreen } from './menu-dom.mjs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = new URL('../TreasureMathstorm.html', import.meta.url);
const hostedEntry = new URL('../index.html', import.meta.url);
const verifySnapshot = process.env.TEST_PRESERVATION === '1';
const offlineExists = existsSync(entry);
const skipSnapshot = !verifySnapshot || !offlineExists;
const hostedHTML = readFileSync(hostedEntry, 'utf8');

function checkSharePreview(html, page) {
  const head = html.split('</head>')[0];
  const tags = Object.fromEntries(Array.from(
    head.matchAll(/<meta (?:property|name)="([^"]+)"\s+content="([^"]*)"/g),
    ([, key, value]) => [key, value]));
  for (const key of ['og:title', 'og:description', 'og:image:alt']) assert.ok(tags[key]?.trim(), key);
  assert.equal(tags['og:type'], 'website');
  assert.equal(tags['og:url'], 'https://mathstorm.homerow.club/');
  assert.ok(head.includes(`<link rel="canonical" href="${tags['og:url']}">`));
  assert.equal(tags['og:image'], 'https://mathstorm.homerow.club/web/treasure-mathstorm.jpg');
  assert.equal(tags['og:image:type'], 'image/jpeg');
  assert.equal(tags['og:image:width'], '1200');
  assert.equal(tags['og:image:height'], '630');
  assert.equal(tags['twitter:card'], 'summary_large_image');
  assert.equal(tags['twitter:title'], tags['og:title']);
  assert.equal(tags['twitter:description'], tags['og:description']);
  assert.equal(tags['twitter:image'], tags['og:image']);
  assert.equal(tags['twitter:image:alt'], tags['og:image:alt']);
  const path = new URL(tags['og:image']).pathname.slice(1);
  const jpeg = readFileSync(new URL(path, page));
  assert.equal(jpeg.readUInt16BE(0), 0xffd8);
  assert.ok(jpeg.equals(readFileSync(new URL(path, hostedEntry))));
}

test('hosted entry points to the separate static game files', () => {
  const template = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.equal(hostedHTML, template.replace('<head>', '<head>\n  <base href="./web/">'));
  assert.ok(hostedHTML.length < 4096);
  assert.doesNotMatch(hostedHTML, /application\/octet-stream/);
  const base = new URL('./web/', hostedEntry);
  for (const [, path] of hostedHTML.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)) {
    if (path !== './web/') assert.ok(existsSync(new URL(path, base)), path);
  }
  const manifest = JSON.parse(readFileSync(new URL('./game/manifest.json', base), 'utf8'));
  for (const name of [...manifest.files, 'image.bin', 'help.json', 'tms.js']) {
    assert.ok(existsSync(new URL('./game/' + name, base)), name);
  }
});

test('offline snapshot has a self-contained ES module and exact game files', {skip: skipSnapshot}, () => {
  const html=readFileSync(entry,'utf8');
  assert.ok(html.includes('<link rel="canonical" href="https://mathstorm.homerow.club/">'));
  const read=name=>readFileSync(new URL('../web/game/'+name,import.meta.url));
  const manifest=JSON.parse(read('manifest.json'));
  const missing=new Set(['manifest.json','help.json','image.bin',...manifest.files]);
  const tag=/<script type="application\/octet-stream" id="asset-([^"]+)">([^<]+)<\/script>/g;
  for (const [,name,base64] of html.matchAll(tag)) {
    assert.ok(missing.delete(name),name);
    assert.ok(gunzipSync(Buffer.from(base64,'base64')).equals(read(name)),name);
  }
  assert.equal(missing.size,0);
  assert.doesNotMatch(html,/(?:src|href)="\.\//);
  const script=html.split('<script type="module">')[1].split('</script>')[0];
  assert.doesNotMatch(script,/^\s*(?:import|export)\b/m);
  const parsed=spawnSync(process.execPath,['--check','--input-type=module'],{input:script});
  assert.equal(parsed.status,0,parsed.stderr?.toString());
});

// Run the packaged entry point, including the browser asset loader. The DOM
// and audio device are test doubles. Blob, gzip and Response are real.
for (const mode of ['offline', 'raw', 'gzip', 'gzip-mp3']) {
const offline = mode === 'offline';
const compressed = mode.startsWith('gzip');
const optimized = mode === 'gzip-mp3';
test((offline ? 'TreasureMathstorm.html boots offline' :
    'index.html boots from separate ' + (compressed ? 'gzip' : 'raw') + ' assets' + (optimized ? ' with optimized music' : '')) +
    ' and accepts scaled input and menu commands', {skip: offline && skipSnapshot}, async t => {
  const { runInNewContext } = await import('node:vm');
  let page = offline ? entry : hostedEntry;
  if (compressed) {
    const directory = mkdtempSync(join(tmpdir(), 'mathstorm-web-'));
    t.after(() => rmSync(directory, {recursive: true, force: true}));
    const result = spawnSync('bash', ['tools/stage-web.sh', directory], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    page = pathToFileURL(join(directory, 'index.html'));
    assert.equal(existsSync(new URL('./TreasureMathstorm.html', page)), false);
    assert.equal(existsSync(new URL('./TMSWINCD.ISO', page)), false);
    const staged = new URL('./web/game/',page);
    const index=JSON.parse(gunzipSync(readFileSync(new URL('asset-index.json.gz',staged))));
    for (const [name,length] of Object.entries(index.files)) {
      const original = readFileSync(new URL('../web/game/'+name,import.meta.url));
      assert.equal(length,original.length);
      let offset=0;
      for (let part=0; offset<length; part++) {
        const bytes=gunzipSync(readFileSync(new URL(name+'.part'+part+'.gz',staged)));
        assert.equal(bytes.length,Math.min(index.chunkSize,length-offset));
        assert.ok(bytes.equals(original.subarray(offset,offset+bytes.length)),name+' part '+part);
        offset+=bytes.length;
      }
      assert.equal(existsSync(new URL(name+'.gz',staged)),false,'no duplicate complete archive');
    }
    for (const [name,track] of Object.entries(index.music)) {
      const original=readFileSync(new URL('../web/game/'+name,import.meta.url));
      assert.equal(createHash('sha256').update(original).digest('hex'),track.sourceSha256);
      assert.equal(track.frames,original.readUInt32LE(40));
      const encoded=gunzipSync(readFileSync(new URL(track.file+'.gz',staged)));
      assert.ok(encoded.equals(readFileSync(new URL('../web/game/'+track.file,import.meta.url))));
      assert.ok(encoded.length<original.length/2);
    }
  }
  const html = readFileSync(page, 'utf8');
  if (!offline) checkSharePreview(html, page);
  const chunks = new Map();
  const assets = /<script type="application\/octet-stream" id="([^"]+)">([^<]+)<\/script>/g;
  for (const [, id, textContent] of html.matchAll(assets)) chunks.set(id, { textContent });
  const script = offline ? html.split('<script type="module">')[1].split('</script>')[0] : null;

  let draw, time = 0, sounds = 0, paints = 0, ready;
  const loaded = new Promise(resolve => { ready = resolve; });
  const display = {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(image) {
      if (image.data.length === 640 * 480 * 4 && image.data.some((v,i) => i % 4 !== 3 && v)) paints++;
    },
  };
  const { doc, stage, canvas, press, choose } = menuDocument(display);
  if (!offline) mockFullscreen(doc, stage);
  const launcher = doc.createElement('div');
  const assetStatus = {hidden: true};
  doc.getElementById = id => chunks.get(id);
  doc.querySelector = selector => selector === '#launcher' ? launcher :
    selector === 'canvas' ? canvas :
    selector === '#asset-status' ? assetStatus :
    selector === 'meta[name="game-asset-encoding"]' ?
      (html.includes('name="game-asset-encoding" content="gzip"') ? {content: 'gzip'} : null) :
    stage.find(el => el.open);
  const local = new Map();
  const saveKey = 'mathstorm:SAVEGAME.TLC';
  let writes = 0;
  doc.defaultView.localStorage = {
    getItem: key => local.get(key) ?? null,
    setItem(key, data) {
      if (key === saveKey) writes++;
      local.set(key, data);
    },
    removeItem: key => local.delete(key),
  };
  const button = { disabled: true, focus: () => ready() };
  const output = { hidden: true };
  const controls = { button, output, '.cover': {} };
  launcher.querySelector = selector => controls[selector];
  class AudioContext {
    get currentTime() { return time; }
    resume() {}
    suspend() {}
    close() {}
    createBuffer(channels, length, sampleRate) {
      const pcm = new Float32Array(length);
      return { length, sampleRate, getChannelData: () => pcm };
    }
    createBufferSource() {
      return { connect() {}, disconnect() {}, stop() {}, start() { sounds++; } };
    }
  }
  const requested = new Set();
  let transferred=0, waits=0;
  const base = offline ? null : new URL(html.match(/<base href="([^"]+)">/)[1], page);
  const globals = {
    document: doc, window: doc.defaultView, AudioContext, AbortController,
    atob, btoa, Blob, DecompressionStream, Response, console,
    requestAnimationFrame(callback) { draw = callback; },
    ResizeObserver: class { observe() {} disconnect() {} },
    async fetch(path) {
      assert.equal(offline, false, 'the preservation file must never fetch a separate asset');
      assert.match(path, /^\.\/game\//);
      assert.equal(path.endsWith('.gz'), compressed);
      requested.add(path.slice('./game/'.length).replace(/\.gz$/, ''));
      const data=readFileSync(new URL(path, base));
      transferred+=data.length;
      return new Response(data);
    },
  };
  if (optimized) {
    // Node has no browser audio decoder. The mock validates that the
    // deployed MP3 is requested and decoded at the original sample count.
    const tracks=JSON.parse(readFileSync(new URL('../web/game/music/index.json',import.meta.url)));
    globals.OfflineAudioContext=class {
      constructor(channels,frames,rate) { this.frames=frames; this.rate=rate; assert.equal(channels,1); }
      async decodeAudioData(encoded) {
        const [name,track]=Object.entries(tracks).find(([,track])=>track.frames===this.frames);
        assert.equal(this.rate,track.rate);
        assert.ok(Buffer.from(encoded).equals(readFileSync(new URL('../web/game/'+track.file,import.meta.url))));
        const wav=readFileSync(new URL('../web/game/'+name,import.meta.url));
        const samples=Float32Array.from(wav.subarray(44,44+track.frames),value=>(value-128)/128);
        return {numberOfChannels:1,sampleRate:this.rate,getChannelData:()=>samples};
      }
    };
  }
  if (offline) {
    runInNewContext('"use strict";\n' + script, globals);
  } else {
    // Import the actual modular entry using browser test doubles. Relative
    // asset requests resolve against the hosted HTML's base URL.
    for (const [name, value] of Object.entries(globals)) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
      t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
    }
    await import('../web/main.js?' + mode);
  }
  await loaded;
  assert.equal(button.textContent, 'Play', output.textContent);
  assert.equal(button.disabled, false);
  if (compressed) {
    assert.deepEqual(requested, new Set(['manifest.json','asset-index.json','image.bin','SPLASH.SMK',
      'TMSDATA.DAT.part0','TMSDATA.DAT.part10','TMSSOUND.DAT.part0']));
    assert.ok(transferred < 2*1048576, 'before Play: '+transferred+' bytes');
  }
  await button.onclick();
  assert.equal(launcher.hidden, true, output.textContent);
  async function drawWithWait() {
    draw(time*1000);
    if (!assetStatus.hidden) {
      waits++;
      // Freeze simulated wall time while allowing the gzip stream and
      // deferred import to complete, then continue the same frame.
      for (let i=0; !assetStatus.hidden && i<500; i++) {
        await new Promise(resolve=>setTimeout(resolve,1));
        draw(time*1000);
        assert.equal(output.hidden,true,output.textContent);
      }
      assert.equal(assetStatus.hidden,true,'asset wait should finish');
    }
  }
  for (let step = 0; step < 60 * 54; step++) {
    time = step / 60;
    await drawWithWait();
    assert.equal(output.hidden, true, output.textContent);
  }
  assert.ok(paints > 300);
  assert.ok(sounds >= 4);
  async function advance(count = 10) {
    for (let step = 0; step < count; step++) {
      time += 1 / 60;
      await drawWithWait();
      assert.equal(output.hidden, true, output.textContent);
    }
  }
  const dialog = () => stage.find(el => el.open);
  async function respond(title, letter) {
    const box = dialog();
    assert.equal(box?.['aria-label'], title);
    press(box.find(el => el.tag === 'button' && el.children.some(c => c.textContent === letter)));
    await advance();
    assert.ok(!stage.contains(box), 'dialog should be gone after ' + title);
  }
  async function click(x, y) {
    const rect = canvas.getBoundingClientRect();
    const point = { clientX: rect.left + (x + 0.5) * rect.width / 640,
      clientY: rect.top + (y + 0.5) * rect.height / 480, isPrimary: true, pointerId: 1, button: 0 };
    canvas.dispatch('pointermove', { ...point, buttons: 0 });
    await advance(2);
    canvas.dispatch('pointerdown', { ...point, buttons: 1 });
    await advance(3);
    canvas.dispatch('pointerup', { ...point, buttons: 0 });
    await advance(80);
  }

  // On a browser click, the menu heading loses focus before the command
  // receives its click. This used to dismiss every menu too soon.
  choose('f', 'x');
  await advance();
  await respond('Exit', 'N');
  assert.equal(launcher.hidden, true);

  // Open Help with the keyboard, transfer focus, then leave the window.
  doc.dispatch('keydown', { key: 'h', altKey: true });
  const popup = stage.find(el => el.role === 'menu');
  assert.ok(popup?.contains(doc.activeElement));
  doc.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement.dataset.mnemonic, 'h');
  doc.defaultView.dispatch('blur', { target: doc.defaultView });
  assert.ok(!stage.contains(popup));

  async function checkHelp(key, heading) {
    choose('h', key);
    await advance();
    const help = dialog();
    assert.ok(help);
    for (let i = 0; i < 100 && !help.querySelector('.help-font-3'); i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(help.querySelector('.help-font-3')?.textContent.trim(), heading);
    press(help.querySelector('.win-close'));
    await advance();
  }
  await checkHelp('c', 'Contents for Treasure MathStorm!');
  await checkHelp('h', 'How to Use Help');
  await checkHelp('s', 'Sign-In');
  await checkHelp('u', 'Customization');
  choose('h', 'a');
  await advance();
  await respond('Treasure MathStorm!', 'C');

  for (const key of 'Pat') {
    const keyCode = key.toUpperCase().charCodeAt(0);
    doc.defaultView.dispatch('keydown', { key, keyCode });
    await advance(1);
    doc.defaultView.dispatch('keyup', { key, keyCode });
    await advance(2);
  }
  doc.defaultView.dispatch('pagehide');
  assert.equal(local.has(saveKey), false, 'sign-in must not save an unconfirmed name');
  await click(280, 370); // Start Game
  // Keep the frozen offline snapshot on its original four-menu path.
  if (!offline) {
    choose('v', 'e');
    assert.equal(doc.fullscreenElement, doc.documentElement);
  }
  doc.width = 874.25;
  await click(111, 423); // Continue in the resized game
  if (!offline) {
    doc.dispatch('keydown', {key: 'Escape'});
    doc.dispatch('keyup', {key: 'Escape'});
    assert.equal(doc.fullscreenElement, null);
    doc.width = 960;
  }

  await advance(125); // two seconds of active play, without a page event
  assert.ok(writes > 0, 'the periodic save should already be in storage');
  const periodic = Buffer.from(local.get(saveKey), 'base64');
  assert.equal(periodic.toString('ascii', 8, 12), 'Pat\0');

  await checkHelp('m', 'The Mountain Paths');
  for (const [command, title] of [
    ['m', 'Music and Sound'], ['v', 'Voice'], ['n', 'New Player Hints'], ['s', 'Snowbullies'],
  ]) {
    // Confirm both directions, checking that the game updates the checkmark.
    for (const checked of ['true', 'false']) {
      assert.equal(choose('o', command)['aria-checked'], checked);
      await advance();
      // Audio options ask whether to change the setting, while Hints
      // and Snowbullies ask whether the feature should be enabled.
      const turnOff = (command === 'n' || command === 's') && checked === 'true';
      const before = writes;
      await respond(title, turnOff ? 'N' : 'Y');
      if (command === 'm') {
        // Hide the tab after the first change and leave the page after the
        // second. Neither should need another animation frame to save.
        assert.equal(writes, before);
        if (checked === 'true') {
          doc.hidden = true;
          doc.dispatch('visibilitychange');
        } else {
          doc.defaultView.dispatch('pagehide');
        }
        assert.equal(writes, before + 1);
        doc.defaultView.dispatch('pagehide');
        assert.equal(writes, before + 1, 'unchanged saves must not be rewritten');
        doc.hidden = false;
        doc.dispatch('visibilitychange');
      }
    }
  }
  for (const [key, activity] of Object.entries({
    e: 'Elf Questions', s: 'Snowball Piles', t: 'Time Igloo',
    g: 'Gold Room', c: 'Crystal Cave', i: 'Icy Gate',
  })) {
    choose('c', key);
    await advance();
    await respond(activity + ' Customization', 'C');
  }
  // See Rank disables itself while the rank screen is displayed.
  choose('f', 's');
  await advance(80);
  function rankDisabled() {
    press(stage.find(el => el.dataset.mnemonic === 'f'));
    const disabled = stage.find(el => el.role === 'menu').find(el => el.dataset.mnemonic === 's').disabled;
    doc.dispatch('keydown', { key: 'Escape' });
    return disabled;
  }
  assert.equal(rankDisabled(), true);
  await click(111, 423);
  assert.equal(rankDisabled(), false);
  choose('f', 'n');
  await advance();
  await respond('Start Another Game', 'N');
  choose('f', 'x');
  await advance();
  await respond('Exit', 'Y');
  await advance(80);
  assert.equal(button.textContent, 'Restart');
  const saved = Buffer.from(local.get(saveKey), 'base64');
  assert.equal(saved.length, 8 + 0xa04, 'Exit updates the autosaved player in place');
  assert.equal(saved.readUInt16LE(4), 1);
  assert.equal(saved.toString('ascii', 8, 12), 'Pat\0');
  if (!offline) {
    assert.ok(requested.has('help.json'));
    assert.ok(requested.has('OPENING5.SMK'));
    for (const name of ['CLOSING5.SMK','PARACHUT.SMK','PARANOPZ.SMK']) {
      assert.ok(!requested.has(name), 'unused ending must remain deferred: '+name);
    }
    if (compressed) {
      assert.ok(waits > 0, 'test should exercise deferred imports');
      if (optimized) {
        assert.ok(requested.has('music/789.mp3'));
        assert.ok(![...requested].some(name=>name.startsWith('789.WAV.part')));
      } else {
        assert.ok(requested.has('789.WAV.part0'));
        assert.ok(!requested.has('music/789.mp3'));
      }
      const index = JSON.parse(gunzipSync(readFileSync(new URL('./game/asset-index.json.gz',base))));
      const animParts = Math.ceil(index.files['TMSANIM.DAT']/index.chunkSize);
      const requestedAnim = [...requested].filter(name=>name.startsWith('TMSANIM.DAT.part'));
      assert.ok(requestedAnim.length<animParts,
        'animation chunks '+requestedAnim.length+'/'+animParts+'; '+[...requested].join(','));
    }
  }
});
}
