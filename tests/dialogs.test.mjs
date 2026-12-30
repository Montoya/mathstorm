import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { dialogImports, readDialog } from '../web/dialogs.js';
import { createHost, systemImports } from '../web/host.js';

const game = new URL('../web/game/', import.meta.url);
const skip = !existsSync(new URL('tms.js', game));

test('MessageBox preserves the default button and returns the Win32 button ID', () => {
  const host = { str: p => ['Exit', 'Do you want to exit?'][p] };
  const api = dialogImports(host);
  assert.equal(api.MessageBoxA(0, 1, 0, 0x24), 6);
  assert.equal(api.MessageBoxA(0, 1, 0, 0x124), 7);
  host.onDialog = (id, dialog) => {
    assert.equal(id, 0);
    assert.equal(dialog.title, 'Exit');
    assert.equal(dialog.message, 'Do you want to exit?');
    return 2;
  };
  assert.equal(api.MessageBoxA(0, 1, 0, 0x31), 2);
});

test('the translated Customization procedure applies Done and reverses Cancel', {skip}, async () => {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', game)));
  const image = readFileSync(new URL('image.bin', game));
  const { createProgram } = await import(new URL('tms.js', game));
  const slot = name => +Object.keys(manifest.imports).find(k => manifest.imports[k] === name);

  for (const action of [1, 2]) {
    const h = createHost({manifest, image, files: new Map()});
    assert.equal(readDialog(h, 2000).items[1].text, 'Version 2.03');
    const imports = {...systemImports(h), ...dialogImports(h)};
    const program = createProgram(h, {...manifest, entry: slot('DialogBoxParamA')}, imports);

    // Start at TMS32's 0x42a3c1 call with level 2 and automatic adjustment.
    const state = h.alloc(0x68);
    h.write(0x450614, state);
    h.put(state + 8, 'Time Igloo Customization');
    h.write(state + 0x58, 1);
    h.write(state + 0x5c, 1);
    h.write(state + 0x60, 1);
    h.write(state + 0x64, 1);
    [slot('ExitProcess'), 0x400000, 104, 0x200, 0x42a41d, 0].forEach((value, i) => {
      h.write(program.state.esp + 4 * i, value);
    });

    const clicks = [26, 30, action]; // level 5, fixed, Done or Cancel
    h.onDialog = (id, dialog) => {
      assert.equal(id, 104);
      if (clicks.length === 3) {
        assert.equal(dialog.title, 'Time Igloo Customization');
        assert.deepEqual(dialog.items.filter(c => c.checked).map(c => c.id), [23, 29]);
      }
      assert.ok(clicks.length);
      return clicks.shift();
    };
    program.run();
    assert.ok(h.exited);
    assert.deepEqual(clicks, []);
    assert.equal(h.read(state + 0x5c), action === 1 ? 4 : 1);
    assert.equal(h.read(state + 0x64), action === 1 ? 0 : 1);
  }
});
