'use strict';
// node test/usb.js [new image]: puts files into copies of the images in TempleOS-on-metal and checks the whole file system
// afterwards. With a file name it also writes such a copy there, for trying it in QEMU.
const fs = require('fs'), path = require('path'), assert = require('assert');
const {add} = require('../usb.js');
const repo = path.join(__dirname, '../../TempleOS-on-metal'); // has to be next to this repository

// Reads every file, and checks that blocks belong to one file each and that the map says the same.
function all(img) {
  const v = new DataView(img.buffer, img.byteOffset, img.length), get = o => Number(v.getBigInt64(o, true)), V = v.getUint32(454, true);
  const [size, root, map] = [16, 24, 32].map(o => get(V * 512 + o)), owner = new Map(), files = new Map();
  const own = (block, n, name) => { for (let b = block; b < block + n; b++) { assert(!owner.has(b), `${name} and ${owner.get(b)} share block ${b}`); owner.set(b, name); } };
  const walk = (block, n, name) => {
    own(block, n / 512, name || '/');
    let ended = false;
    for (let o = block * 512 + 64; o < block * 512 + n; o += 64) {
      const attr = v.getUint16(o, true), b = img.subarray(o + 2, o + 40), it = `${name}/${Buffer.from(b.subarray(0, b.indexOf(0))).toString('latin1')}`;
      if (it.endsWith('/')) { ended = true; break; }
      if (it.endsWith('/..') || attr & 0x100) continue;
      if (attr & 0x10) walk(get(o + 40), get(o + 48), it);
      else { if (get(o + 48)) own(get(o + 40), Math.ceil(get(o + 48) / 512), it); files.set(it, Buffer.from(img.subarray(get(o + 40) * 512, get(o + 40) * 512 + get(o + 48)))); }
    }
    assert(ended, `${name || '/'} has no empty entry at its end`);
  };
  walk(root, get(root * 512 + 48), '');
  let last = 0;
  for (let i = 0; i < size - map; i++) {
    const used = img[(V + 1) * 512 + (i >> 3)] >> (i & 7) & 1;
    if (owner.has(V + map + i)) { assert(used, `block ${V + map + i} of ${owner.get(V + map + i)} counts as free`); last = V + map + i; }
  }
  const boot = Buffer.from(img.subarray(0, 512)).indexOf(' disk read error\0') + 19;
  assert(v.getUint16(boot, true) * 64 > last, 'the boot sector does not load all of it');
  return files;
}

let tested = 0;
for (const pc of ['Emachines EM350', 'Lenovo ThinkPad E530c']) {
  const file = path.join(repo, pc, 'TempleOS-USB.img');
  const old = new Uint8Array(fs.readFileSync(file)), img = old.slice(), before = all(img);
  const mine = {'Hello.DD': Buffer.from('Hello'), 'Big.DD': Buffer.alloc(700000, 'A big document. '), 'Empty.DD': Buffer.alloc(0)};
  for (let i = 0; i < 14; i++) mine[`Doc ${i}.DD`] = Buffer.from(`Document ${i}`.repeat(i * 50)); // more than /Home has room for
  add(img, Object.entries(mine));
  add(img, [['Hello.DD', mine['Hello.DD'] = Buffer.from('Hello again. '.repeat(100))]]); // takes the place of the first one
  const after = all(img);
  for (const [name, b] of Object.entries(mine)) assert(after.get(`/Home/${name}`).equals(b), name);
  assert.strictEqual(after.size, before.size + Object.keys(mine).length);
  for (const [name, b] of before) assert(after.get(name).equals(b), `${name} has changed`);
  assert.throws(() => add(img, [['no:good.DD', Buffer.from('x')]]), /file name/);
  assert.throws(() => add(img, [['Huge.DD', Buffer.alloc(60 << 20)]]), /no room/);
  assert.throws(() => add(new Uint8Array(1 << 20), [['a.DD', Buffer.from('x')]]), /isn't a TempleOS-USB\.img/);
  assert.throws(() => add(new Uint8Array(10), [['a.DD', Buffer.from('x')]]), /isn't a TempleOS-USB\.img/);
  tested++;
  if (process.argv[2]) { fs.writeFileSync(process.argv[2], add(old, Object.entries(mine))); process.argv.length = 2; }
}
console.log(`${tested} images still have a sound file system with 17 more files in /Home`);
