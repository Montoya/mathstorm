import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { menuDocument } from './menu-dom.mjs';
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
for (const mode of ['offline', 'raw', 'gzip']) {
const offline = mode === 'offline';
const compressed = mode === 'gzip';
test((offline ? 'TreasureMathstorm.html boots offline' :
    'index.html boots from separate ' + (compressed ? 'gzip' : 'raw') + ' assets') +
    ' and accepts scaled input and commands from all four menus', {skip: offline && skipSnapshot}, async t => {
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
  }
  const html = readFileSync(page, 'utf8');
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
  const launcher = doc.createElement('div');
  doc.getElementById = id => chunks.get(id);
  doc.querySelector = selector => selector === '#launcher' ? launcher :
    selector === 'canvas' ? canvas :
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
      return new Response(readFileSync(new URL(path, base)));
    },
  };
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
  await button.onclick();
  assert.equal(launcher.hidden, true, output.textContent);
  for (let step = 0; step < 60 * 54; step++) {
    time = step / 60;
    draw(time * 1000);
    assert.equal(output.hidden, true, output.textContent);
  }
  assert.ok(paints > 300);
  assert.ok(sounds >= 4);
  function advance(count = 10) {
    for (let step = 0; step < count; step++) {
      time += 1 / 60;
      draw(time * 1000);
      assert.equal(output.hidden, true, output.textContent);
    }
  }
  const dialog = () => stage.find(el => el.open);
  function respond(title, letter) {
    const box = dialog();
    assert.equal(box?.['aria-label'], title);
    press(box.find(el => el.tag === 'button' && el.children.some(c => c.textContent === letter)));
    advance();
    assert.ok(!stage.contains(box), 'dialog should be gone after ' + title);
  }
  function click(x, y) {
    const rect = canvas.getBoundingClientRect();
    const point = { clientX: rect.left + (x + 0.5) * rect.width / 640,
      clientY: rect.top + (y + 0.5) * rect.height / 480, isPrimary: true, pointerId: 1, button: 0 };
    canvas.dispatch('pointermove', { ...point, buttons: 0 });
    advance(2);
    canvas.dispatch('pointerdown', { ...point, buttons: 1 });
    advance(3);
    canvas.dispatch('pointerup', { ...point, buttons: 0 });
    advance(80);
  }

  // On a browser click, the menu heading loses focus before the command
  // receives its click. This used to dismiss every menu too soon.
  choose('f', 'x');
  advance();
  respond('Exit', 'N');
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
    advance();
    const help = dialog();
    assert.ok(help);
    for (let i = 0; i < 100 && !help.querySelector('.help-font-3'); i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(help.querySelector('.help-font-3')?.textContent.trim(), heading);
    press(help.querySelector('.win-close'));
    advance();
  }
  await checkHelp('c', 'Contents for Treasure MathStorm!');
  await checkHelp('h', 'How to Use Help');
  await checkHelp('s', 'Sign-In');
  await checkHelp('u', 'Customization');
  choose('h', 'a');
  advance();
  respond('Treasure MathStorm!', 'C');

  for (const key of 'Pat') {
    const keyCode = key.toUpperCase().charCodeAt(0);
    doc.defaultView.dispatch('keydown', { key, keyCode });
    advance(1);
    doc.defaultView.dispatch('keyup', { key, keyCode });
    advance(2);
  }
  doc.defaultView.dispatch('pagehide');
  assert.equal(local.has(saveKey), false, 'sign-in must not save an unconfirmed name');
  click(280, 370); // Start Game
  doc.width = 874.25;
  click(111, 423); // Continue in the resized game

  advance(125); // two seconds of active play, without a page event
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
      advance();
      // Audio options ask whether to change the setting, while Hints
      // and Snowbullies ask whether the feature should be enabled.
      const turnOff = (command === 'n' || command === 's') && checked === 'true';
      const before = writes;
      respond(title, turnOff ? 'N' : 'Y');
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
    advance();
    respond(activity + ' Customization', 'C');
  }
  // See Rank disables itself while the rank screen is displayed.
  choose('f', 's');
  advance(80);
  function rankDisabled() {
    press(stage.find(el => el.dataset.mnemonic === 'f'));
    const disabled = stage.find(el => el.role === 'menu').find(el => el.dataset.mnemonic === 's').disabled;
    doc.dispatch('keydown', { key: 'Escape' });
    return disabled;
  }
  assert.equal(rankDisabled(), true);
  click(111, 423);
  assert.equal(rankDisabled(), false);
  choose('f', 'n');
  advance();
  respond('Start Another Game', 'N');
  choose('f', 'x');
  advance();
  respond('Exit', 'Y');
  advance(80);
  assert.equal(button.textContent, 'Restart');
  const saved = Buffer.from(local.get(saveKey), 'base64');
  assert.equal(saved.length, 8 + 0xa04, 'Exit updates the autosaved player in place');
  assert.equal(saved.readUInt16LE(4), 1);
  assert.equal(saved.toString('ascii', 8, 12), 'Pat\0');
  if (!offline) {
    const rawManifest = readFileSync(new URL('./game/manifest.json' + (compressed ? '.gz' : ''), base));
    const manifest = JSON.parse(compressed ? gunzipSync(rawManifest) : rawManifest);
    assert.deepEqual(requested, new Set(['manifest.json', ...manifest.files, 'image.bin', 'help.json']));
  }
});
}
