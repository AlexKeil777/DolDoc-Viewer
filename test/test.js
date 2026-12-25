'use strict';
// node test/test.js: does render.js draw what a real TempleOS draws (pages.txt), and does saving keep every byte?
const fs = require('fs'), path = require('path'), assert = require('assert'), {createHash} = require('crypto');
const D = require('../doldoc.js'), R = require('../render.js');
const TREE = path.join(__dirname, '../../TempleOS-on-metal/TempleOS original/TempleOS'); // that repository has to be next to this one
const read = f => new Uint8Array(fs.readFileSync(f));
const text = s => D.parse(s);

// Every page of Terry's documents and of his HolyC files with sprites, and of Layout.DD and Shapes.DD here, pixel by pixel.
let pages = 0, docs = {}, layouts = {};
const strip = new Uint8Array(624 * 80);
const fb = new Uint8Array(624 * 456), wrong = [];
for (const line of fs.readFileSync(path.join(__dirname, 'pages.txt'), 'utf8').split('\n')) {
  const [name, open, top, hash] = line.split('\t');
  if (!hash || name[0] === '#') continue;
  const doc = docs[name] ??= text(D.decode(read(path.join(name.includes('/') || !fs.existsSync(path.join(__dirname, name)) ? TREE : __dirname, name))));
  let L = layouts[name + open];
  if (!L || L.sticks) L = layouts[name + open] = R.layout(doc, {closed: () => open === '0', y0: +top, hl: R.HL_FILES.test(name)});
  R.paint(L, fb, 456, {top: +top, time: 1.25});
  if (createHash('sha1').update(fb.map(c => c & 15)).digest('hex').slice(0, 12) !== hash) wrong.push(`${name}, trees ${+open ? 'open' : 'closed'}, row ${top}`);
  pages++;
}
assert.deepStrictEqual(wrong, [], 'pages that are not what TempleOS draws');

// Opening and saving gives back the same file, for everything Terry shipped as text.
let files = 0, sprites = 0;
for (const f of fs.readdirSync(TREE, {recursive: true, withFileTypes: true})) {
  if (!f.isFile() || !/\.(DD|HC|HH|TXT|IN|PRJ)$/.test(f.name)) continue;
  const b = read(path.join(f.parentPath, f.name));
  assert(Buffer.from(D.encode(D.decode(b))).equals(Buffer.from(b)), `${f.name} changes when it is saved`);
  assert(D.safe(b));
  files++;
  sprites += text(D.decode(b)).bins.size;
}

// Things nobody at TempleOS types.
assert.strictEqual(Buffer.from(D.encode('a\r\nb\rc')).toString(), 'a\nb\nc');
assert.throws(() => D.encode('ok “no”'), e => e.at === 3);
assert.throws(() => D.encode('x\n␀ BI=1,0,1 A␀'), e => e.at === 2);       // base64 cut short
assert.throws(() => D.encode('x\n␀ BI=1,0,1 AAAA'), e => e.at === 2);     // no second mark
assert.throws(() => D.encode('x\n␀ something'), e => e.at === 2);
assert(!D.safe(Uint8Array.of(65, 0, 1, 2, 3)));                            // a cut-off sprite
const one = D.HEAD + D.binLine(1, Uint8Array.of(1, 4, 0));
assert.strictEqual(D.decode(D.encode('a' + one + '\ntyped below it')), 'a\ntyped below it' + one); // text after a sprite is text
assert.strictEqual(D.decode(D.encode('a' + one + 'typed behind it')), 'atyped behind it' + one);
const say = s => text(s).errs.map(e => `${e.a}-${e.b} ${e.m}`);
assert.match(say('a $FG,1$ b $c')[0], /^11-13 This \$ is never closed/);
assert.match(say('$XX$')[0], /^1-3 TempleOS has no command/);
assert.match(say('$SP,"",BI=2$')[0], /^10-11 There is no picture 2/);
assert.match(say('$LK,"a",A=5$')[0], /^10-11 Text in "quotes"/);
assert.match(say('$LK+ZZ,"a"$')[0], /^4-6 TempleOS has no option/);
assert.deepStrictEqual(say('$FG,RED$ $LM+LX,4*(2+3)$ $TX+CX,"a" "b"$ $CM,-1,RE=2$ $$ $HX,16,8$'), []);
assert.strictEqual(text('$LM,4*(2+3)$').es[0].n, 20);
assert.strictEqual(text('$LM,1<<4+1$').es[0].n, 17);                       // HolyC's order, not C's
assert.strictEqual(text('ab$$c$TX,"d"$e').es[0].tag, 'ab$cde');
const e = text('ab$$c$TX,"d"$e').es[0];
assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(i => D.offset(e, i)), [0, 1, 2, 4, 10, 13]);

assert.match(say(`$FG,${'('.repeat(1e5)}$`)[0], /too deep/);

// Strange documents must not break the page either.
for (const s of ['$TX,"x",D="constructor"$', '$TX+LS,D="__proto__"$', '$CM,0,999999999$x', '$CM,-9,-9$x$BT,"a"$', '$PL,0$$HD,9$$FO,9$\nx', '$ID,-99999$x', '$RM$$WW,1$a b c', '$SCX$', '$TX,"a",SCX=99999999$', '$LM,40000$x\ty']) {
  const L = R.layout(text(s));
  R.paint(L, strip, 80, {top: 0});
  assert(L.rows <= 30000);
}

// Every command and option has a help text.
const help = require('../data/help.js');
assert.deepStrictEqual(Object.keys(help.commands).sort(), [...D.CMDS].sort());
assert.deepStrictEqual([...Object.keys(help.args), ...Object.keys(help.flags)].sort(), [...D.FLAGS, 'LS', 'SX', 'SY'].filter((x, i, a) => a.indexOf(x) === i).sort());

// Damaged sprites must neither throw nor hang: Shapes.DD's, with one byte changed.
const shapes = text(D.decode(read(path.join(__dirname, 'Shapes.DD')))), small = new Uint8Array(624 * 200);
let broken = 0, seed = 1;
for (const {data} of shapes.bins.values()) for (let i = 0; i < 20; i++, broken++) {
  const b = data.slice(), t0 = Date.now();
  seed = Math.imul(seed, 1103515245) + 12345 & 0x7fffffff;
  b[(seed >> 8) % b.length] = seed >> 4;
  R.paint(R.layout({es: [{t: 'SP', f: {T: true}, ty: 0, a: 0, b: 1, pos: {}, tag: '', data: b, num: 1}]}), small, 200, {time: 2});
  assert(Date.now() - t0 < 1000, 'a broken sprite takes too long');
}

assert.strictEqual(R.tune('4qA(B5eC#Rw.t').map(n => n.map(v => +v.toFixed(2))).join(' '), '440,0.4,0.36 493.88,0.4,0.4 554.37,0.2,0.18 0,0.2,0.18');

console.log(`${pages} pages like the real thing, ${files} files with ${sprites} sprites survive saving, ${broken} broken sprites do no harm`);
