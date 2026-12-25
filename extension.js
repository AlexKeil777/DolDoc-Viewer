'use strict';
// The VS Code side. The text of a document is opened as doldoc:/its/path, a file system that turns the real file
// into text and back (doldoc.js). The page is a custom editor of the real file: a web view that runs doldoc.js and
// render.js itself and gets the text again on every key press.
const vscode = require('vscode'), path = require('path'), os = require('os');
const D = require('./doldoc.js'), R = require('./render.js'), usb = require('./usb.js'), TOS = require('./data/templeos.js'), HELP = require('./data/help.js');
const {Uri, Range, Selection, workspace, window, commands, languages} = vscode;

const PAGE = 'doldoc.page', CODE = 'doldoc.code', TEXT = {scheme: 'doldoc'}, MAX = 16 << 20, CLIP = 'application/x-doldoc';
const BOM = Buffer.from('\ufeff'); // tells VS Code that it is UTF-8, whatever the files.encoding setting says
let here;                          // the extension's folder

// The two names of a file. A file system other than file: is remembered in the query.
const asText = u => u.scheme === 'doldoc' ? u : u.with({scheme: 'doldoc', query: u.scheme === 'file' ? '' : u.scheme});
const asFile = u => u.scheme === 'doldoc' ? u.with({scheme: u.query || 'file', query: ''}) : u;
const same = (a, b) => String(a) === String(b);
const base = u => path.posix.basename(u.path);
const isDoc = u => /\.DD$/i.test(u.path);
const viewType = u => isDoc(u) ? PAGE : CODE;
const lineOf = (s, at) => s.slice(0, at).split('\n').length;

async function read(u) {
  if ((await workspace.fs.stat(u)).size > MAX) throw new vscode.FileSystemError(`${base(u)} is too big for a TempleOS document. Is it a disk image?`);
  return workspace.fs.readFile(u);
}

class Files {
  changed = new vscode.EventEmitter();
  onDidChangeFile = this.changed.event;
  watch(u) {
    const f = asFile(u), w = workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.joinPath(f, '..'), base(f)));
    const tell = type => () => this.changed.fire([{type, uri: u}]);
    w.onDidChange(tell(vscode.FileChangeType.Changed));
    w.onDidCreate(tell(vscode.FileChangeType.Created));
    w.onDidDelete(tell(vscode.FileChangeType.Deleted));
    return w;
  }
  async stat(u) {
    const s = await workspace.fs.stat(asFile(u));
    if (s.type & vscode.FileType.Directory || D.safe(await read(asFile(u)))) return s;
    return {...s, permissions: vscode.FilePermission.Readonly}; // damaged: saving would not give back the same file
  }
  async readFile(u) { return Buffer.concat([BOM, Buffer.from(D.decode(await read(asFile(u))))]); }
  async writeFile(u, bytes) {
    const text = new TextDecoder().decode(bytes);
    let out;
    try { out = D.encode(text); } catch (e) { throw new vscode.FileSystemError(`${e.message} (line ${lineOf(text, e.at)})`); }
    await workspace.fs.writeFile(asFile(u), out);
  }
  readDirectory(u) { return workspace.fs.readDirectory(asFile(u)); }
  createDirectory(u) { return workspace.fs.createDirectory(asFile(u)); }
  delete(u, options) { return workspace.fs.delete(asFile(u), options); }
  rename(a, b, options) { return workspace.fs.rename(asFile(a), asFile(b), options); }
}

// The open text of a file. HolyC files without special characters may be open in the normal editor.
const openText = f => [asText(f), f].map(u => workspace.textDocuments.find(d => !d.isClosed && same(d.uri, u))).find(Boolean);
const editorOf = f => [asText(f), f].map(u => window.visibleTextEditors.find(e => same(e.document.uri, u))).find(Boolean);
// What TempleOS would get to see, with what isn't saved yet. The normal editor would save it as UTF-8.
async function content(f) {
  const doc = openText(f);
  if (doc?.uri.scheme === 'doldoc') return doc.getText();
  return D.decode(doc?.isDirty ? Buffer.from(doc.getText()) : await read(f));
}

// ---- The page

const views = new Set();
const viewsOf = u => [...views].filter(v => same(v.file, asFile(u)));
const pictures = new Map(); // conversions a page is working on: id -> callback

const page = {
  openCustomDocument: uri => ({uri, dispose() {}}),
  async resolveCustomEditor({uri}, panel) {
    const web = panel.webview, view = {file: asFile(uri), panel, ready: false}, src = p => web.asWebviewUri(Uri.joinPath(here, p));
    views.add(view);
    web.options = {enableScripts: true, localResourceRoots: [here]};
    web.onDidReceiveMessage(m => fromPage[m.type]?.(view, m));
    const w = view.file.scheme === 'file' && workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.joinPath(view.file, '..'), base(view.file)));
    if (w) { w.onDidChange(() => send(view)); w.onDidCreate(() => send(view)); }
    panel.onDidDispose(() => { views.delete(view); if (w) w.dispose(); });
    web.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${web.cspSource}; style-src ${web.cspSource};">
<link rel="stylesheet" href="${src('media/page.css')}"></head><body>
<div id="note" hidden></div>
<main id="page" aria-label="Page"><canvas id="canvas" aria-hidden="true"></canvas><div id="text"></div><div id="pictures"></div></main>
<div id="bar" role="toolbar" aria-label="Page"><button id="song" hidden>▶ Song</button><button id="out" title="Smaller" aria-label="Smaller">−</button><button id="size" title="Fit the page to the window">100%</button><button id="in" title="Larger" aria-label="Larger">+</button></div>
${['data/templeos.js', 'doldoc.js', 'render.js', 'media/page.js'].map(p => `<script src="${src(p)}"></script>`).join('\n')}
</body></html>`;
  },
};

// Sends the newest text to a page.
async function send(view) {
  const n = view.sent = (view.sent || 0) + 1;
  let m;
  try {
    const text = await content(view.file), need = /\bBP\b/.test(text) ? D.parse(text).need : [];
    const other = need.length ? [...await borrow(view.file, need)].map(([k, v]) => [k, v && D.toB64(v)]) : [];
    m = {type: 'text', text, hl: R.HL_FILES.test(view.file.path), other};
  } catch (e) { m = {type: 'text', error: e.message}; }
  if (n !== view.sent) return; // something newer is on its way
  view.panel.webview.postMessage(m);
  if (view.goto && !m.error) { view.panel.webview.postMessage(view.goto); view.goto = null; }
}

// Tells the pages where the text cursor is, and that there is none when the text isn't open.
function sendCursor() {
  for (const v of views) {
    const ed = editorOf(v.file), at = ed ? ed.document.offsetAt(ed.selection.active) : null;
    if (v.cursor !== at) v.panel.webview.postMessage({type: 'cursor', at: v.cursor = at});
  }
}

// The page scrolls along with the text, unless it was a click on the page that moved the text.
function sendScroll({textEditor: ed, visibleRanges: [r]}) {
  if (r) for (const v of viewsOf(ed.document.uri)) if (Date.now() - (v.clicked || 0) > 500) v.panel.webview.postMessage({type: 'scroll', at: ed.document.offsetAt(r.start)});
}

const fromPage = {
  async ready(view) { view.cursor = undefined; view.ready = true; await send(view); sendCursor(); view.whenReady?.(); },
  async click(view, {at}) {
    const ed = editorOf(view.file);
    view.clicked = Date.now();
    if (ed) await place(ed.document, ed.viewColumn, at);
  },
  edit: (view, {at}) => editText(view.file, at),
  at: (view, {at}) => { view.at = at; }, // what is at its top
  link: (view, {to}) => follow(view.file, to, view.panel.viewColumn),
  web: (view, {to}) => { if (/^https?:/i.test(to)) vscode.env.openExternal(Uri.parse(to)); },
  picture: (view, m) => pictures.get(m.id)?.(m),
};

// Shows a text with the cursor at an offset.
async function place(doc, viewColumn, at, preview = false) {
  const ed = await window.showTextDocument(doc, {viewColumn, preview});
  if (at === undefined) return;
  const p = doc.positionAt(at);
  ed.selection = new Selection(p, p);
  ed.revealRange(new Range(p, p), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

// Opens the text where its page is, and the page to the right of it.
async function editText(uri, at) {
  const file = asFile(uri), doc = await workspace.openTextDocument(asText(file));
  const ed = window.visibleTextEditors.find(e => e.document === doc), view = viewsOf(file).find(v => v.panel.visible);
  await place(doc, ed?.viewColumn ?? view?.panel.viewColumn ?? vscode.ViewColumn.Active, at ?? (ed ? undefined : view?.at));
  if (ed || !view) return;
  const old = window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input instanceof vscode.TabInputCustom && same(t.input.uri, file));
  await showPage(file, true);
  await window.tabGroups.close(old, true);
}

async function showPage(uri, another) {
  const file = asFile(uri), view = viewsOf(file)[0];
  if (view && !another) return view.panel.reveal(undefined, true);
  await commands.executeCommand('vscode.openWith', file, viewType(file), {viewColumn: vscode.ViewColumn.Beside, preserveFocus: true});
}

// ---- Links

// Finds a file by the name TempleOS uses for it. / is the nearest folder above `from` that has it, or a workspace folder.
async function find(from, name) {
  const local = name.replace(/^~\//, '/Home/').replace(/^[A-Za-z:]:/, ''), up = [];
  if (local[0] !== '/') up.push(Uri.joinPath(from, '..'));
  for (let u = Uri.joinPath(from, '..'); ; u = Uri.joinPath(u, '..')) { up.push(u); if (u.path === '/' || same(u, Uri.joinPath(u, '..'))) break; }
  up.push(...(workspace.workspaceFolders || []).map(f => f.uri));
  const names = [local, local.replace(/\.Z$/, ''), `${local}.Z`, ...(local.startsWith('/Home/') ? [local.slice(5)] : [])];
  for (const u of up) for (const n of names) {
    const f = Uri.joinPath(u, n);
    try { if ((await workspace.fs.stat(f)).type & vscode.FileType.File) return f; } catch {}
  }
}

// What a link points to: {file, and one of row, anchor, find + n}, or an Error that says why not.
async function target(from, link) {
  const m = /^([A-Za-z]{2}):(.+)$/s.exec(link), type = m ? m[1].toUpperCase() : 'FI', rest = m ? m[2] : link;
  let name = rest, more = '', place = {};
  if (type === 'MN') {
    const [f, line] = (R.names.get(rest)?.[1] || '').split(':');
    if (!line) return Error(R.names.has(rest) ? `TempleOS doesn't say where ${rest} comes from.` : `TempleOS has nothing called ${rest}.`);
    name = TOS.files[f];
    place = {row: line - 1};
  } else if (/^(FA|FF|FL|PF|PL|BF)$/.test(type)) {
    const comma = rest.lastIndexOf(',');
    if (comma >= 0) { name = rest.slice(0, comma); more = rest.slice(comma + 1); }
    if (type === 'FA') place = {anchor: more};
    else if (/L$/.test(type)) place = {row: Math.max(parseInt(more) - 1, 0) || 0};
    else if (type === 'BF') {
      const book = Object.keys(TOS.books).find(b => b.toLowerCase() === name.toLowerCase());
      if (!book) return Error(`There is no book ${name} in TempleOS's Bible.`);
      place = {find: more.split('-')[0], after: TOS.books[book] - 1};
      name = '::/Misc/Bible.TXT';
    } else { const [, text, n] = /^(.*?)(?::(\d+))?$/s.exec(more); place = {find: text, n: +n || 1}; }
  } else if (!/^(FI|PI)$/.test(type)) return Error({HI: 'This opens the help index of a running TempleOS.', DN: 'This opens the dictionary of a running TempleOS.', AD: 'This is an address in the memory of a running TempleOS.'}[type] || 'This link only works inside of TempleOS.');
  const file = await find(from, name);
  return file ? {file, ...place} : Error(`${name} isn't in the folders around ${base(from)}.`);
}

async function follow(from, link, viewColumn) {
  const t = await target(asFile(from), link);
  if (t instanceof Error) return window.showInformationMessage(t.message);
  if (isDoc(t.file)) {
    await commands.executeCommand('vscode.openWith', t.file, PAGE, {viewColumn});
    const view = viewsOf(t.file)[0], m = {type: 'goto', row: t.row, anchor: t.anchor, find: t.find, n: t.n};
    if (view && (t.row ?? t.anchor ?? t.find) !== undefined) { if (view.ready) view.panel.webview.postMessage(m); else view.goto = m; }
    return;
  }
  const b = await read(t.file), doc = await workspace.openTextDocument(isUtf8(b) ? t.file : asText(t.file)), text = doc.getText();
  let at = 0;
  if (t.row !== undefined) at = doc.offsetAt(new vscode.Position(t.row, 0));
  else if (t.anchor !== undefined) at = Math.max(text.indexOf(`A="${t.anchor}"`), 0);
  else if (t.find !== undefined) {
    at = t.after ? doc.offsetAt(new vscode.Position(t.after, 0)) - 1 : -1;
    for (let n = t.n || 1; n > 0; n--) { at = text.indexOf(t.find, at + 1); if (at < 0) break; }
  }
  await place(doc, viewColumn, Math.max(at, 0), true);
}

const isUtf8 = b => !b.includes(0) && Buffer.from(Buffer.from(b).toString()).equals(Buffer.from(b));

// Pictures of other files, BP="file,number" or BP="file,tag" -> Map of name -> bytes or null.
async function borrow(from, need) {
  const out = new Map();
  for (const name of need) {
    if (out.has(name)) continue;
    const comma = name.lastIndexOf(','), id = name.slice(comma + 1).trim(), f = comma > 0 && await find(from, name.slice(0, comma));
    const {es} = f ? D.parse(await content(f).catch(() => '')) : {es: []};
    out.set(name, es.find(e => e.data && !e.f.BP && (/^\d+$/.test(id) ? e.num === +id : e.raw === id))?.data ?? null);
  }
  return out;
}

// ---- Mistakes, and everything else that reads the text

const problems = languages.createDiagnosticCollection('doldoc'), versions = new WeakMap(), foreign = new Map();
const parsed = doc => { // each version of a document is only parsed once
  let p = versions.get(doc);
  if (p?.version !== doc.version) versions.set(doc, p = {version: doc.version, ...D.parse(doc.getText(), foreign.get(String(doc.uri)))});
  return p;
};
const range = (doc, a, b) => new Range(doc.positionAt(a), doc.positionAt(b));

async function check(doc) {
  if (doc.uri.scheme !== 'doldoc' || doc.isClosed) return;
  let p = parsed(doc);
  if (p.need.length) { foreign.set(String(doc.uri), await borrow(asFile(doc.uri), p.need)); versions.delete(doc); p = parsed(doc); }
  if (doc.isClosed) return;
  problems.set(doc.uri, p.errs.map(e => {
    const d = new vscode.Diagnostic(range(doc, e.a, e.b), e.m, e.warn ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
    d.source = 'DolDoc';
    if (e.plain !== undefined) d.code = 'character';
    return d;
  }));
}

// The curly quotes and long dashes of pasted text become the plain ones TempleOS has. `within` limits it to some ranges.
function plainEdits(doc, within) {
  return parsed(doc).errs.filter(e => e.plain !== undefined).map(e => vscode.TextEdit.replace(range(doc, e.a, e.b), e.plain)).filter(e => !within || within.some(r => r.isEqual(e.range)));
}

const fixes = {
  provideCodeActions(doc, _, {diagnostics}) {
    const mine = diagnostics.filter(d => d.source === 'DolDoc' && d.code === 'character');
    if (!mine.length) return [];
    const make = (title, edits, diagnostics) => { const a = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix); a.edit = new vscode.WorkspaceEdit(); a.edit.set(doc.uri, edits); a.diagnostics = diagnostics; return a; };
    return [...mine.map(d => { const [e] = plainEdits(doc, [d.range]); return e && make(e.newText ? `Write ${e.newText} instead` : 'Remove it', [e], [d]); }).filter(Boolean), make('Replace all characters like this', plainEdits(doc), mine)];
  },
};

// The unfinished command the cursor is in, from after its $ to the cursor.
function inside(doc, pos) {
  const text = doc.getText(new Range(new vscode.Position(0, 0), pos));
  let from = -1;
  for (let i = text.indexOf('$'); i >= 0; i = text.indexOf('$', i + 1)) from = from < 0 ? i : -1;
  return from < 0 ? null : text.slice(from + 1);
}

const completions = {
  provideCompletionItems(doc, pos) {
    const src = inside(doc, pos);
    if (src === null) return;
    const {CompletionItem: Item, CompletionItemKind: Kind} = vscode;
    const word = /[A-Za-z]*$/.exec(src)[0], where = new Range(pos.translate(0, -word.length), pos);
    const end = doc.getText(new Range(pos, pos.translate(0, 1))) === '$' ? '' : '\\$'; // closes the command if nothing does yet
    const make = (label, detail, kind, text, more) => Object.assign(new Item({label, description: detail}, kind), {insertText: text, range: where, ...more});
    if (src === word) return [
      ...Object.entries(HELP.commands).map(([c, [name, help, text]], i) => make(c, name, Kind.Keyword, new vscode.SnippetString(text + end), {documentation: new vscode.MarkdownString(help), filterText: `${c} ${name}`, sortText: String(i).padStart(3, '0')})),
      ...D.COLORS.map((c, i) => make(c, 'Text color', Kind.Color, new vscode.SnippetString(c + end), {documentation: hex(i), sortText: `9${c}`})),
    ];
    if (/^[A-Z]+([+-][A-Z]+)*[+-][A-Za-z]*$/.test(src)) return Object.entries(HELP.flags).map(([f, help]) => make(f, help, Kind.EnumMember, f));
    if (/^(FG|BG|FD|BD)[^,]*,\s*[A-Za-z]*$/.test(src)) return D.COLORS.map((c, i) => make(c, '', Kind.Color, c, {documentation: hex(i), sortText: String(i).padStart(2, '0')}));
    if (/A="[A-Za-z]*$/.test(src) && /^LK/.test(src)) return Object.entries({FI: 'File', FF: 'File, and a text to find in it', FA: 'File, and an anchor in it', FL: 'File, and a line', MN: 'Where a symbol is defined', BF: 'Bible: book,chapter:verse', HI: 'Help index'}).map(([k, help]) => make(`${k}:`, help, Kind.Reference, `${k}:`));
    if (/,\s*[A-Za-z]*$/.test(src) && (src.match(/(?<!\\)"/g) || []).length % 2 === 0) return Object.entries(HELP.args).map(([a, help]) => make(`${a}=`, help, Kind.Property, new vscode.SnippetString(/^(T|A|D|HTML|LM|RM|BP)$/.test(a) ? `${a}="$1"` : `${a}=`)));
  },
};
const hex = i => `#${R.PALETTE[i].toString(16).padStart(6, '0')}`;

const hover = {
  provideHover(doc, pos) {
    const at = doc.offsetAt(pos), e = parsed(doc).es.find(e => e.a <= at && at < e.b && e.name), w = doc.getWordRangeAtPosition(pos, /[A-Z]+/);
    if (!e || !w) return;
    const word = doc.getText(w), start = doc.offsetAt(w.start), before = doc.getText()[start - 1], after = doc.getText()[doc.offsetAt(w.end)];
    const say = s => new vscode.Hover(new vscode.MarkdownString(s), w);
    if (start === e.name[0]) { const [name, help] = HELP.commands[word] || HELP.commands.FG; return say(`**${name}**\n\n${help}`); }
    if (/[+-]/.test(before) && HELP.flags[word]) return say(`**${before}${word}**: ${HELP.flags[word]}`);
    if (after === '=' && HELP.args[word]) return say(`**${word}=** ${HELP.args[word]}`);
  },
};

const links = {
  provideDocumentLinks(doc) {
    return parsed(doc).es.filter(e => e.t === 'LK' || e.f.L || e.HTML).map(e => {
      const to = e.A ?? e.raw ?? '', pos = e.HTML ? e.pos.HTML : e.pos.A ?? e.pos.T;
      if (!pos || !(to || e.HTML)) return;
      const l = new vscode.DocumentLink(range(doc, pos[0] + 1, pos[1] - 1), e.HTML ? /^https?:/i.test(e.HTML) ? Uri.parse(e.HTML) : undefined : Uri.parse(`command:doldoc.follow?${encodeURIComponent(JSON.stringify([String(asFile(doc.uri)), to]))}`));
      l.tooltip = e.HTML ?? to;
      return l;
    }).filter(l => l?.target);
  },
};

const colors = {
  provideDocumentColors(doc) {
    return parsed(doc).es.filter(e => /^[FB][GD]$/.test(e.t) && e.n >= 0 && e.n < 16 && (e.pos.n || e.name)).map(e => {
      const [a, b] = e.pos.n || e.name, c = R.PALETTE[e.n];
      return new vscode.ColorInformation(range(doc, a, b), new vscode.Color((c >> 16) / 255, (c >> 8 & 255) / 255, (c & 255) / 255, 1));
    });
  },
  provideColorPresentations({red, green, blue}) {
    const far = c => ((c >> 16) - red * 255) ** 2 + ((c >> 8 & 255) - green * 255) ** 2 + ((c & 255) - blue * 255) ** 2;
    return R.PALETTE.map((c, i) => [far(c), D.COLORS[i]]).sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, name]) => new vscode.ColorPresentation(name));
  },
};

// Trees: [entry, first line, last line, how deep].
function trees(doc) {
  const {es} = parsed(doc), out = [], open = [];
  R.layout({es}, {closed: () => false}); // finds out where they end
  es.forEach((e, i) => {
    while (open.length && open.at(-1) <= i) open.pop();
    if (!e.f.TR) return;
    const last = es[Math.max((e.end ?? i + 1) - 1, i)];
    out.push([e, doc.positionAt(e.a).line, doc.positionAt(last.a).line, open.length]);
    open.push(e.end ?? i + 1);
  });
  return out;
}
const folding = {
  provideFoldingRanges(doc) {
    const out = trees(doc).filter(([, a, b]) => b > a).map(([, a, b]) => new vscode.FoldingRange(a, b));
    const all = [...doc.getText().matchAll(D.BIN)], line = m => doc.positionAt(m.index + m[0].length).line;
    if (all.length > 1) out.push(new vscode.FoldingRange(line(all[0]), line(all.at(-1)), vscode.FoldingRangeKind.Imports)); // the pictures start folded
    return out;
  },
};
const outline = {
  provideDocumentSymbols(doc) {
    const top = [], open = [];
    for (const [e, a, b, deep] of trees(doc)) {
      const at = range(doc, e.a, e.b), s = new vscode.DocumentSymbol(e.raw || e.tag.slice(3) || '…', '', vscode.SymbolKind.Module, new Range(at.start, doc.lineAt(Math.max(a, b)).range.end), at);
      (deep ? open[deep - 1].children : top).push(s);
      open[deep] = s;
    }
    for (const e of parsed(doc).es) if (e.t === 'TX' && e.f.CX && e.tag.trim()) { const at = range(doc, e.a, e.b); top.push(new vscode.DocumentSymbol(e.tag.trim(), '', vscode.SymbolKind.String, at, at)); }
    return top;
  },
};

// ---- Pictures

const freeNumber = text => Math.max(0, ...D.parse(text).bins.keys()) + 1;
// Adds sprites at the end of a document, where they are kept.
function store(edit, doc, sprites) {
  const text = doc.getText();
  edit.insert(doc.uri, doc.positionAt(text.length), (D.parse(text).bins.size ? '' : D.HEAD) + sprites.map(([n, b]) => D.binLine(n, b)).join(''));
  return edit;
}

// A PNG, JPEG or whatever the web view can read -> what to insert at the cursor, and [number, sprite] to store.
async function picture(doc, pos, bytes, type) {
  const at = doc.offsetAt(pos);
  if ([...parsed(doc).bins.values()].some(b => b.a < at && at < b.b)) throw Error('The cursor is inside of a picture. Put it into the text first.');
  let view = viewsOf(doc.uri).find(v => v.ready && v.panel.visible);
  if (!view) { // only a web view can decode pictures
    await showPage(doc.uri);
    view = viewsOf(doc.uri)[0];
    if (view && !view.ready) await Promise.race([new Promise(r => { view.whenReady = r; }), new Promise(r => setTimeout(r, 10000))]);
  }
  if (!view?.ready) throw Error('The page of this document has to be open to convert a picture.');
  const id = Math.random(), m = await new Promise(r => {
    pictures.set(id, r);
    setTimeout(r, 20000, {error: 'It took too long.'});
    view.panel.webview.postMessage({type: 'convert', id, data: D.toB64(bytes), mime: type, maxW: 624, maxH: 456});
  });
  pictures.delete(id);
  if (m.error) throw Error(`This picture can't be read. ${m.error}`);
  const {w, h} = m, px = D.ofB64(m.pixels), wide = w + 7 & ~7, b = new Uint8Array(17 + wide * h + 1).fill(255), v = new DataView(b.buffer);
  b[0] = 23; // a bitmap at 0,0
  [0, 0, w, h].forEach((n, i) => v.setInt32(1 + 4 * i, n, true));
  for (let y = 0; y < h; y++) b.set(px.subarray(y * w, y * w + w), 17 + y * wide);
  b[b.length - 1] = 0;
  const n = freeNumber(doc.getText());
  // A sprite takes up no room on the page. So the text goes on below it, on the left.
  return {text: `$SP,"",BI=${n}$$CM+LX,0,${Math.ceil(h / 8)}$`, sprites: [[n, b]]};
}

async function insertPicture(doc, pos, bytes, type) {
  const {text, sprites} = await picture(doc, pos, bytes, type), edit = new vscode.WorkspaceEdit();
  edit.insert(doc.uri, pos, text); // first, for the cursor may be at the end, too
  return workspace.applyEdit(store(edit, doc, sprites));
}

const imageType = name => ({png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp'})[/\.(\w+)$/.exec(name)?.[1].toLowerCase()];
// The first picture in what was pasted or dropped: [bytes, type].
async function imageIn(data) {
  for (const [type, item] of data) if (/^image\//.test(type) && item.asFile()) return [await item.asFile().data(), type];
  const first = (await data.get('text/uri-list')?.asString() || '').split(/\r?\n/).find(l => l && l[0] !== '#');
  if (first && imageType(first)) return [await workspace.fs.readFile(Uri.parse(first, true)), imageType(first)];
}
const reported = f => async (...a) => { try { return await f(...a); } catch (e) { window.showErrorMessage(e.message); } };

const KIND = vscode.DocumentDropOrPasteEditKind.Empty.append('doldoc');
const pasting = {
  // Copied text takes its pictures along to other documents.
  prepareDocumentPaste(doc, ranges, data) {
    const {es, bins} = parsed(doc), at = ranges.map(r => [doc.offsetAt(r.start), doc.offsetAt(r.end)]), take = {};
    for (const e of es) if (e.f.BI && !e.f.BP && bins.has(e.BI) && at.some(([a, b]) => e.a >= a && e.b <= b)) take[e.BI] = D.toB64(bins.get(e.BI).data);
    if (ranges.length === 1 && Object.keys(take).length) data.set(CLIP, new vscode.DataTransferItem(JSON.stringify({text: doc.getText(ranges[0]).replace(D.BIN, ''), take})));
  },
  provideDocumentPasteEdits: reported(async (doc, ranges, data) => {
    const own = await data.get(CLIP)?.asString();
    if (own) {
      const {text, take} = JSON.parse(own), there = parsed(doc).bins, sprites = [], numbers = {};
      let free = freeNumber(doc.getText()), out = text, moved = 0;
      for (const [n, b64] of Object.entries(take)) {
        const same = [...there].find(([, b]) => D.toB64(b.data) === b64);
        numbers[n] = same ? same[0] : free;
        if (!same) sprites.push([free++, D.ofB64(b64)]);
      }
      for (const e of D.parse(text + '\n' + Object.keys(take).map(n => D.binLine(+n, new Uint8Array(1))).join('')).es) if (e.f.BI && e.pos.BI && numbers[e.BI]) {
        const [a, b] = e.pos.BI, to = String(numbers[e.BI]);
        out = out.slice(0, a + moved) + to + out.slice(b + moved);
        moved += to.length - (b - a);
      }
      const edit = new vscode.DocumentPasteEdit(out, 'Paste with pictures', KIND);
      if (sprites.length) edit.additionalEdit = store(new vscode.WorkspaceEdit(), doc, sprites);
      return [edit];
    }
    const image = await imageIn(data);
    if (!image) return;
    const {text, sprites} = await picture(doc, ranges[0].start, ...image);
    return [Object.assign(new vscode.DocumentPasteEdit(text, 'Paste as a sprite', KIND), {additionalEdit: store(new vscode.WorkspaceEdit(), doc, sprites)})];
  }),
};
const dropping = {
  provideDocumentDropEdits: reported(async (doc, pos, data) => {
    const image = await imageIn(data);
    if (!image) return;
    const {text, sprites} = await picture(doc, pos, ...image);
    return Object.assign(new vscode.DocumentDropEdit(text, 'Insert as a sprite', KIND), {additionalEdit: store(new vscode.WorkspaceEdit(), doc, sprites)});
  }),
};

// ---- The stick

// Makes a copy of a TempleOS-USB.img that has these files in /Home. The new image still has to be written to the stick.
async function stick(files) {
  const names = files.map(base).join(', '), found = await workspace.findFiles('**/TempleOS-USB*.img', null, 20);
  const pick = await window.showQuickPick([...found.map(uri => ({label: base(uri), description: workspace.asRelativePath(Uri.joinPath(uri, '..')), uri})), {label: '$(folder-opened) Another image…'}],
    {title: `Put ${names} on My TempleOS Stick`, placeHolder: 'Which image is on your stick? It stays as it is, you get a copy with the document in it.'});
  if (!pick) return;
  const kind = {'USB image': ['img']}, from = pick.uri ?? (await window.showOpenDialog({title: 'The Image That Is on Your Stick', openLabel: 'Use', filters: kind}))?.[0];
  const to = from && await window.showSaveDialog({title: 'Save the New Image', defaultUri: Uri.file(path.join(os.homedir(), 'TempleOS-USB with documents.img')), filters: kind});
  if (!to) return;
  if (to.fsPath.toLowerCase() === from.fsPath.toLowerCase()) throw Error('That is the image you started from. Give the new one another name.');
  await window.withProgress({location: vscode.ProgressLocation.Notification, title: 'Making the image…'}, async () => {
    const image = new Uint8Array(await workspace.fs.readFile(from)), docs = await Promise.all(files.map(async f => [base(f), D.encode(await content(f))]));
    await workspace.fs.writeFile(to, usb.add(image, docs));
  });
  const say = `Ed("::/Home/${base(files[0])}");`, [show, copy] = ['Show the Image', 'Copy What to Type'];
  const what = await window.showInformationMessage(`${base(to)} is ready. Write it to the stick the way you wrote the first one, and start TempleOS from it. Type ${say} there to open the document.`, show, copy);
  if (what === show) await commands.executeCommand('revealFileInOS', to);
  if (what === copy) await vscode.env.clipboard.writeText(say);
}

// ---- Commands

// The file a command is meant for: what was clicked, or what is open.
const chosen = uri => {
  const input = window.tabGroups.activeTabGroup.activeTab?.input;
  return uri instanceof Uri ? uri : window.activeTextEditor && !(input instanceof vscode.TabInputCustom) ? window.activeTextEditor.document.uri : input?.uri;
};

const verbs = {
  'doldoc.text': uri => { uri = chosen(uri); if (uri) return editText(uri); },
  'doldoc.page': uri => { uri = chosen(uri); if (uri) return showPage(uri); },
  'doldoc.follow': (from, link) => follow(Uri.parse(from), link),
  async 'doldoc.new'() {
    const dir = workspace.workspaceFolders?.[0]?.uri, at = chosen();
    const file = await window.showSaveDialog({title: 'New DolDoc Document', saveLabel: 'Create', defaultUri: at && asFile(at).scheme === 'file' ? Uri.joinPath(asFile(at), '..', 'New.DD') : dir && Uri.joinPath(dir, 'New.DD'), filters: {'DolDoc document': ['DD']}});
    if (!file) return;
    const text = '$WW,1$$FG,5$$TX+CX,"Title"$$FG$\n\n';
    await workspace.fs.writeFile(file, D.encode(text));
    await commands.executeCommand('vscode.openWith', file, PAGE);
    await editText(file, text.length);
  },
  async 'doldoc.picture'() {
    const ed = window.activeTextEditor;
    if (ed?.document.uri.scheme !== 'doldoc') return;
    const [file] = await window.showOpenDialog({title: 'Insert Picture', openLabel: 'Insert', filters: {Pictures: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']}}) || [];
    if (!file) return;
    await insertPicture(ed.document, ed.selection.active, await workspace.fs.readFile(file), imageType(file.path));
  },
  async 'doldoc.stick'(uri, all) {
    const files = (all?.length ? all : [chosen(uri)]).filter(Boolean).map(asFile);
    if (files.length) await stick(files);
  },
};

// VS Code's normal editor would ruin a TempleOS file when it saves: it doesn't know the characters above 127 and cuts
// at the sprites. .DD files are therefore always opened as doldoc:, and for HolyC there is a warning.
const asked = new Set();
async function guard(ed) {
  const doc = ed?.document, tab = window.tabGroups.activeTabGroup.activeTab;
  if (!doc || doc.isDirty || doc.uri.scheme !== 'file' || !(tab?.input instanceof vscode.TabInputText) || !same(tab.input.uri, doc.uri)) return;
  const instead = async () => {
    await window.showTextDocument(await workspace.openTextDocument(asText(doc.uri)), {viewColumn: ed.viewColumn, selection: ed.selection, preview: tab.isPreview});
    const old = window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input instanceof vscode.TabInputText && same(t.input.uri, doc.uri) && !t.isDirty);
    if (old.length) await window.tabGroups.close(old, true);
  };
  if (isDoc(doc.uri)) return read(doc.uri).then(instead, () => {});
  if (!/\.(HC|HH)$/i.test(doc.uri.path) || asked.has(String(doc.uri))) return;
  const b = await read(doc.uri).catch(() => null);
  if (!b || isUtf8(b) || !D.safe(b)) return;
  asked.add(String(doc.uri));
  if (await window.showWarningMessage(`${base(doc.uri)} has ${b.includes(0) ? 'sprites' : 'TempleOS characters'} in it that this editor would destroy when it saves.`, 'Open It Safely')) await instead();
}

exports.activate = context => {
  here = context.extensionUri;
  const on = (...x) => context.subscriptions.push(...x), wait = new Map();
  const soon = doc => { clearTimeout(wait.get(doc)); wait.set(doc, setTimeout(() => { wait.delete(doc); check(doc); }, 250)); };
  on(workspace.registerFileSystemProvider('doldoc', new Files(), {isCaseSensitive: process.platform !== 'win32'}), problems,
    ...[PAGE, CODE].map(type => window.registerCustomEditorProvider(type, page, {webviewOptions: {enableFindWidget: true}, supportsMultipleEditorsPerDocument: true})),
    ...Object.entries(verbs).map(([name, run]) => commands.registerCommand(name, reported(run))),
    workspace.onDidChangeTextDocument(({document: d}) => { viewsOf(d.uri).forEach(send); if (d.uri.scheme === 'doldoc') soon(d); }),
    workspace.onDidOpenTextDocument(check),
    workspace.onDidCloseTextDocument(d => { viewsOf(d.uri).forEach(send); problems.delete(d.uri); foreign.delete(String(d.uri)); }),
    workspace.onWillSaveTextDocument(e => { if (e.document.uri.scheme === 'doldoc') e.waitUntil(Promise.resolve(plainEdits(e.document))); }),
    window.onDidChangeTextEditorSelection(sendCursor), window.onDidChangeVisibleTextEditors(sendCursor), window.onDidChangeTextEditorVisibleRanges(sendScroll), window.onDidChangeActiveTextEditor(guard),
    languages.registerCompletionItemProvider(TEXT, completions, '$', '+', '-', ',', '"'), languages.registerHoverProvider(TEXT, hover),
    languages.registerDocumentLinkProvider(TEXT, links), languages.registerColorProvider(TEXT, colors),
    languages.registerFoldingRangeProvider(TEXT, folding), languages.registerDocumentSymbolProvider(TEXT, outline, {label: 'DolDoc'}),
    languages.registerCodeActionsProvider(TEXT, fixes, {providedCodeActionKinds: [vscode.CodeActionKind.QuickFix]}),
    languages.registerDocumentPasteEditProvider(TEXT, pasting, {providedPasteEditKinds: [KIND], copyMimeTypes: [CLIP], pasteMimeTypes: [CLIP, 'image/*', 'text/uri-list']}),
    languages.registerDocumentDropEditProvider(TEXT, dropping, {providedDropEditKinds: [KIND], dropMimeTypes: ['image/*', 'text/uri-list']}));
  workspace.textDocuments.forEach(check);
  guard(window.activeTextEditor);
  return {views, insertPicture, pasting}; // for test/vscode.js
};
