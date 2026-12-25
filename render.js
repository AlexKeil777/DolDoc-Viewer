'use strict';
// Lays a document out and draws it, pixel for pixel like TempleOS: a port of DocRecalc, DocHighlight, Sprite3
// and the drawing routines behind them. No DOM and no Node in here. test/test.js holds it against the real thing.
var Render = (() => {
const D = typeof require === 'function' ? require('./doldoc.js') : DolDoc;
const T = typeof require === 'function' ? require('./data/templeos.js') : TOS;

const PALETTE = [0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa, 0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff];
const font = D.ofB64(T.font), empty = D.ofB64(T.empty);
const names = new Map(); // name -> [kind, 'file:line']
for (const s of T.syms.split('\n')) { const [n, t, l] = s.split('|'); names.set(n, [+t, l]); }

const {BK, IV, SEL, UL} = D.ATTR, BLANK = 0xf000;
const i16 = v => v << 16 >> 16;
const code = c => D.CODE[c] || 63; // what TempleOS doesn't have shows as ?
const MAX_ROWS = 30000; // ponytail: a page ends there, three times as long as TempleOS's longest document. More takes too much memory
const own = (table, name) => Object.hasOwn(table, name) ? table[name] : undefined;

// Kind of a name in the symbol table -> color: exported, -, define, global, class, type, function, -, -, keyword, asm keyword, opcode, register
const KIND = [13, 0, 3, 11, 9, 1, 5, 0, 0, 1, 1, 1, 12];
const isWord = c => c > 127 || c > 47 && c < 58 || c > 63 && c < 91 || c === 95 || c > 96 && c < 123;

// Entries -> a grid of text cells plus a list of sprites.
// A cell is TempleOS's: character | color<<8 | background<<12 | x shift<<16 | y shift<<21 | BK IV SEL UL.
// y0 is the row the window is scrolled to; only entries that stick to the window (+TY +CY +BY without +PRY) care.
function layout(doc, {W = 78, H = 57, y0 = 0, hl = false, closed = e => !!e.f.C} = {}) {
  const {es} = doc, n = es.length, hidden = Uint8Array.from(es, e => e.f.SK || e.f.FS ? 1 : 0);
  let cells = new Uint32Array(W * 256).fill(BLANK), from = new Int32Array(W * 256).fill(-1), who = from.slice(), me = -1; // offset in the text and entry behind each cell
  const L = {W, sprites: [], scrolls: [], at: new Array(n), sticks: false};
  let x = 0, y = 0, pl = 0, maxY = 0;                       // pl = line on the page
  let cur = 0xf0, dft = 0xf0, on = 0, ww = false;           // colors, BK IV UL, word wrap (hl = highlighting)
  let lm = 0, lmA = 0, rm = W - 1, ind = 0, hd = 0, ft = 0, page = 66, sx = 0, sy = 0;
  let state = 0, depth = 0, parens = 0, braces = 0;         // of the highlighter

  const put = (x, y, v, at) => {
    if (x < 0 || x >= W || y < 0 || y >= MAX_ROWS) return;
    if (y * W >= cells.length) {
      const size = Math.max(cells.length * 2, (y + 1) * W), c = new Uint32Array(size).fill(BLANK), f = new Int32Array(size).fill(-1), w = f.slice();
      c.set(cells); f.set(from); w.set(who); cells = c; from = f; who = w;
    }
    cells[y * W + x] = v; from[y * W + x] = at; who[y * W + x] = me;
  };
  const adjust = start => {
    // ponytail: Terry's loop never ends when header+footer fill the page, ours gives up after a few rounds
    for (let i = 0; i < 9; i++) {
      if (start) x = ind + lm;
      x = Math.max(x, ind + lm);
      if (pl < 0) pl = page + pl % page; else if (pl >= page) pl %= page;
      if (pl < hd) { y += hd - pl; pl = hd; }
      else if (pl >= page - ft) { y += ft + hd; pl = hd; }
      else return;
      start = true;
    }
  };
  const place = (f, k) => {
    if (f.MRX) x = f.LX ? lmA : f.RX ? rm - (k - 1) : f.CX ? Math.floor((rm + lmA) / 2) - (k >> 1) : x;
    else x = f.LX ? 0 : f.RX ? W - k : f.CX ? (W - k) >> 1 : x;
    const old = y;
    if (f.PRY) y += f.TY ? -pl : f.BY ? page - pl : f.CY ? (page >> 1) - pl : 0;
    else if (f.TY || f.BY || f.CY) { L.sticks = true; y = y0 + (f.TY ? 0 : f.BY ? H - 1 : H >> 1); }
    if (y === old) return;
    pl += y - old;
    pl = pl < 0 ? page + pl % page : pl % page;
    if (pl < hd) { y += hd - pl; pl = hd; }
    if (pl >= page - ft) { y += ft + hd; pl = hd; }
  };
  const border = (x0, y0, f, a) => {
    const s = f.S ? 1 : 0, c = (x, y, ch) => put(x, y, (a & 0xff00 | ch + s) >>> 0, -1), r = x - 1, b = y;
    c(x0 - 1, y0 - 1, 6); c(r + 1, y0 - 1, 8); c(x0 - 1, b + 1, 10); c(r + 1, b + 1, 12);
    for (let i = x0; i <= r; i++) { c(i, y0 - 1, 2); c(i, b + 1, 2); }
    for (let i = y0; i <= b; i++) { c(x0 - 1, i, 4); c(r + 1, i, 4); }
  };
  const newline = (f, a, at) => { // the background reaches the right edge
    const x0 = x, y0 = y;
    if (!f.DD) for (let i = Math.max(x, 0); i < W && (y < 0 || y * W + i >= cells.length || !(cells[y * W + i] & 255)); i++) put(i, y, cur << 8, at);
    if (hl && state === 4) state = 0;
    y++; pl++;
    adjust(true);
    if (f.B) border(x0, y0, f, a);
    maxY = Math.max(maxY, y);
  };
  const highlight = (t, a) => {
    const out = new Uint32Array(t.length), m = a & 0xfffff000;
    let i = 0;
    const put = fg => { out[i] = (t[i] | (fg < 0 ? a : m | fg << 8)) >>> 0; i++; };
    const quoted = q => {
      for (let last = 0; i < t.length;) {
        const c = t[i];
        put(6);
        if (last !== 92 && c === q) return true;
        last = last === 92 && c === 92 ? 0 : c;
      }
      state = q === 39 ? 1 : 2; depth = 0;
    };
    const comment = () => {
      for (let last = 0; i < t.length;) {
        const c = t[i];
        put(2);
        if (last === 42 && c === 47) { if (!--depth) return true; } else if (last === 47 && c === 42) depth++;
        last = c;
      }
      state = 3;
    };
    const line = () => { while (i < t.length) put(2); state = 4; depth = 0; };
    let go = state === 1 ? quoted(39) : state === 2 ? quoted(34) : state === 3 ? comment() : state === 4 ? line() : true;
    while (go) {
      if (i >= t.length) { state = 0; depth = 0; break; }
      const c = t[i];
      if (isWord(c)) {
        let j = i, w = '';
        while (j < t.length && isWord(t[j])) w += t[j] < 128 ? String.fromCharCode(t[j++]) : D.HI[t[j++] - 128];
        const fg = names.has(w) ? KIND[names.get(w)[0]] : -1;
        while (i < j) put(fg);
      } else if (c === 47 && t[i + 1] === 47) go = line();
      else if (c === 47 && t[i + 1] === 42) { put(2); put(2); depth = 1; go = comment(); }
      else if (c === 39 || c === 34) { put(6); go = quoted(c); }
      else put((c === 40 ? parens++ & 1 : c === 41 ? --parens & 1 : c === 123 ? braces++ & 1 : c === 125 ? --braces & 1 : 0) ? 7 : -1);
    }
    return out;
  };

  for (let i = 0; i < n; i++) {
    const e = es[i], f = e.f, t = e.t;
    if (hidden[i]) continue;
    me = i;
    let tag = f.D && !f.LS ? own(T.defs, e.D) ?? '' : f.TC ? '' : e.tag ?? '';
    if (f.LS && (f.M || !f.P)) { // an item of a list of defines
      const list = own(T.lists, e.D) ?? [];
      tag = `[${list[e.raw === undefined ? 0 : list.indexOf(e.raw.replace(/^\[|\]$/g, ''))] ?? ''}]`;
    }
    if (f.BI && /^<\d/.test(tag)) tag = `<${e.num}>`;
    if (f.TR && tag.length > 1) tag = (closed(e) ? '+]' : '-]') + tag.slice(2);
    else if (t === 'CB') tag = (f.C ? '[X]' : '[ ]') + tag.slice(3);
    const edits = t === 'TX' && !(f.D || f.HTML || f.A || f.BP || f.SCX || f.TC);
    const source = e.map ? col => D.offset(e, col) : e.pos.T && !f.D ? col => Math.min(Math.max(e.pos.T[0] + 1 + col - tag.length + (e.raw ?? '').length, e.pos.T[0] + 1), e.pos.T[1] - 1) : () => e.a;
    let attr, x1, y1, k, prev = i && es[i - 1].t;
    // One round for each line that the entry wraps onto.
    for (let at = 0; ; ) {
      k = f.SCX ? e.SCX : tag.length - at;
      place(f, k);
      const split = ww && k > 0 && (() => {
        let room = rm + 1 - x, j = room;
        if (edits) {
          if (i === n - 1) j = --room; // TempleOS keeps a column for its cursor, which is at the end
          if (k > room) {
            for (; j > 8 - (x + 1 - lm) && j >= 0; j--) { const c = tag.charCodeAt(at + j); if (c === 32 || c === 31) { room = j + 1; break; } }
            if (room > 0 && room < k) return room;
          }
          if (k === room) return 0;
        }
        return k >= room && !['CR', 'SR', 'CM'].includes(prev) ? -1 : 0;
      })();
      const fg = f.BI && tag[0] === '<' ? 10 : t === 'SP' ? (f.LE ? cur & 15 : f.L ? 4 : f.LM ? 9 : f.TR || f.LS ? 5 : 10) :
        {HC: 10, LK: 4, MA: 9, AN: 8, TR: 5, LS: 5}[t] ?? cur & 15;
      attr = ((cur & 0xf0) << 8 | fg << 8 | on | (sx & 31) << 16 | (sy & 31) << 21 | e.ty) >>> 0;
      if (split < 0) { newline({}, attr, source(at)); prev = 'CR'; continue; }
      x1 = x; y1 = y;
      const len = split || k;
      if (f.T || f.D) {
        if (f.SCX) {
          if (tag && e.SCX > 0 && !f.DD) L.scrolls.push({x, y, i, tag: Uint8Array.from(tag, c => code(c.charCodeAt(0))), len: Math.min(e.SCX, W), attr, at: e.a});
          x += tag ? Math.max(e.SCX, 0) : 0;
        } else {
          if (!f.DD) {
            const chars = Uint8Array.from({length: len}, (_, j) => code(tag.charCodeAt(at + j)));
            const out = t === 'TX' && hl ? highlight(chars, attr) : chars.length ? Uint32Array.from(chars, c => (c | attr) >>> 0) : [];
            for (let j = 0; j < len; j++) put(x + j, y, out[j], source(at + j));
          }
          x += len;
        }
      }
      if (!split) break;
      if (f.B) border(x1, y1, f, attr);
      at += split;
      prev = 'SR';
      place(f, 0);
      newline(f, attr, source(at)); // the line break takes over the options of the text it breaks
    }
    L.at[i] = [x1, y1];
    const num = e.n;
    switch (t) {
      case 'CR': newline(f, attr, e.a); break;
      case 'TB': for (const to = x + 8 & ~7; x < to; x++) if (!f.DD) put(x, y, attr, e.a); break;
      case 'PB': y += page - pl; pl = 0; adjust(true); break;
      case 'PT': cur = cur & 0xf0 | 2; break;
      case 'PL': page = Math.max(i16(num + (f.WR ? H : 0)), 1); adjust(false); break;
      case 'LM': lmA = num; lm = i16(num); adjust(true); break;
      case 'RM': rm = f.WR ? W - 1 - num : num; adjust(false); break;
      case 'HD': hd = i16(num); adjust(false); break;
      case 'FO': ft = i16(num); adjust(false); break;
      case 'ID': ind = i16(f.LX ? num : ind + num); adjust(true); break;
      case 'FG': case 'FD': cur = cur & 0xf0 | (num === D.NONE ? dft & 15 : num & 255); if (t === 'FD') dft = dft & 0xf0 | cur & 15; break;
      case 'BG': case 'BD': cur = (cur & 15 | (num === D.NONE ? dft & 0xf0 : num << 4)) & 255; if (t === 'BD') dft = dft & 15 | cur & 0xf0; break;
      case 'WW': ww = !!num; break;
      case 'HL': hl = !!num; break;
      case 'BK': case 'IV': case 'UL': on = num ? on | D.ATTR[t] : on & ~D.ATTR[t]; break;
      case 'SX': sx = num; break;
      case 'SY': sy = num; break;
      case 'CM':
        x += Math.trunc(e.LE || 0);
        if (f.PRY) { const old = pl; pl = f.TY ? 0 : f.BY ? page - 1 : f.CY ? page >> 1 : pl; y += pl - old; }
        y += Math.trunc(e.RE || 0); pl += Math.trunc(e.RE || 0);
        adjust(false);
        break;
      case 'SP': if (!f.DD) L.sprites.push({e, x: f.FST ? x - k : x, y, attr, cur}); break;
    }
    if (f.B && t !== 'CR') border(x1, y1, f, attr);
    maxY = Math.max(maxY, y);
    if (f.TR) { // it folds everything from the next indent until that indent is undone
      let j = i + 1;
      while (j < n && es[j].t !== 'ID' && !es[j].f.TR) j++;
      if (j < n && es[j].t === 'ID') {
        const c = closed(e) ? 1 : 0;
        let deep = ind;
        do {
          hidden[j] = c;
          if (es[j].t === 'ID') deep = es[j].f.LX ? es[j].n : deep + es[j].n;
          j++;
        } while (j < n && deep > ind);
      }
      e.end = j; // the first entry after the branch
    }
  }
  L.rows = Math.min(maxY + 1, MAX_ROWS);
  while (cells.length < L.rows * W) put(0, L.rows - 1, BLANK, -1);
  Object.assign(L, {cells, from, who, es, hidden, end: [x, y]});
  for (const s of L.sprites) s.ops = elements(s.e.data) || elements(empty); // an unknown shape makes TempleOS show its "empty" sprite
  L.spins = L.sprites.some(s => s.ops.some(o => o.t === 24 || o.t === 25));
  L.blinks = cells.some(c => c & BK) || L.sprites.some(s => s.attr & BK);
  return L;
}

// The shapes a sprite is made of, or null if it is damaged.
const parts = new WeakMap(), reaches = new WeakMap();
const elements = b => { if (!parts.has(b)) parts.set(b, split(b)); return parts.get(b); };
// Sizes without what follows, by type:
const SIZE = [1, 2, 3, 5, 17, 1, 1, 9, 9, 13, 17, 5, 17, 25, 13, 25, 29, 5, 5, 5, 5, 9, 9, 17, 9, 21, 17, 9, 9, 9];
function split(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length), ops = [];
  for (let p = 0; p < b.length;) {
    const t = b[p] & 127;
    if (!t) return ops;
    if (t >= SIZE.length || p + SIZE[t] > b.length) return null;
    const i = o => v.getInt32(p + o, true);
    let more = 0;
    if (t === 11) more = i(1) * 8;
    else if (t >= 27) more = b.indexOf(0, p + 9) + 1 - p - 9;
    else if (t === 23) more = i(9) < 0 || i(13) < 0 ? -1 : (i(9) + 7 & ~7) * i(13);
    else if (t === 9) more = i(1) * 3 + 7 >> 3;
    else if (t >= 17 && t <= 20) more = i(1) * 12;
    else if (t === 24) more = i(1) < 0 || i(5) < 0 ? -1 : i(1) * 12 + i(5) * 16;
    else if (t === 25) more = i(13) < 0 || i(17) < 0 ? -1 : i(13) * 12 + i(17) * 16;
    if (more < 0 || p + SIZE[t] + more > b.length) return null;
    ops.push({t, b: b.subarray(p, p + SIZE[t] + more), v: new DataView(b.buffer, b.byteOffset + p, SIZE[t] + more)});
    p += SIZE[t] + more;
  }
  return null; // no end mark
}

// ---- Drawing. Numbers are TempleOS's 32.32 fixed point, held in doubles.
const S = 2 ** 32, tr = Math.trunc, fl = Math.floor, abs = Math.abs, hi = v => fl(v / S), div = (a, b) => tr(a * S / b);
const PENS = 64, pen = [], lo = [], hiEdge = []; // round pens by width: their pixels, and the left and right end of each row
for (let w = 0; w < PENS; w++) {
  pen[w] = []; lo[w] = new Int32Array(w); hiEdge[w] = new Int32Array(w);
  for (let y = 1; y <= w; y++) for (let x = 1; x <= w; x++) if ((2 * y - w - 1) ** 2 + (2 * x - w - 1) ** 2 < (w + 1) ** 2) {
    const c = x - 1 - (w >> 1);
    pen[w].push([x - 1, y - 1]);
    lo[w][w - y] = Math.min(lo[w][w - y], c);
    hiEdge[w][w - y] = Math.max(hiEdge[w][w - y], c);
  }
}
// n*f + r without its fraction. Terry's FPU has more digits than a double: 50 * (1/50) stays just below 1 there.
const cut = (n, f, r = 0) => {
  const p = n * f, s = r + p, c = 134217729 * f, h = c - (c - f), off = (r - s) + p + (n * h - p + n * (f - h)), i = tr(s);
  return s === i && off * i < 0 ? i - Math.sign(i) : i;
};
const STEEP = 2.7500000000000004; // what TempleOS's compiler makes of 2.75
const IDENT = [S, 0, 0, 0, 0, S, 0, 0, 0, 0, S, 0, 0, 0, 0, S];
const mul = (a, b) => a.map((_, n) => { let s = 0; for (let k = 0; k < 4; k++) s += a[k + (n & ~3)] * b[(n & 3) + 4 * k]; return tr(s / S); });
const turn = (m, axis, a) => {
  const c = tr(Math.cos(a) * S), s = tr(Math.sin(a) * S), r = IDENT.slice();
  if (axis === 'x') { r[5] = r[10] = c; r[9] = s; r[6] = -s; }
  if (axis === 'y') { r[0] = r[10] = c; r[8] = -s; r[2] = s; }
  if (axis === 'z') { r[0] = r[5] = c; r[4] = s; r[1] = -s; }
  return mul(r, m);
};
const norm = r => Math.sqrt([0, 1, 2].reduce((n, j) => n + fl((r[4 * j] + r[4 * j + 1] + r[4 * j + 2]) * (j ? 37837 : 37838) / S) ** 2, 0)) * 65536;

// Draws onto fb, W x H bytes, one color each.
function pencil(fb, W, H) {
  let c0 = 0, c1 = 0, mode = 0, odds = 0, thick = 1; // mode 1 = checkered in two colors, 2 = random mix of them
  let turned = false, r = IDENT, rnorm = S, ox = 0, oy = 0, oz = 0, mirror = null, db = null, seed = 1, fuel = 0;
  const box = [0, 0, 0, 0]; // what has been painted

  const mark = (x, y) => { if (x < box[0]) box[0] = x; if (x > box[2]) box[2] = x; if (y < box[1]) box[1] = y; if (y > box[3]) box[3] = y; };
  const burn = n => { if (!((fuel -= n) > 0)) throw Error('fuel'); }; // a damaged sprite must not hang the editor
  const put = (x, y, z) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = y * W + x;
    if (db) { if (z > db[i]) return; db[i] = z; }
    fb[i] = mode === 1 && (x ^ y) & 1 ? c1 : c0;
    mark(x, y);
  };
  const rand = () => (seed = Math.imul(seed, 1103515245) + 12345 & 0x7fffffff) >> 8 & 0xffff;
  // A row (or a column) of pixels from a1 to a2, with the depth going from z1 to z2.
  const span = (down, a1, a2, b, z1, z2) => {
    burn(1);
    if (a1 > a2) { [a1, a2] = [a2, a1]; [z1, z2] = [z2, z1]; }
    if (b < 0 || b >= (down ? W : H)) return;
    const dz = a2 > a1 ? div(z2 - z1, a2 - a1) : 0, end = Math.min(a2, (down ? H : W) - 1);
    let z = z1 * S;
    if (a1 < 0) { z -= dz * a1; a1 = 0; }
    if (a1 > end) return;
    mark(down ? b : a1, down ? a1 : b); mark(down ? b : end, down ? end : b);
    let dice = mode === 2 ? rand() : 0;
    for (let a = a1, i = down ? a1 * W + b : b * W + a1, step = down ? W : 1; a <= end; a++, i += step, z += dz) {
      if (!db || hi(z) <= db[i]) {
        if (db) db[i] = hi(z);
        fb[i] = mode === 2 ? (dice < odds ? c1 : c0) : mode === 1 && (a ^ b) & 1 ? c1 : c0;
      }
      if (mode === 2) dice = rand();
    }
  };
  const xf = ([x, y, z]) => turned ? [
    fl((r[0] * x + r[1] * y + r[2] * z + r[3]) / S) + ox,
    fl((r[4] * x + r[5] * y + r[6] * z + r[7]) / S) + oy,
    fl((r[8] * x + r[9] * y + r[10] * z + r[11]) / S) + oz] : [x, y, z];
  const reflect = p => {
    const {n, o} = mirror, d = fl((( p[0] - o[0]) * n[0] + (p[1] - o[1]) * n[1] + (p[2] - o[2]) * n[2]) / 65536);
    const off = n.map(v => d * fl(v / 32768)), a = p.map((v, i) => v * S - off[i]), b = p.map((v, i) => v * S + off[i]);
    const far = q => q.reduce((s, v, i) => s + (fl(v / 65536) - o[i] * 65536) ** 2, 0);
    return (far(a) < far(b) ? a : b).map(hi);
  };
  // Runs draw() without turning and mirroring: first with the points mirrored, then with the points as they are.
  const both = (points, draw) => {
    const old = [turned, mirror], p = points.map(xf);
    turned = false;
    if (mirror) { const q = p.map(reflect); mirror = null; draw(q); }
    draw(p);
    [turned, mirror] = old;
  };

  const stepLine = (a, b, plot) => {
    let [x, y, z] = a;
    const [dx, dy, dz] = [b[0] - x, b[1] - y, b[2] - z], d = Math.max(abs(dx), abs(dy), abs(dz));
    burn(d);
    const [ex, ey, ez] = d ? [div(dx, d), div(dy, d), div(dz, d)] : [0, 0, 0];
    x *= S; y *= S; z *= S;
    let p;
    for (let i = 0; i <= d; i++) { p = [hi(x), hi(y), hi(z)]; plot(p); x += ex; y += ey; z += ez; }
    if (p[0] !== b[0] || p[1] !== b[1] || p[2] !== b[2]) plot(b);
  };
  const disc = (x, y, z, w) => {
    const half = w >> 1;
    if (w < PENS) for (let i = 0; i < w; i++) span(false, lo[w][i] + x, hiEdge[w][i] + x, y + i - half, z, z);
    else for (let i = 0, rr = (w + 2 >> 1) ** 2; i <= w; i++) { const s = Math.sqrt(rr - (i - half) ** 2); span(false, tr(-s + x), tr(s + x), y + i - half, z, z); }
  };
  // Half a disc, the round end of a thick line. 0 = upper, 1 = lower, 2 = left, 3 = right half.
  const cap = ([x, y, z], w, n) => {
    const half = w >> 1, down = n > 1, [c, d] = down ? [y, x] : [x, y], rr = (w + 2 >> 1) ** 2;
    const from = n & 1 ? half + 1 : 0, to = n & 1 ? (w < PENS ? w : w + 1) : half;
    for (let i = from; i < to; i++) {
      const s = w < PENS ? 0 : Math.sqrt(rr - (i - half) ** 2);
      span(down, w < PENS ? lo[w][i] + c : tr(-s + c), w < PENS ? hiEdge[w][i] + c : tr(s + c), d + i - half, z, z);
    }
  };
  const fatLine = (a, b, w) => {
    if (w <= 0) return;
    const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ax = abs(dx), ay = abs(dy), d = Math.max(ax, ay, abs(dz));
    burn(d);
    if (!d) return disc(...a, w);
    let [x, y, z] = a.map(v => v * S);
    const e = [div(dx, d), div(dy, d), div(dz, d)], flat = ax >= ay;
    const len = w > 1 ? tr(w * Math.sqrt(ax * ax + ay * ay) / (flat ? ax : ay)) : 0, up = len >> 1, below = len - 1 >> 1, back = (flat ? dx : dy) < 0;
    if (w > 1) cap(a, w, (flat ? 2 : 0) + (back ? 1 : 0));
    let p;
    for (let i = 0; i <= d; i++) {
      p = [hi(x), hi(y), hi(z)];
      if (w === 1) put(...p);
      else if (flat) span(true, p[1] - up, p[1] + below, p[0], p[2], p[2]);
      else span(false, p[0] - up, p[0] + below, p[1], p[2], p[2]);
      x += e[0]; y += e[1]; z += e[2];
    }
    if (w > 1) cap(p, w, (flat ? 2 : 0) + (back ? 0 : 1));
  };
  const thinLine = ([x1, y1], [x2, y2]) => { // cut to the window first, as TempleOS does: that moves the pixels a little
    const R = W - 1, B = H - 1, where = (x, y) => (y > B ? 8 : y < 0 ? 4 : 0) | (x > R ? 2 : x < 0 ? 1 : 0);
    for (let a = where(x1, y1), b = where(x2, y2); a | b;) {
      if (a & b) return;
      const c = a || b, x = c & 8 ? x1 + tr((x2 - x1) * (B - y1) / (y2 - y1)) : c & 4 ? x1 + tr((x2 - x1) * -y1 / (y2 - y1)) : c & 2 ? R : 0;
      const y = c & 8 ? B : c & 4 ? 0 : y1 + tr((y2 - y1) * ((c & 2 ? R : 0) - x1) / (x2 - x1));
      if (c === a) { x1 = x; y1 = y; a = where(x, y); } else { x2 = x; y2 = y; b = where(x, y); }
    }
    stepLine([x1, y1, 0], [x2, y2, 0], p => put(...p));
  };
  const line = (a, b) => both([a, b], ([a, b]) => thick < 2 && !db ? thinLine(a, b) : fatLine(a, b, thick));
  const dot = p => both([p], ([[x, y, z]]) => {
    const w = thick >> 1;
    burn(25);
    if (w <= 0) put(x, y, z);
    else if (thick < PENS) { burn(pen[thick].length); for (const [u, v] of pen[thick]) put(x - w + u, y - w + v, z); }
    else disc(x, y, z, thick);
  });
  const arrow = (a, b) => both([a, b], ([a, b]) => {
    stepLine(a, b, dot);
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.sqrt(dx * dx + dy * dy);
    if (!len) return;
    const d = STEEP * thick / len;
    stepLine([cut(dy, d, b[0] - dx * d + .5), cut(-dx, d, b[1] - dy * d + .5), b[2]], b, dot);
    stepLine([cut(-dy, d, b[0] - dx * d + .5), cut(dx, d, b[1] - dy * d + .5), b[2]], b, dot);
  });

  // One triangle, row by row or column by column, whichever way it is longer (GrFillTri0).
  const tri = (p1, p2, p4) => {
    const down = abs(p1[1] - p2[1]) + abs(p1[1] - p4[1]) > abs(p1[0] - p2[0]) + abs(p1[0] - p4[0]), A = down ? 1 : 0, B = down ? 0 : 1;
    if (p4[A] < p2[A]) [p4, p2] = [p2, p4];
    if (p2[A] < p1[A]) [p2, p1] = [p1, p2];
    if (p4[B] < p2[B]) [p4, p2] = [p2, p4];
    const max = (down ? W : H) - 1; // TempleOS never fills the last line
    let a1, a2, b, z1, z2, da1, dz1, da2, dz2;
    const start = p => { a1 = a2 = p[A] * S; b = p[B]; z1 = z2 = p[2] * S; };
    const skip = i => { a1 += da1 * i; a2 += da2 * i; z1 += dz1 * i; z2 += dz2 * i; };
    const row = step => { span(down, hi(a1), hi(a2), b, hi(z1), hi(z2)); b += step; skip(1); };
    const edge2 = (p, q, d) => { da2 = d ? div(p[A] - q[A], d) : 0; dz2 = d ? div(p[2] - q[2], d) : 0; };
    const edge1 = (p, q, d) => { da1 = div(p[A] - q[A], d); dz1 = div(p[2] - q[2], d); };
    let d2 = p4[B] - p1[B], d1, i;
    if (d2 < 0) {
      edge1(p1, p2, p2[B] - p1[B]); edge2(p1, p4, d2); start(p1);
      if (b + d2 < 0) { i = -(b + d2); if (i > -d2) return; d2 += i; }
      if (b >= max) { i = Math.min(b - max + 1, -d2); d2 += i; b -= i; skip(i); }
      while (d2++) row(-1);
      if ((d2 = p2[B] - p4[B])) {
        edge2(p4, p2, d2);
        if (b + d2 < 0) { i = -(b + d2); if (i > -d2) return; d2 += i; }
        if (b >= max) { i = b - max + 1; if (i > -d2) return; d2 += i; b -= i; skip(i); }
      }
      while (d2++ <= 0) row(-1);
    } else if ((d2 = p2[B] - p1[B]) > 0) {
      edge1(p4, p1, p4[B] - p1[B]); edge2(p2, p1, d2); start(p1);
      if (b + d2 >= max) { i = b + d2 - max + 1; if (i > d2) return; d2 -= i; }
      if (b < 0) { i = Math.min(-b, d2); d2 -= i; b += i; skip(i); }
      while (d2--) row(1);
      if ((d2 = p4[B] - p2[B])) {
        edge2(p4, p2, d2);
        if (b + d2 >= max) { i = b + d2 - max + 1; if (i > d2) return; d2 -= i; }
        if (b < 0) { i = -b; if (i > d2) return; d2 -= i; b += i; skip(i); }
      }
      while (d2-- >= 0) row(1);
    } else {
      if ((d1 = p2[B] - p1[B])) {
        edge1(p2, p1, d1); edge2(p2, p4, p2[B] - p4[B]); start(p2);
        if (b < 0) { i = Math.min(-b, -d1); d1 += i; b += i; skip(i); }
        while (d1++ <= 0 && b < max) row(1);
      }
      if ((d1 = p4[B] - p1[B])) {
        edge1(p1, p4, d1); edge2(p2, p4, p4[B] - p2[B]); start(p4);
        if (b - d1 < 0) { i = -(b - d1); if (i > d1) return; d1 -= i; }
        if (b >= max) { i = b - max + 1; if (i > d1) return; d1 -= i; b -= i; skip(i); }
        while (d1-- >= 0) row(-1);
      }
    }
  };
  const rect = (x, y, z, w, h) => both([[x, y, z], [x + w, y, z], [x + w, y + h, z], [x, y + h, z]], p => { tri(p[0], p[1], p[2]); tri(p[0], p[2], p[3]); });
  const M = 2 ** 24;
  const circle = (c, rad) => {
    if (rad <= 0) return;
    const co = tr(M * Math.cos(1 / rad)), s = tr(M * Math.sin(1 / rad)), len = Math.ceil(2 * Math.PI * rad);
    burn(len);
    for (let i = 0, x = rad * 256, y = 0; i <= len; i++) {
      dot([c[0] + fl(x / 256), c[1] + fl(y / 256), c[2]]);
      [x, y] = [fl((co * x + s * y) / M), fl((co * y - s * x) / M)];
    }
  };
  const ellipse = (c, rx, ry, angle, sides) => { // with a number of sides it is a polygon
    if (rx <= 0 || ry <= 0 || sides <= 0) return;
    const long = Math.max(rx, ry), t = sides ? 2 * Math.PI / sides : 1 / long, co = tr(M * Math.cos(t)), s = tr(M * Math.sin(t));
    const c2 = tr(M * Math.cos(angle)), s2 = tr(M * Math.sin(angle)), len = sides ?? Math.ceil(2 * Math.PI * long);
    let x = rx * 256, y = 0, last;
    const point = () => { const v = tr(y * ry / rx); return [c[0] + fl(fl((c2 * x + s2 * v) / M) / 256), c[1] + fl(fl((c2 * v - s2 * x) / M) / 256), c[2]]; };
    burn(len);
    for (let i = 0; i <= len; i++) {
      const p = point();
      if (sides) { if (last) stepLine(last, p, dot); } else if (!last || p[0] !== last[0] || p[1] !== last[1]) dot(p);
      last = p;
      [x, y] = [fl((co * x + s * y) / M), fl((co * y - s * x) / M)];
    }
  };
  const ellipse3 = (c, rx, ry, angle, sides) => {
    if (!turned) return ellipse(c, rx, ry, angle, sides);
    const o = xf([0, 0, 0]), co = Math.cos(angle), s = Math.sin(angle), p = xf(c);
    const [ax, ay] = xf([tr(rx * 65536 * co), tr(rx * 65536 * s), 0]), [bx, by] = xf([tr(-ry * 65536 * s), tr(ry * 65536 * co), 0]);
    const a1 = Math.atan2(ay - o[1], ax - o[0]), a2 = Math.atan2(by - o[1], bx - o[0]);
    turned = false;
    ellipse(p, tr(Math.hypot(ax - o[0], ay - o[1]) / 65536), tr(Math.hypot(bx - o[0], by - o[1]) * abs(Math.sin(a2 - a1)) / 65536), -a1, sides);
    turned = true;
  };

  const dist = (a, b) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
  const mid = (a, b) => a.map((v, i) => tr((v + b[i]) / 2));
  const bezier = (c, first) => { // Terry's own formula, not quite Bézier's
    const n = c.length - 1;
    let s = .5 / c.reduce((d, p, i) => d + dist(p, c[(i + 1) % c.length]), 0), last = c[0];
    if (first) dot(last);
    for (let t = 0; t <= 1; t += s) {
      burn(25);
      const u = 1 - t, k = n === 2 ? [t * u, t * t] : [t * u * u, t * t * u, t * t * t];
      const p = last.map((_, i) => tr(k.reduce((v, w, j) => v + (c[j + 1][i] - c[0][i]) * w, c[0][i])));
      if (p.some((v, i) => v !== last[i])) { s *= .9; dot(p); last = p; } else s *= 1.1;
    }
    if (c[n].some((v, i) => v !== last[i])) dot(c[n]);
  };
  const spline = (p, order, closed) => {
    if (p.length < 3) return;
    const c = [p[0]], ring = closed ? [...p, p[0]] : p;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      if (order === 2) c.push(mid(a, b), b);
      else c.push(a.map((v, k) => tr((b[k] - v) / 3 + v)), a.map((v, k) => tr(2 * (b[k] - v) / 3 + v)), b);
    }
    for (let i = order; i < c.length - 1; i += order) c[i] = mid(c[i - 1], c[i + 1]);
    if (closed) c[0] = c[c.length - 1] = mid(c[1], c[c.length - 2]);
    for (let i = 0; i < c.length - 1; i += order) bezier(c.slice(i, i + order + 1), !i);
  };

  // ponytail: looks at colors only, not at the depth buffer. A fill inside a 3D model ignores what is in front of it
  const flood = ([x, y], upTo) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const old = fb[y * W + x], fits = upTo ? c => c !== c0 : c => c === old;
    if (upTo ? old === c0 : old === c0 && (mode !== 1 || c0 === c1)) return;
    const seen = new Uint8Array(W * H), todo = [y * W + x];
    seen[y * W + x] = 1;
    while (todo.length) {
      const i = todo.pop(), px = i % W, py = (i - px) / W;
      fb[i] = !upTo && mode === 1 && (px ^ py) & 1 ? c1 : c0;
      mark(px, py);
      for (const [j, ok] of [[i - 1, px > 0], [i + 1, px < W - 1], [i - W, py > 0], [i + W, py < H - 1]])
        if (ok && !seen[j] && fits(fb[j])) { seen[j] = 1; todo.push(j); }
    }
  };
  const image = (x, y, z, w, h, px) => {
    const wide = w + 7 & ~7, old = [c0, mode];
    mode = 0;
    if (!turned && !mirror && !db) {
      for (let v = Math.max(0, -y); v < h && y + v < H; v++) for (let u = Math.max(0, -x); u < w && x + u < W; u++) if ((c0 = px[v * wide + u]) !== 255) put(x + u, y + v, z);
    } else both([[x, y, z], [x + w, y, z], [x, y + h, z]], ([p, q, s]) => {
      const e1 = q.map((v, i) => v - p[i]), e2 = s.map((v, i) => v - p[i]);
      let d1 = Math.max(...e1.map(abs)), d2 = Math.max(...e2.map(abs));
      if (d1 !== w || d2 !== h) { d1 *= 2; d2 *= 2; }
      if (!d1 || !d2) return;
      burn(d1 * d2);
      const s1 = e1.map(v => div(v, d1)), s2 = e2.map(v => div(v, d2)), du = div(w, d1), dv = div(h, d2), a = p.map(v => v * S);
      let lx, ly;
      for (let j = 0, u = 0; j <= d1; j++, u += du) {
        const c = a.slice();
        for (let i = 0, v = 0; i <= d2; i++, v += dv) {
          const X = hi(c[0]), Y = hi(c[1]), U = hi(u), V = hi(v);
          if ((X !== lx || Y !== ly) && U < w && V < h && (c0 = px[V * wide + U]) !== 255) put(X, Y, hi(c[2]));
          lx = X; ly = Y;
          for (let k = 0; k < 3; k++) c[k] += s2[k];
        }
        for (let k = 0; k < 3; k++) a[k] += s1[k];
      }
    });
    [c0, mode] = old;
  };
  const glyph = (x, y, ch, color) => {
    for (let v = 0; v < 8; v++) for (let u = 0, bits = font[ch * 8 + v]; bits; u++, bits >>= 1)
      if (bits & 1 && x + u >= 0 && x + u < W && y + v >= 0 && y + v < H) { fb[(y + v) * W + x + u] = color; mark(x + u, y + v); }
  };
  const text = ([x, y], s) => {
    const x0 = x;
    for (let i = 0, sx = 0, sy = 0; i < s.length; i++) {
      const c = s[i];
      if (c === 10) { x = x0; y += 8; }
      else if (c === 9) x = x0 + Math.ceil((x - x0 + 8) / 64) * 64;
      else if (c === 36 && s[i + 1] === 83 && (s[i + 2] === 88 || s[i + 2] === 89) && s[i + 3] === 44) { // $SX,n$ and $SY,n$ shift what comes after them
        const minus = s[i + 4] === 45 ? 1 : 0, n = (s[i + 4 + minus] - 48) * (minus ? -1 : 1);
        if (s[i + 2] === 88) sx = n; else sy = n;
        i += 5 + minus;
      } else { glyph(x + sx, y + sy, c, c0); x += 8; }
    }
  };
  const thin4 = p => { const old = db; db = null; for (let i = 0; i < 4; i++) thinLine(p[i], p[(i + 1) % 4]); db = old; };
  const textBox = ([x, y], s) => {
    let w = 0, wide = 0, h = 8;
    for (const c of s) if (c === 9) w = Math.ceil((w + 8) / 64) * 64; else if (c === 10) { wide = Math.max(wide, w); w = 0; h += 8; } else w += 8;
    const [l, t, r, b] = [x - 2, y - 2, x + Math.max(wide, w) + 2, y + h + 2];
    text([x, y], s);
    const old = db; db = null;
    thinLine([l, t], [r, t]); thinLine([l, b], [r, b]); thinLine([l, t], [l, b]); thinLine([r, t], [r, b]);
    db = old;
  };
  const textDiamond = ([x, y0], s) => {
    const rows = [[]];
    for (const c of s) c === 10 ? rows.push([]) : rows.at(-1).push(c === 13 || c === 9 ? 32 : c);
    const h = 8 * rows.length;
    let y = y0 - (h >> 1), dx = 10, dy = 10 + (h >> 1);
    for (let row of rows) {
      const from = row.findIndex(c => c > 32);
      row = from < 0 ? [] : row.slice(from, row.findLastIndex(c => c > 32) + 1);
      let w = row.length * 8 >> 1;
      text([x - w, y], row);
      if (w) {
        w += 2;
        for (let ox, oy; ox !== dx || oy !== dy;) {
          burn(1);
          ox = dx; oy = dy;
          let m = dx / dy;
          if (m < 1 / STEEP) { dy = Math.max(dy, Math.ceil(STEEP * dx)); m = 1 / STEEP; } else if (m > STEEP) { dy = Math.max(dy, Math.ceil(dx / STEEP)); m = STEEP; }
          dx = Math.max(dx, w + Math.ceil(m * abs(y - y0)), w + Math.ceil(m * abs(y + 8 - y0)));
        }
      }
      y += 8;
    }
    thin4([[x, y0 - dy], [x + dx, y0], [x, y0 + dy], [x - dx, y0]]);
  };

  const light = (p1, p2, p3, color) => { // sets the colors for one triangle, by the way it faces
    const [a, b, c] = p1.map((v, i) => v - p2[i]), [d, e, f] = p3.map((v, i) => v - p2[i]), v = [b * f - c * e, c * d - a * f, a * e - b * d];
    const len = Math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2), n = len ? v.map(q => cut(q, 65536 / len)) : v;
    let i = fl((n[0] * 37837 + n[1] * 37837 + n[2] * 37837) / 65536);
    color &= 0xffff;
    if (color & 0x2000) { color &= ~0x2000; i = abs(i) * 2; } else i += 65536; // lit from both sides
    if (color & 0x1000) { color &= ~0x1000; i = fl(i / 2); if (color >= 8) { color -= 8; i += 65536; } } // half as many shades
    mode = 2;
    if (i < 65536) { c0 = 0; c1 = color & 255; odds = i; } else { c0 = color & 255; c1 = (color ^ 8) & 255; odds = i - 65536; }
  };
  const model = (points, tris) => {
    const old = [c0, c1, mode], draw = (p, flip) => {
      for (const [color, a, b, c] of tris) {
        const q = [p[a], p[flip ? c : b], p[flip ? b : c]];
        if (q.some(v => !v)) continue;
        light(...q, color);
        tri(...q);
      }
    };
    const p = points.map(xf);
    if (mirror) draw(p.map(reflect), true);
    draw(p, false);
    [c0, c1, mode] = old;
  };

  // Draws a sprite (what elements() gave) at x,y in color c.
  function sprite(ops, x, y, c, time, depth) {
    [c0, c1, mode, thick, turned, r, rnorm, ox, oy, oz, mirror, db, fuel] = [c, 0, 0, 1, false, IDENT, S, 0, 0, 0, null, null, 1e7];
    box.splice(0, 4, Infinity, Infinity, -Infinity, -Infinity);
    let z = 0;
    if (ops.some(o => o.t === 24 || o.t === 25)) { // 3D models tumble about their origin
      db = depth;
      r = turn(turn(turn(IDENT, 'z', time * 3.1), 'y', time * 1.9000000000000001), 'x', time);
      turned = true; ox = x; oy = y; x = y = 0;
    }
    const start = turned;
    try {
      for (const {t, b, v} of ops) {
        const i = o => v.getInt32(o, true), at = (o = 1) => [i(o) + x, i(o + 4) + y, z];
        const points = (from, n) => Array.from({length: Math.max(n, 0)}, (_, k) => [i(from + 12 * k) + x, i(from + 12 * k + 4) + y, i(from + 12 * k + 8) + z]);
        switch (t) {
          case 1: c0 = b[1]; mode = 0; break;
          case 2: c0 = b[1]; c1 = b[2]; mode = 1; break;
          case 3: thick = i(1); if (turned && thick) thick = Math.max(hi(thick * rnorm + 0x80000000), 1); break;
          case 4: {
            const p = at(1), q = at(9), d = p.map((v, k) => v - q[k]);
            mirror = null;
            if (!d[0] && !d[1]) break;
            let m = [d[1], -d[0], 0]; // stands on the line and on the screen
            if (turned) m = [0, 4, 8].map(j => m[0] * r[j] + m[1] * r[j + 1] + m[2] * r[j + 2]);
            const len = Math.sqrt(m[0] ** 2 + m[1] ** 2 + m[2] ** 2);
            mirror = {n: m.map(v => cut(v, S / len)), o: xf(p)};
            break;
          }
          case 5: if (!turned) { x -= ox; y -= oy; z -= oz; turned = true; } break;
          case 6: if (turned) { x += ox; y += oy; z += oz; turned = false; } break;
          case 7: x += i(1); y += i(5); break;
          case 8: dot(at()); break;
          case 9: {
            const p = at(5);
            dot(p);
            for (let k = 0; k < i(1); k++) {
              const bit = k * 3, d = (b[13 + (bit >> 3)] | (b[14 + (bit >> 3)] || 0) << 8) >> (bit & 7) & 7;
              p[0] += [-1, 0, 1, -1, 1, -1, 0, 1][d]; p[1] += [-1, -1, -1, 0, 0, 1, 1, 1][d];
              dot(p);
            }
            break;
          }
          case 10: line(at(1), at(9)); break;
          case 11: for (let k = 1; k < i(1); k++) line(at(8 * k - 3), at(8 * k + 5)); break;
          case 12: rect(...at(), i(9) - i(1), i(13) - i(5)); break;
          case 13: {
            const old = [r, turned], m = turn(IDENT, 'z', -v.getFloat64(17, true));
            let p = at();
            turned = true;
            p = xf(p).map((v, k) => v - [ox, oy, oz][k]);
            m[3] = p[0] * S; m[7] = p[1] * S; m[11] = p[2] * S;
            r = mul(r, m);
            rect(0, 0, 0, i(9) - i(1), i(13) - i(5));
            r = old[0]; rnorm = norm(r); turned = start;
            break;
          }
          case 14: turned ? ellipse3(at(), i(9), i(9), 0) : circle(at(), i(9)); break;
          case 15: ellipse3(at(), i(9), i(13), v.getFloat64(17, true)); break;
          case 16: ellipse3(at(), i(9), i(13), v.getFloat64(17, true), i(25)); break;
          case 17: case 18: case 19: case 20: both(points(5, i(1)), p => spline(p, t < 19 ? 2 : 3, t % 2 === 0)); break;
          case 21: case 22: both([at()], ([p]) => flood(p, t === 22)); break;
          case 23: image(...at(), i(9), i(13), b.subarray(17)); break;
          case 24: case 25: {
            const [nv, nt, from] = t === 24 ? [i(1), i(5), 9] : [i(13), i(17), 21], d = t === 24 ? [0, 0, 0] : [i(1), i(5), i(9)];
            if (turned) { ox += d[0]; oy += d[1]; oz += d[2]; }
            model(points(from, nv).map(p => turned ? p : p.map((v, k) => v + d[k])), Array.from({length: nt}, (_, k) => [0, 4, 8, 12].map(o => i(from + 12 * nv + 16 * k + o))));
            if (turned) { ox -= d[0]; oy -= d[1]; oz -= d[2]; }
            break;
          }
          case 26: arrow(at(1), at(9)); break;
          case 27: text(xf(at()), b.subarray(9, -1)); break;
          case 28: textBox(xf(at()), b.subarray(9, -1)); break;
          case 29: textDiamond(xf(at()), b.subarray(9, -1)); break;
        }
      }
    } catch (e) { if (e.message !== 'fuel') throw e; }
    return box.slice();
  }
  return {glyph, sprite, seed: v => { seed = v; }};
}

// How far a sprite goes to the left, up, right and down of its spot, in pixels. Leaves fills out.
function reach(ops) {
  if (!reaches.has(ops)) {
    const w = 1280, h = 2048, shapes = ops.filter(o => o.t !== 21 && o.t !== 22), depth = shapes.some(o => o.t === 24 || o.t === 25) && new Int32Array(w * h).fill(2 ** 30);
    const b = pencil(new Uint8Array(w * h), w, h).sprite(shapes, w / 2, h / 2, 0, 1, depth);
    reaches.set(ops, b[0] > b[2] ? [0, 0, 0, 0] : [b[0] - w / 2, b[1] - h / 2, b[2] + 1 - w / 2, b[3] + 1 - h / 2]);
  }
  return reaches.get(ops);
}

// Paints rows top..top+H/8 of a layout onto fb (L.W*8 x H bytes). cursor = [first, last+1] offset of what the text
// cursor is on, and the cell it is in: TempleOS shows both in opposite colors.
function paint(L, fb, H, {top = 0, time = 0, blink = false, cursor = null} = {}) {
  const {W, cells, from} = L, w = W * 8, rows = Math.ceil(H / 8), p = pencil(fb, w, H);
  p.seed(1);
  for (const {x, y, i, tag, len, attr, at} of L.scrolls) {
    const t = fl(time * 64) % (tag.length * 8), a = attr & 0xffe0ff00 | 7 - (t & 7) << 16;
    if (y >= 0 && y < L.rows) for (let k = 0; k < len; k++) if (x + k >= 0 && x + k < W) {
      const c = tag[((t >> 3) + k) % tag.length];
      cells[y * W + x + k] = (a | (c < 32 || c === 127 ? 46 : c)) >>> 0;
      from[y * W + x + k] = at; L.who[y * W + x + k] = i;
    }
  }
  const look = i => { // color and background of a cell, as they are right now
    let c = cells[i], a = c >>> 8 & 255;
    if (cursor && from[i] >= cursor.a && from[i] < cursor.b) a ^= 255;
    if (cursor && i === cursor.cell) { a ^= 255; c |= BK; }
    if (c & SEL) a ^= 255;
    if (c & IV) a = a >> 4 | a << 4 & 0xf0;
    if (c & BK && blink) a = a >> 4 | a << 4 & 0xf0;
    return a;
  };
  fb.fill(15);
  for (let r = 0; r < rows; r++) for (let x = 0, i = (top + r) * W; x < W; x++, i++) if (i >= 0 && i < cells.length) {
    const bg = look(i) >> 4;
    if (bg !== 15) for (let v = r * 8; v < r * 8 + 8 && v < H; v++) fb.fill(bg, v * w + x * 8, v * w + x * 8 + 8);
  }
  for (let r = 0; r < rows; r++) for (let x = 0, i = (top + r) * W; x < W; x++, i++) if (i >= 0 && i < cells.length) {
    const c = cells[i], ch = c & 255;
    if (!ch && !(c & UL)) continue;
    const X = x * 8 + ((c >> 16 & 31) << 27 >> 27), Y = r * 8 + ((c >> 21 & 31) << 27 >> 27), fg = look(i) & 15;
    p.glyph(X, Y, ch, fg);
    if (c & UL) for (let u = 0; u < 8; u++) if (X + u >= 0 && X + u < w && Y + 7 >= 0 && Y + 7 < H) fb[(Y + 7) * w + X + u] = fg;
  }
  let depth = null;
  for (const s of L.sprites) {
    // ponytail: a sprite that reaches more than 1000 pixels from its spot is cut off when that spot is scrolled away
    if (Math.abs((s.y - top) * 8 - H / 2) > H / 2 + 1000) { s.box = null; continue; }
    const is = (...t) => s.ops.some(o => t.includes(o.t));
    let c = (is(21, 22) ? s.cur >> 4 & 15 : s.attr >>> 12 & 15) ^ 15;
    if (!is(21, 22)) {
      if (s.attr & SEL) c ^= 15;
      if (s.attr & IV) c ^= 15;
      if (blink && (s.attr & BK || cursor && s.e.a >= cursor.a && s.e.a < cursor.b)) c ^= 15;
    }
    if (is(24, 25) && !depth) depth = new Int32Array(w * H).fill(2 ** 30);
    const b = p.sprite(s.ops, s.x * 8, (s.y - top) * 8, c, time, depth);
    s.box = b[0] <= b[2] ? [b[0], b[1] + top * 8, b[2] + 1, b[3] + 1 + top * 8] : null;
  }
}

// A song's notes -> [[Hz (0 = rest), seconds until the next note, seconds it sounds]], as Play() plays them.
function tune(s) {
  const out = [];
  let octave = 4, len = 1;
  for (let i = 0, tie = false; i < s.length; i++) {
    const c = s[i];
    if (c === '(') tie = true;
    else if (c === 'M') { if (/\d/.test(s[i + 1])) i++; if (s[i + 1] === '/') i++; if (/\d/.test(s[i + 1])) i++; } // meter
    else if (c >= '0' && c <= '9') octave = +c;
    else if ('whqes'.includes(c)) len = 4 / 2 ** 'whqes'.indexOf(c);
    else if (c === 't') len = len * 2 / 3;
    else if (c === '.') len *= 1.5;
    else {
      let note = [0, 2, 3, 5, 7, 8, 10]['ABCDEFG'.indexOf(c)], o = octave;
      if (note !== undefined) {
        if (s[i + 1] === 'b') { i++; if (--note === 2) o--; } else if (s[i + 1] === '#') { i++; if (++note === 3) o++; }
        note = 440 / 32 * 2 ** (((note < 3 ? o + 1 : o) * 12 + note) / 12);
      }
      const all = len / 2.5; // 150 beats a minute
      out.push([note || 0, all, tie ? all : all * .9]);
      tie = false;
    }
  }
  return out;
}

return {layout, paint, reach, tune, PALETTE, names, HL_FILES: /\.(HC|HH|IN|PRJ)(\.Z)?$/i};
})();
if (typeof module !== 'undefined') module.exports = Render;
