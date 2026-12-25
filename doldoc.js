'use strict';
// DolDoc files: bytes <-> text, and text -> entries (Terry's DocLoad, DocSave and PrsDollarCmd).
// No DOM and no Node in here: the extension, the page view and the tests all share this file.
var DolDoc = (() => {

// TempleOS's characters 128-255. The last one is a solid block there, not the usual blank.
const HI = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■▮';
const CODE = new Uint8Array(65536); // character -> TempleOS byte, 0 = TempleOS doesn't have it
for (let i = 1; i < 128; i++) CODE[i] = i;
[...HI].forEach((c, i) => CODE[c.charCodeAt(0)] = i + 128);
// What pasted text is full of, and what to write instead.
const PLAIN = {'‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"', '–': '-', '—': '-', '−': '-', '…': '...', '\u00a0': ' ', '\u202f': ' ', '•': '·', '×': 'x', '\ufeff': '', '\u200b': '', 'β': 'ß', 'μ': 'µ'};
const FOREIGN = new RegExp(`[^\\x01-\\x7f${HI}]`, 'gu');

// Sprites come after the text, one line each: number, flags, use count and the bytes in base64, between two marks. What is
// typed behind the second mark is text again. HEAD goes above the first one.
const MARK = '␀', HEAD = `\n${MARK} Pictures${MARK}`, BIN = /(?:^|\r?\n)␀ (?:BI=(\d+),(\d+),(\d+) ([A-Za-z0-9+/]*={0,2})|Pictures)␀/g;
const toB64 = b => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); };
const ofB64 = s => { try { s = atob(s); } catch { return null; } const b = new Uint8Array(s.length); for (let i = 0; i < b.length; i++) b[i] = s.charCodeAt(i); return b; };
const binLine = (num, data, flags = 0, use = 1) => `\n${MARK} BI=${num},${flags},${use} ${toB64(data)}${MARK}`;

function decode(b) {
  let n = b.indexOf(0), t = '';
  if (n < 0) n = b.length;
  for (let i = 0; i < n; i++) t += b[i] < 128 ? String.fromCharCode(b[i]) : HI[b[i] - 128];
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  for (let p = n + 1; p + 16 <= b.length;) {
    const [num, flags, size, use] = [0, 4, 8, 12].map(o => v.getUint32(p + o, true));
    t += (p === n + 1 ? HEAD : '') + binLine(num, b.subarray(p + 16, p + 16 + size), flags, use);
    p += 16 + size;
  }
  return t;
}

// Throws an Error with .at = the offset of the first thing TempleOS could not store.
function encode(s) {
  const bins = [], fail = (at, m) => { throw Object.assign(Error(m), {at}); };
  const text = s.replace(BIN, (m, num, flags, use, data, at) => {
    if (!num) return '';
    const d = ofB64(data);
    if (!d || +num > 0xffffffff || +flags > 0xffffffff || +use > 0xffffffff) fail(at + 1, 'This picture line is damaged');
    bins.push([[+num, +flags, d.length, +use], d]);
    return '';
  });
  if (/(^|\n)␀/.test(text)) fail(/(^|\n)␀/.exec(s.replace(BIN, m => ' '.repeat(m.length))).index + 1, 'This picture line is damaged');
  const t = text.replace(/\r\n?/g, '\n'), out = new Uint8Array(t.length + (bins.length ? 1 : 0) + bins.reduce((n, [, d]) => n + 16 + d.length, 0));
  let p = 0;
  for (; p < t.length; p++) {
    const c = CODE[t.charCodeAt(p)];
    if (!c) { FOREIGN.lastIndex = 0; const m = FOREIGN.exec(s); fail(m ? m.index : 0, `TempleOS has no character “${m ? m[0] : '\\0'}”`); }
    out[p] = c;
  }
  if (bins.length) p++;
  const v = new DataView(out.buffer);
  for (const [head, d] of bins) {
    head.forEach((n, i) => v.setUint32(p + 4 * i, n, true));
    out.set(d, p + 16);
    p += 16 + d.length;
  }
  return out;
}

// Would saving give back the same file? (Windows line ends are the one thing we do tidy up.)
function safe(b) {
  try {
    const x = b.filter(c => c !== 13), y = encode(decode(b)).filter(c => c !== 13);
    return x.length === y.length && x.every((c, i) => c === y[i]);
  } catch { return false; }
}

const CMDS = 'TX CR SR TB PB CU MK PT CL PL LM RM HD FO ID FG BG FD BD WW HL BK IV UL SX SY CM AN LK BT DA CB LS MA MU HX TR SP IB IS SO HC ER'.split(' ');
const ARGS = 'T LEN A D HTML LE LM RE RM BI BP RT SX SY SCX U'.split(' '); // these take =value
const FLAGS = [...ARGS, ...'LC LIS RC RIS LX CX RX TY CY BY HL WW BK IV SEL UL TC PRY MRX WR L X Q FST B S BD C CA RD UD P M TRM Z H TR LS SK PU SIF FS NC DD DL DRT'.split(' ')];
const COLORS = 'BLACK BLUE GREEN CYAN RED PURPLE BROWN LTGRAY DKGRAY LTBLUE LTGREEN LTCYAN LTRED LTPURPLE YELLOW WHITE'.split(' ');
const RAW = 'I0 U0 I8 U8 I16 U16 I32 U32 I64 U64 F32 UF32 F64 UF64'.split(' ');
const DFT = {TX: 'T', DA: 'P TRM T DL DRT', CM: 'LE RE', AN: 'T', LK: 'L T', MA: 'X T', MU: 'X T', BT: 'X B T', CB: 'CA P T DRT', LS: 'LS P T DRT', HX: 'P Z', TR: 'TR C CA T', SP: 'T', IB: 'T', IS: 'T', SO: 'T', HC: 'T'};
const ONE = new Set('PL LM RM HD FO ID FG BG FD BD WW HL BK IV UL SX SY'.split(' ')); // these take one number
const ATTR = {BK: 1 << 28, IV: 1 << 29, SEL: 1 << 30, UL: 1 << 31}; // these are bits of a text cell, too
const NAMES = {TRUE: 1, FALSE: 0, ON: 1, OFF: 0};
COLORS.forEach((c, i) => NAMES[c] = i);
const NONE = -(2 ** 31); // "no number given"

const ESC = {0: '\0', "'": "'", '`': '`', '\\': '\\', '"': '"', d: '$', n: '\n', r: '\r', t: '\t'};
const chr = n => n < 128 ? String.fromCharCode(n) : HI[n - 128];
const unescape = s => s.replace(/\\(?:[xX]([\da-fA-F]{1,2})|([0'`\\"dnrt]))/g, (m, h, c) => h ? chr(parseInt(h, 16)) : ESC[c]).split('\0')[0];

const TOKEN = /\s*(?:([A-Za-z_\x80-\uffff][\w\x80-\uffff]*)|(0[xX][\da-fA-F]+|0[bB][01]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)|"((?:[^"\\]|\\[^])*)"?|'((?:[^'\\]|\\[^])*)'?|(<<|>>|[^]))/y;
const PREC = {'<<': 7, '>>': 7, '*': 6, '/': 6, '%': 6, '&': 5, '^': 4, '|': 3, '+': 2, '-': 2}; // HolyC's own order
const OPS = {'<<': (a, b) => a * 2 ** b, '>>': (a, b) => Math.floor(a / 2 ** b), '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, '&': (a, b) => a & b, '^': (a, b) => a ^ b, '|': (a, b) => a | b, '+': (a, b) => a + b, '-': (a, b) => a - b};

// What stands between two dollars (src, which starts at offset `at` of the document) -> an entry.
function command(src, at, err) {
  const e = {t: 'ER', f: {}, ty: 0, a: at - 1, b: at + src.length + 1, pos: {}};
  let tok;
  const next = () => {
    const from = TOKEN.lastIndex, m = TOKEN.exec(src);
    if (!m) { TOKEN.lastIndex = src.length; tok = {k: '', a: at + src.length, b: at + src.length}; return; }
    const k = ['id', 'num', 'str', 'chr', 'op'][[1, 2, 3, 4, 5].findIndex(i => m[i] !== undefined)];
    tok = {k, v: m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5], a: at + from + m[0].length - m[0].trimStart().length, b: at + from + m[0].length};
  };
  const fail = m => { throw {m, a: tok.k ? tok.a : e.a, b: tok.k ? tok.b : e.b}; };
  const flag = on => {
    if (tok.k !== 'id' || !FLAGS.includes(tok.v)) return -1;
    const v = tok.v;
    if (on) e.f[v] = true; else delete e.f[v];
    if (ATTR[v]) e.ty = on ? e.ty | ATTR[v] : e.ty & ~ATTR[v];
    next();
    return FLAGS.indexOf(v);
  };
  const value = () => {
    let v;
    if (tok.v === '-' && tok.k === 'op') { next(); return -value(); }
    if (tok.v === '+' && tok.k === 'op') { next(); return value(); }
    if (tok.v === '~' && tok.k === 'op') { next(); return ~value(); }
    if (tok.v === '(' && tok.k === 'op') { next(); v = expr(); if (tok.v !== ')') fail('A ) is missing here'); }
    else if (tok.k === 'num') v = Number(tok.v);
    else if (tok.k === 'chr') v = [...unescape(tok.v)].reduceRight((n, c) => n * 256 + (CODE[c.charCodeAt(0)] || 63), 0);
    else if (tok.k === 'id' && Object.hasOwn(NAMES, tok.v)) v = NAMES[tok.v];
    else fail('A number or a color belongs here');
    next();
    return v;
  };
  const expr = (min = 0) => {
    let v = value();
    for (let op, p; tok.k === 'op' && (p = PREC[op = tok.v]) > min;) { next(); v = OPS[op](v, expr(p)); }
    return v;
  };
  const string = () => {
    if (tok.k !== 'str') fail('Text in "quotes" belongs here');
    const a = tok.a;
    let s = '', b;
    while (tok.k === 'str') { s += tok.v; b = tok.b; next(); } // "a" "b" is "ab"
    return [unescape(s), a, b];
  };
  const commas = () => { while (tok.k === 'op' && tok.v === ',') next(); };
  TOKEN.lastIndex = 0;
  try {
    next();
    const name = tok.v, color = tok.k === 'id' ? COLORS.indexOf(name) : -1;
    if (color < 0 && !(tok.k === 'id' && CMDS.includes(name))) fail(tok.k ? `TempleOS has no command “${name}”` : 'There is no command between these dollar signs');
    const t = color < 0 ? name : 'FG';
    e.name = [tok.a, tok.b];
    next();
    if (t === 'ER') fail('ER stands for a broken command');
    e.t = t;
    for (const x of (DFT[t] || '').split(' ')) if (x) e.f[x] = true;
    if (/^(LK|MA|MU|TR)$/.test(t)) e.ty = ATTR.UL;
    while (tok.k === 'op' && (tok.v === '+' || tok.v === '-')) {
      const on = tok.v === '+';
      next();
      if (flag(on) < 0) { if (tok.k === 'id') fail(`TempleOS has no option “${tok.v}”`); break; }
    }
    if (t === 'HX') { commas(); e.LEN = Math.trunc(expr()); commas(); e.width = Math.trunc(expr()); }
    if (ONE.has(t)) { commas(); if (tok.k) { e.pos.n = [tok.a]; e.n = Math.trunc(expr()); e.pos.n[1] = tok.k ? tok.a : e.b - 1; } else e.n = color < 0 ? NONE : color; }
    for (const done = new Set();;) {
      commas();
      let j = flag(true), v;
      const open = ARGS.findIndex((x, i) => e.f[x] && !done.has(i));
      if (open < 0) break;
      if (tok.k === 'op' && tok.v === '=') { next(); if (j < 0) fail('There is no name in front of this ='); } else j = open;
      if (done.has(j)) fail('This is here twice');
      done.add(j);
      const x = ARGS[j];
      if (x === undefined) continue; // an option that takes no value was given one
      const a = tok.a;
      if (x === 'T') {
        if (e.tag !== undefined) continue;
        [v] = string();
        e.raw = v;
        e.tag = t === 'CB' ? `[X] ${v}` : e.f.LS ? (v[0] === '[' ? v : `[${v}]`) : e.f.TR ? `+] ${v}` : v;
      } else if (x === 'RT') {
        if (!RAW.includes(tok.v)) fail('A type like I64 belongs here');
        e.RT = tok.v;
        next();
      } else if (/^(A|D|HTML|LM|RM|BP)$/.test(x)) {
        e[x] = string()[0];
        // ponytail: a data field shows its label only, its value lives in a running HolyC program
        if (x === 'A' && t === 'DA') e.tag = e.A.slice(0, e.A.indexOf(':') + 1);
        if (x === 'D' && e.f.LS && e.tag === undefined) e.tag = '[]';
        if (/^[LR]M$/.test(x) && t === 'MA' && e.tag === undefined) e.tag = e[x];
      } else {
        if (!tok.k) fail(`${x}= needs a number`);
        e[x] = expr();
        if (!/^(LEN|LE|RE|U)$/.test(x)) e[x] = Math.trunc(e[x]);
        if (x === 'SX') e.ty |= (e.SX & 31) << 16;
        if (x === 'SY') e.ty |= (e.SY & 31) << 21;
      }
      e.pos[x] = [a, tok.k ? src.slice(0, tok.a - at).trimEnd().replace(/,$/, '').length + at : e.b - 1];
    }
    return e;
  } catch (x) {
    if (x instanceof RangeError) x = {a: e.a, b: e.b, m: 'This is too deep'}; // a mile of brackets
    if (!x.m) throw x;
    err(x.a, x.b, x.m);
    return {t: 'ER', f: {}, ty: 0, a: e.a, b: e.b, pos: {}, name: e.name};
  }
}

let kept = new Map(); // the pictures of the last call, so that typing doesn't decode them again each time

// The whole text -> {es: entries, bins: number -> {data,a,b}, errs: [{a,b,m,warn}], need: sprites of other files}.
// `other` has the sprites of other files (BP=) that have been read so far: name -> bytes.
function parse(s, other = new Map()) {
  const es = [], bins = new Map(), errs = [], need = [], renum = new Map(), keep = new Map();
  const err = (a, b, m, warn = false) => errs.push({a, b, m, warn});
  // Character 5 is TempleOS's stored cursor, which draws nothing: it stands in for the sprite lines here.
  s = s.replace(BIN, (m, num, flags, use, data, at) => {
    if (!num) return '\x05'.repeat(m.length);
    const a = at + m.indexOf(MARK), b = at + m.length, d = kept.get(data) ?? ofB64(data);
    keep.set(data, d);
    if (!d) err(a, b, 'This picture line is damaged');
    else if (bins.has(+num)) err(a, b, `There is already a picture ${num}`);
    else bins.set(+num, {data: d, a, b, used: false});
    return '\x05'.repeat(m.length);
  });
  kept = keep;
  s = s.replace(/(^|\n)␀[^\n]*/g, (m, nl, at) => { err(at + nl.length, at + m.length, 'This picture line is damaged'); return '\x05'.repeat(m.length); });
  for (const m of s.matchAll(FOREIGN)) {
    err(m.index, m.index + m[0].length, `TempleOS has no character “${m[0]}”`);
    errs.at(-1).plain = PLAIN[m[0]];
  }
  // Neighboring text with the same options is one entry, so that words wrap across the seams.
  const text = (t, a, b, key, e) => {
    const last = es.at(-1);
    if (last?.key === key) { last.map.push(last.tag.length, a); last.tag += t; last.b = b; }
    else es.push(Object.assign(e, {key, tag: t, map: [0, a]}));
  };
  const RUN = /[^\x05\t\r\n$]+/y, NL = /\r*\n?\r*/y;
  for (let i = 0, j; i < s.length; i = j) {
    const c = s[i], plain = {t: 'TX', f: {T: true}, ty: 0, a: i, pos: {}};
    j = i + 1;
    if (c === '\t') es.push({t: 'TB', f: {}, ty: 0, a: i, b: j, pos: {}});
    else if (c === '\n' || c === '\r') {
      NL.lastIndex = i;
      j += NL.exec(s)[0].length - 1;
      es.push({t: 'CR', f: {}, ty: 0, a: i, b: j, pos: {}});
    } else if (c === '$') {
      j = s.indexOf('$', i + 1) + 1;
      if (!j) { err(i, s.length, 'This $ is never closed, so TempleOS drops the rest of the document. Write $$ to show a dollar sign'); break; }
      const src = s.slice(i + 1, j - 1).replaceAll('\x05', '');
      if (!src) { text('$', i, j, 'T,0', {...plain, b: j}); continue; }
      let e = command(src, i + 1, err);
      if (e.f.BI) {
        const own = bins.get(e.BI);
        if (own) own.used = true;
        if (e.f.BP && !other.has(e.BP)) need.push(e.BP);
        e.data = e.f.BP ? other.get(e.BP) : own?.data;
        if (!e.data) {
          err(...(e.pos.BP || e.pos.BI), e.f.BP ? `There is no picture ${e.BP}` : `There is no picture ${e.BI} in this document`);
          e = {...e, t: 'ER', f: {}};
        } else {
          if (!renum.has(e.BP ?? e.BI)) renum.set(e.BP ?? e.BI, renum.size + 1);
          e.num = renum.get(e.BP ?? e.BI); // TempleOS numbers them by first use
        }
      }
      const f = e.f;
      if (e.t === 'CU' || e.t === 'SR') continue;
      if (e.t === 'TX' && !(f.D || f.HTML || f.A || f.BP || f.SCX || f.TC)) {
        if (e.tag || f.TR || f.LS) text(e.tag || '', (e.pos.T?.[0] ?? i) + 1, j, `${Object.keys(f).sort()},${e.ty}`, e);
      } else es.push(e);
    } else if (c !== '\x05') {
      RUN.lastIndex = i;
      const t = RUN.exec(s)[0];
      j = i + t.length;
      text(t, i, j, 'T,0', {...plain, b: j});
    }
  }
  for (const b of bins.values()) if (!b.used) err(b.a, b.b, 'No command on the page shows this picture. TempleOS drops it when it saves', true);
  const seen = {};
  for (const e of es) if (e.f.TR) e.id = `${e.tag}#${seen[e.tag] = (seen[e.tag] || 0) + 1}`; // finds a tree again after an edit
  // $CL$ wipes everything before it, except what has +H.
  for (let k; (k = es.findLastIndex(e => e.t === 'CL')) >= 0;) {
    const all = es[k].f.H;
    es.splice(0, k + 1, ...es.slice(0, k).filter(e => e.f.H && !all));
  }
  return {es, bins, errs, need};
}

// Offset in the text of character `col` of a text entry.
function offset(e, col) {
  if (!e.map) return e.a;
  let i = e.map.length - 2;
  while (i > 0 && e.map[i] > col) i -= 2;
  return Math.min(e.map[i + 1] + col - e.map[i], (e.map[i + 3] ?? e.b) - 1);
}

return {HI, CODE, HEAD, BIN, CMDS, ARGS, FLAGS, COLORS, NONE, ATTR, toB64, ofB64, binLine, decode, encode, safe, parse, offset};
})();
if (typeof module !== 'undefined') module.exports = DolDoc;
