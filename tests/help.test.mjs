import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const file = new URL('../web/game/help.json', import.meta.url);

test('STORM.HLP preserves numeric Help contexts, topic links and illustrations', {
  skip: !existsSync(file),
}, () => {
  const { title, topics, contexts, images } = JSON.parse(readFileSync(file));
  assert.equal(title, 'Treasure MathStorm Help');
  assert.equal(topics.filter(topic => topic.title).length, 40);
  assert.equal(Object.keys(contexts).length, 26);
  assert.equal(topics[contexts[20]].title, 'The Mountain Path');
  assert.equal(topics[contexts[13]].title, 'Time Igloo Level Definitions');
  assert.equal(topics[contexts[1002]].title, 'Using the Keyboard in the Gold Room');
  for (const id of Object.values(contexts)) assert.ok(topics[id].title);
  const pictures = new Set();
  let links = 0;
  for (const topic of topics) {
    for (const { cells, columns } of topic.rows) {
      assert.equal(columns.length, cells.length - 1);
      for (const item of cells.flat()) {
        if (typeof item === 'number') {
          pictures.add(item);
          const png = Buffer.from(images[item], 'base64');
          assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
          assert.ok(png.readUInt32BE(16) && png.readUInt32BE(20));
        } else if (item.link !== undefined) {
          assert.ok(topics[item.link].title, item.text);
          links++;
        }
      }
    }
  }
  assert.equal(links, 84);
  assert.equal(pictures.size, 92);
});
