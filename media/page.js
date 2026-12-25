'use strict';
// The page: draws what the extension sends, and tells it what gets clicked.
(() => {
const vscode = acquireVsCodeApi(), $ = id => document.getElementById(id);
const canvas = $('canvas'), small = document.createElement('canvas'), layer = $('text'), page = $('page'), ctx = canvas.getContext('2d'), W = 78;
const RGB = Uint32Array.from(Render.PALETTE, c => (0xff000000 | (c & 255) << 16 | c & 0xff00 | c >> 16) >>> 0);
const BOX = ' ·──││┌╔┐╗└╚┘╝'; // TempleOS's characters 2-13
const saved = vscode.getState() || {}, folds = new Map(saved.folds); // tree -> closed, where it is not as the document says
let zoom = saved.zoom || 0;                      // CSS pixels per TempleOS pixel, 0 = what fits
let doc, L, hl = false, cursor = null;
let rows = [], signs = [], height = 0, drawn = null, fb, img;

const px = () => { // CSS pixels per TempleOS pixel, rounded so that a whole number of screen pixels is used if one is near
  const fit = Math.min((document.documentElement.clientWidth - 12) / (W * 8), 2), s = zoom ? zoom * devicePixelRatio : Math.max(fit * devicePixelRatio, 1), n = Math.floor(s * 1.02);
  return (n && s < n * 1.12 ? n : s) / devicePixelRatio;
};
const closed = e => folds.get(e.id) ?? !!e.f.C;
const down = () => scrollY - page.offsetTop;     // how far the page is scrolled, in CSS pixels
const top = () => Math.max(Math.floor(down() / px() / 8), 0);
const save = () => vscode.setState({folds: [...folds], zoom, top: top()});
const still = () => document.body.classList.contains('vscode-reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const entryAt = at => { let lo = 0, hi = doc.es.length; while (lo < hi) { const m = lo + hi >> 1; if (doc.es[m].a <= at) lo = m + 1; else hi = m; } return lo - 1; };
const target = e => e.A ?? e.raw ?? '';
const acts = e => e.f.TR || e.t === 'LK' || e.f.L || e.HTML;

const arrange = () => { const y0 = L?.sticks ? top() : 0; L = Render.layout(doc, {W, hl, closed, y0}); L.y0 = y0; };

// Opens the trees that entry k is in. True if there was one to open.
function unfold(k) {
  let did = false;
  for (let i; (i = doc.es.findIndex((e, i) => i < k && e.end > k && e.f.TR && !L.hidden[i] && closed(e))) >= 0; did = true) { folds.set(doc.es[i].id, false); arrange(); }
  return did;
}

// To be called when L has changed.
function relaid() {
  let bottom = L.rows * 8;
  for (const s of L.sprites) bottom = Math.max(bottom, s.y * 8 + Math.min(Render.reach(s.ops)[3], 1000));
  height = Math.ceil(bottom / 8) + 1;
  words();
  $('pictures').replaceChildren(...L.sprites.map((s, i) => { // for screen readers
    const box = document.createElement('span');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', s.e.raw || `Picture ${i + 1}`);
    return box;
  }));
  place();
}

// The invisible words. Only rows that changed are built again.
function words() {
  const n = L.rows;
  while (rows.length > n) rows.pop().remove(), signs.pop();
  for (let y = 0; y < n; y++) {
    if (!rows[y]) layer.append(rows[y] = document.createElement('div'));
    let sign = '', last = -1, parts = [];
    for (let i = y * W, end = i + W; i < end; i++) {
      const c = L.cells[i] & 255, e = L.es[L.who[i]], k = e && (acts(e) || e.LM || e.t === 'BT') ? L.who[i] : -1;
      if (k !== last || !parts.length) { parts.push([k, '']); sign += `\n${k}${k < 0 ? '' : closed(e) + target(e)}\n`; last = k; }
      const ch = c === 0 || c === 31 ? ' ' : c < 32 ? BOX[c] || ' ' : c === 127 ? '█' : c < 128 ? String.fromCharCode(c) : DolDoc.HI[c - 128];
      parts.at(-1)[1] += ch;
      sign += ch;
    }
    if (sign === signs[y]) continue;
    signs[y] = sign;
    if (parts.at(-1)[0] < 0) parts.at(-1)[1] = parts.at(-1)[1].trimEnd();
    rows[y].replaceChildren(...parts.map(([k, text]) => {
      const e = L.es[k], box = document.createElement('span');
      for (const bit of text.match(/[\x20-\x7e]+|[^\x20-\x7e]/g) || []) {
        if (bit < '\x7f') box.append(bit); else box.append(Object.assign(document.createElement('span'), {className: 'w', textContent: bit}));
      }
      if (!e) return box;
      if (acts(e)) {
        box.className = 'a';
        box.tabIndex = 0;
        box.dataset.entry = k;
        box.setAttribute('role', e.f.TR ? 'button' : 'link');
        if (e.f.TR) box.setAttribute('aria-expanded', String(!closed(e))); else box.title = e.HTML ?? target(e);
      } else box.title = e.LM ? `Runs in TempleOS: ${e.LM.trim()}` : 'A button for a HolyC program. It does nothing here.';
      return box;
    }));
    if (!parts.some(p => p[1])) rows[y].textContent = ' ';
  }
}

// Sizes everything for the current zoom.
function place() {
  const p = px(), was = page.style.width;
  page.style.width = `${W * 8 * p}px`;
  page.style.height = `${Math.max(height * 8 * p, innerHeight - 12)}px`;
  layer.style.setProperty('--row', `${8 * p}px`);
  layer.style.setProperty('--col', `${8 * p}px`);
  if (was !== page.style.width || !layer.style.fontSize) {
    ctx.font = '100px Consolas, "DejaVu Sans Mono", Menlo, monospace';
    const wide = ctx.measureText('M').width / 100, size = Math.min(8 * p / wide, 8 * p);
    layer.style.fontSize = `${size}px`;
    layer.style.letterSpacing = `${8 * p - size * wide}px`;
  }
  $('size').textContent = `${Math.round(p * 100)}%`;
  drawn = null;
  paint();
}

function paint() {
  if (!L) return;
  const p = px(), seen = Math.ceil(innerHeight / p / 8) + 1, first = top();
  if (L.sticks && L.y0 !== first) arrange();
  // More than what is on the screen, so that scrolling has something to show and fills don't end at the edge.
  const from = drawn && drawn.first <= first && first + seen <= drawn.first + drawn.rows ? drawn.first : Math.max(first - (seen >> 1), 0);
  const w = W * 8, h = seen * 16, k = Math.ceil(p * devicePixelRatio - .01); // enlarged k times, then the browser makes it fit
  if (img?.width !== w || img.height !== h || canvas.width !== w * k) {
    img = new ImageData(w, h); fb = new Uint8Array(w * h);
    small.width = w; small.height = h; canvas.width = w * k; canvas.height = h * k;
    ctx.imageSmoothingEnabled = false;
  }
  const now = performance.now(), quiet = still(), out = new Uint32Array(img.data.buffer);
  Render.paint(L, fb, h, {top: from, time: quiet ? 1 : now / 1000, blink: !quiet && Math.floor(now / 200) % 2 === 1, cursor: cursor && spot()});
  for (let i = 0; i < out.length; i++) out[i] = RGB[fb[i] & 15];
  small.getContext('2d').putImageData(img, 0, 0);
  ctx.drawImage(small, 0, 0, w * k, h * k);
  Object.assign(canvas.style, {width: `${w * p}px`, height: `${h * p}px`, top: `${from * 8 * p}px`, imageRendering: Math.abs(p * devicePixelRatio - k) < .01 ? 'pixelated' : 'auto'});
  drawn = {first: from, rows: h / 8, at: now};
}

// Which cell the text cursor is in, and which command it is on.
function spot() {
  if (cursor.L === L) return cursor.spot;
  const {at} = cursor, k = entryAt(at), e = doc.es[k], on = e && !['TX', 'CR', 'TB'].includes(e.t) && at < e.b;
  let cell = -1, near = -1;
  for (let i = 0; i < L.from.length && cell < 0; i++) {
    const f = L.from[i];
    if (f === at) cell = i; else if (f >= 0 && f < at && (near < 0 || f >= L.from[near])) near = i;
  }
  if (cell < 0 && on && L.at[k]) cell = Math.max(L.at[k][1], 0) * W + Math.min(L.at[k][0], W - 1); // a command that shows nothing
  if (cell < 0) cell = near < 0 ? 0 : L.from[near] === at - 1 && (near + 1) % W ? near + 1 : near;
  if (at >= (doc.es.at(-1)?.b ?? 0)) cell = Math.max(L.end[1], 0) * W + Math.min(L.end[0], W - 1);
  cursor.L = L;
  return cursor.spot = {cell, a: on ? e.a : 0, b: on ? e.b : 0};
}

const show = (row, middle) => { // scrolls if that row is not on the screen
  const p = px() * 8, y = row * p;
  if (y < down() || y + p > down() + innerHeight) scrollTo(0, Math.max(y - (middle ? innerHeight / 2 : p), 0));
};

function tick() {
  requestAnimationFrame(tick);
  if (!L || !drawn || document.hidden || still()) return;
  const now = performance.now(), blink = Math.floor(now / 200) !== Math.floor(drawn.at / 200);
  if (now - drawn.at > 32 && (L.spins || L.scrolls.length) || blink && (L.blinks || cursor)) paint();
}

// What is at that place of the window: an entry, and the offset in the text.
function hit(ev) {
  const r = page.getBoundingClientRect(), x = (ev.clientX - r.left) / px(), y = (ev.clientY - r.top) / px();
  const i = Math.floor(y / 8) * W + Math.min(Math.max(Math.floor(x / 8), 0), W - 1);
  const e = L.es[L.who[i]];
  if (e && (acts(e) || L.cells[i] & 255)) return {e, at: L.from[i] < 0 ? e.a : L.from[i]};
  const s = L.sprites.findLast(s => s.box && x >= s.box[0] && x < s.box[2] && y >= s.box[1] && y < s.box[3]);
  if (s) return {e: s.e, at: s.e.a};
  for (let j = i; j >= 0; j--) if (L.from[j] >= 0) return {e: L.es[L.who[j]], at: Math.min(L.from[j] + (j < i && L.es[L.who[j]].t !== 'CR' ? 1 : 0), doc.end)};
  return {at: 0};
}

function go({e, at}) {
  if (e?.f.TR) { folds.set(e.id, !closed(e)); arrange(); relaid(); save(); layer.querySelector(`[data-entry="${doc.es.indexOf(e)}"]`)?.focus({preventScroll: true}); }
  else if (e?.HTML) vscode.postMessage({type: 'web', to: e.HTML});
  else if (e && acts(e)) vscode.postMessage({type: 'link', to: target(e)});
  else vscode.postMessage({type: 'click', at});
}
page.addEventListener('click', ev => { if (L && !String(getSelection())) go(hit(ev)); }); // with a selection it was selecting, not clicking
page.addEventListener('keydown', ev => {
  const k = ev.target.dataset?.entry;
  if (k && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); go({e: doc.es[k]}); }
});
page.addEventListener('dblclick', ev => { if (L) { const h = hit(ev); if (!h.e || !acts(h.e)) vscode.postMessage({type: 'edit', at: h.at}); } });

const zoomTo = z => {
  const row = scrollY / px();
  zoom = z && Math.min(Math.max(z, .5), 6);
  place();
  scrollTo(scrollX, row * px());
  save();
};
$('out').onclick = () => zoomTo(px() / 1.25);
$('in').onclick = () => zoomTo(px() * 1.25);
$('size').onclick = () => zoomTo(0);
addEventListener('wheel', ev => { if (ev.ctrlKey) { ev.preventDefault(); zoomTo(px() * (ev.deltaY < 0 ? 1.1 : 1 / 1.1)); } }, {passive: false});
let saving;
addEventListener('scroll', () => {
  if (L && drawn && (L.sticks || top() < drawn.first || top() + innerHeight / px() / 8 > drawn.first + drawn.rows)) paint();
  clearTimeout(saving);
  saving = setTimeout(() => { save(); if (L) vscode.postMessage({type: 'at', at: L.from.find((f, i) => f >= 0 && i >= top() * W) ?? 0}); }, 200);
});
addEventListener('resize', () => { if (L) place(); });

// Songs: a square wave like the PC speaker's. TempleOS starts them by itself, a browser wants a click first.
let sound = null;
const song = $('song');
function silence() { clearTimeout(sound?.timer); sound?.audio.close(); sound = null; song.textContent = '▶ Song'; $('bar').classList.remove('on'); }
song.onclick = () => {
  if (sound) return silence();
  const notes = Render.tune(doc.es.filter(e => e.t === 'SO' && e.A).at(-1)?.A ?? '');
  if (!notes.length) return;
  const audio = new AudioContext(), osc = audio.createOscillator(), gain = audio.createGain();
  osc.type = 'square';
  gain.gain.value = 0;
  osc.connect(gain).connect(audio.destination);
  osc.start();
  sound = {audio};
  let at = audio.currentTime + .05, i = 0;
  const ahead = () => { // plays round and round, a second in advance
    for (; at < audio.currentTime + 1; i = (i + 1) % notes.length) {
      const [hz, all, on] = notes[i];
      if (hz) { osc.frequency.setValueAtTime(hz, at); gain.gain.setValueAtTime(.05, at); if (on < all) gain.gain.setValueAtTime(0, at + on); } else gain.gain.setValueAtTime(0, at);
      at += all;
    }
    sound.timer = setTimeout(ahead, 300);
  };
  ahead();
  song.textContent = '■ Song';
  $('bar').classList.add('on');
};

// A picture -> TempleOS's 16 colors, with Floyd-Steinberg dithering. 255 is transparent.
async function convert({id, data, mime, maxW, maxH}) {
  try {
    const bmp = await createImageBitmap(new Blob([DolDoc.ofB64(data)], {type: mime})), k = Math.min(1, maxW / bmp.width, maxH / bmp.height);
    const w = Math.max(Math.round(bmp.width * k), 1), h = Math.max(Math.round(bmp.height * k), 1), c = new OffscreenCanvas(w, h).getContext('2d');
    c.imageSmoothingQuality = 'high';
    c.drawImage(bmp, 0, 0, w, h);
    const rgba = c.getImageData(0, 0, w, h).data, v = Float32Array.from(rgba), out = new Uint8Array(w * h), wide = w * 4;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      const p = i * 4;
      if (rgba[p + 3] < 128) { out[i] = 255; continue; }
      let best = 0, least = Infinity;
      Render.PALETTE.forEach((q, n) => { const d = (v[p] - (q >> 16)) ** 2 + (v[p + 1] - (q >> 8 & 255)) ** 2 + (v[p + 2] - (q & 255)) ** 2; if (d < least) { least = d; best = n; } });
      out[i] = best;
      for (let j = 0; j < 3; j++) {
        const e = (v[p + j] - (Render.PALETTE[best] >> 16 - 8 * j & 255)) / 16;
        if (x + 1 < w) v[p + 4 + j] += e * 7;
        if (y + 1 < h) { if (x) v[p + wide - 4 + j] += e * 3; v[p + wide + j] += e * 5; if (x + 1 < w) v[p + wide + 4 + j] += e; }
      }
    }
    vscode.postMessage({type: 'picture', id, w, h, pixels: DolDoc.toB64(out)});
  } catch (e) { vscode.postMessage({type: 'picture', id, error: String(e.message || e)}); }
}

// Goes to a row, an anchor, or the n-th place a text is found.
function goTo({row, anchor, find, n = 1}) {
  if (anchor !== undefined) {
    const k = doc.es.findIndex(e => e.t === 'AN' && e.A === anchor);
    if (k < 0) return;
    if (unfold(k)) relaid();
    row = L.at[k]?.[1] ?? 0;
  } else if (find !== undefined) row = Math.max(rows.findIndex(r => r.textContent.includes(find) && !--n), 0);
  scrollTo(0, Math.max(row * 8 * px(), 0));
  paint();
}

function setText(m) {
  $('note').hidden = !m.error;
  page.hidden = !!m.error;
  if (m.error) { $('note').textContent = m.error; L = null; return; }
  const first = !doc;
  hl = m.hl;
  doc = DolDoc.parse(m.text, new Map(m.other.map(([k, v]) => [k, v && DolDoc.ofB64(v)])));
  doc.end = m.text.length;
  arrange();
  relaid();
  const songs = doc.es.some(e => e.t === 'SO' && e.A);
  song.hidden = !songs;
  if (!songs && sound) silence();
  if (first && saved.top) scrollTo(0, saved.top * 8 * px());
}

function setCursor(at) {
  cursor = at === null ? null : {at};
  if (!L) return;
  if (cursor && unfold(entryAt(at))) relaid();
  if (cursor) show(Math.floor(spot().cell / W), true);
  paint();
}

// Fast typing on a long document sends more than can be drawn: only the newest text and cursor count.
const news = {};
addEventListener('message', ({data: m}) => {
  if (m.type === 'convert') return convert(m);
  if (m.type === 'probe') return setTimeout(() => vscode.postMessage({type: 'probe', rows: rows.map(r => r.textContent), cursor: cursor && L && spot(), top: L && top(), pct: $('size').textContent, song: !song.hidden}), 50); // test/vscode.js asks
  if (!news.timer) news.timer = setTimeout(() => {
    const {text, scroll, cursor, goto} = news;
    for (const k in news) delete news[k];
    if (text) setText(text);
    if (scroll && L) scrollTo(0, scroll.at && Math.floor(Math.max(L.from.findIndex(f => f >= scroll.at), 0) / W) * 8 * px());
    if (cursor) setCursor(cursor.at);
    if (goto && L) goTo(goto);
  });
  news[m.type] = m;
});
tick();
vscode.postMessage({type: 'ready'});
})();
