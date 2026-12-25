'use strict';
// Puts files into /Home of a TempleOS-USB.img from this repository. The TempleOS on such a stick can't read USB sticks,
// so what it should have needs to be in the image. An image is a boot sector (boot.asm) that copies the first part of
// the stick into RAM, and TempleOS's file system, RedSea. All of it counts in blocks of 512 bytes.
const BLOCK = 512, ENTRY = 64, DIR = 0x10, DELETED = 0x100, CONTIGUOUS = 0x800;

// img: the bytes of the image, which get changed. files: [[name, bytes]].
function add(img, files) {
  const wrong = () => Error("This isn't a TempleOS-USB.img of TempleOS on metal.");
  if (img.length < 1 << 20 || img.length % BLOCK) throw wrong();
  const v = new DataView(img.buffer, img.byteOffset, img.length), get = o => Number(v.getBigInt64(o, true)), set = (o, n) => v.setBigInt64(o, BigInt(n), true);
  const count = Buffer.from(img.buffer, img.byteOffset, BLOCK).indexOf(' disk read error\0') + 19, start = v.getUint32(454, true);
  if (count < 19 || (start + 1) * BLOCK > img.length || img[start * BLOCK + 3] !== 0x88 || get(start * BLOCK + 8) !== start) throw wrong();
  const [, size, root, mapSize] = [8, 16, 24, 32].map(o => get(start * BLOCK + o)), map = (start + 1) * BLOCK;
  const first = start + mapSize, blocks = size - mapSize; // the map's first bit is for this block (not for the one behind the map, as you'd think)
  const isUsed = i => img[map + (i >> 3)] >> (i & 7) & 1;
  const mark = (block, n, on) => { for (let i = block - first; n-- > 0; i++) if (on) img[map + (i >> 3)] |= 1 << (i & 7); else img[map + (i >> 3)] &= ~(1 << (i & 7)); };
  const allocate = n => { // behind everything else
    let i = blocks;
    while (i > 0 && !isUsed(i - 1)) i--;
    if (i + n > blocks) throw Error('There is no room left in this image.');
    mark(first + i, n, true);
    // The boot sector has to load this much of the stick, in chunks.
    v.setUint16(count, Math.max(v.getUint16(count, true), Math.ceil((first + i + n) / v.getUint16(count + 8, true))), true);
    return first + i;
  };
  const nameAt = o => { const b = img.subarray(o + 2, o + 40), n = b.indexOf(0); return Buffer.from(n < 0 ? b : b.subarray(0, n)).toString('latin1'); };
  const entries = block => Array.from({length: get(block * BLOCK + 48) / ENTRY}, (_, i) => block * BLOCK + i * ENTRY); // a folder's first entry is itself
  const alive = o => nameAt(o) && !(v.getUint16(o, true) & DELETED);
  const homeEntry = entries(root).find(o => alive(o) && nameAt(o) === 'Home' && v.getUint16(o, true) & DIR);
  if (!homeEntry) throw Error('This image has no /Home folder.');

  for (const [name, bytes] of files) {
    if (!/^[^\x00-\x1f"*+/:;<=>?\\|\x7f]{1,37}$/.test(name) || /[^\x00-\xff]/.test(name)) throw Error(`TempleOS doesn't allow the file name ${name}. It takes up to 37 letters, digits and simple signs.`);
    let home = get(homeEntry + 40), list = entries(home).slice(2), at = list.find(o => alive(o) && nameAt(o) === name);
    if (at && v.getUint16(at, true) & DIR) throw Error(`/Home already has a folder ${name}.`);
    if (at) mark(get(at + 40), Math.ceil(get(at + 48) / BLOCK), false);
    else {
      at = list.find(o => !alive(o));
      if (at === undefined || at === list.at(-1)) { // the last entry must stay empty: the folder has to grow, which means move
        const old = get(home * BLOCK + 48), more = old + BLOCK, to = allocate(more / BLOCK);
        img.fill(0, to * BLOCK, to * BLOCK + more);
        img.copyWithin(to * BLOCK, home * BLOCK, home * BLOCK + old);
        mark(home, old / BLOCK, false);
        for (const o of [to * BLOCK, homeEntry]) { set(o + 40, to); set(o + 48, more); }
        home = to;
        at = entries(home).slice(2).find(o => !alive(o));
      }
    }
    const n = Math.ceil(bytes.length / BLOCK), to = n ? allocate(n) : -1;
    if (n) { img.fill(0, to * BLOCK, (to + n) * BLOCK); img.set(bytes, to * BLOCK); }
    img.fill(0, at, at + ENTRY);
    v.setUint16(at, CONTIGUOUS, true);
    img.set(Buffer.from(name, 'latin1'), at + 2);
    set(at + 40, to);
    set(at + 48, bytes.length);
    img.copyWithin(at + 56, homeEntry + 56, homeEntry + 64); // ponytail: gets the date of /Home, not today's
  }
  return img;
}

module.exports = {add};
