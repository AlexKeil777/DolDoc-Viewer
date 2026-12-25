'use strict';
// Tries the extension in a real VS Code. From this folder's parent, with VS Code's own program:
//   Code.exe --extensionDevelopmentPath=%CD% --extensionTestsPath=%CD%\test\vscode.js --user-data-dir=%TEMP%\doldoc-test --disable-extensions
// Set DOLDOC_LOG to a file to get the results in there.
const vscode = require('vscode'), assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const D = require('../doldoc.js');
const {commands, window, workspace, Uri} = vscode, TREE = path.join(__dirname, '../../TempleOS-on-metal/TempleOS original/TempleOS');
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, f) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await wait(100); } throw Error(`never happened: ${what}`); };
const log = s => { console.log(s); if (process.env.DOLDOC_LOG) fs.appendFileSync(process.env.DOLDOC_LOG, s + '\n'); };

exports.run = async () => {
  const dir = path.join(os.tmpdir(), 'doldoc-test'), failed = []; // the same folder each time
  fs.mkdirSync(dir, {recursive: true});
  const file = (name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof text === 'string' ? D.encode(text) : text); return Uri.file(f); };
  const test = async (name, f) => {
    try { await f(); log(`ok    ${name}`); } catch (e) { failed.push(name); log(`FAIL  ${name}\n      ${e.stack}`); }
    await commands.executeCommand('workbench.action.revertAndCloseActiveEditor').then(() => {}, () => {});
    await commands.executeCommand('workbench.action.closeAllEditors');
  };
  const ext = await vscode.extensions.getExtension('AlexKeil777.doldoc').activate(), {views} = ext;
  const viewOf = u => until('page is ready', () => [...views].find(v => String(v.file) === String(u) && v.ready));
  const probe = v => new Promise(r => { const s = v.panel.webview.onDidReceiveMessage(m => { if (m.type === 'probe') { s.dispose(); r(m); } }); v.panel.webview.postMessage({type: 'probe'}); });
  const shows = (v, s) => until(`page shows ${s}`, async () => (await probe(v)).rows.join('\n').includes(s));
  const textOf = async u => { await commands.executeCommand('doldoc.text', u); return window.activeTextEditor; };
  const bytes = u => new Uint8Array(fs.readFileSync(u.fsPath));

  try {
    await test('a .DD file opens as a page', async () => {
      const u = file('Open.DD', 'Hello $FG,RED$red$FG$.\n');
      await commands.executeCommand('vscode.open', u);
      assert.strictEqual(window.tabGroups.activeTabGroup.activeTab.input.viewType, 'doldoc.page');
      await shows(await viewOf(u), 'Hello red.');
    });
    await test('the page follows every key press, before saving', async () => {
      const u = file('Live.DD', 'One\n');
      await commands.executeCommand('vscode.open', u);
      const v = await viewOf(u), ed = await textOf(u);
      assert.strictEqual(ed.document.uri.scheme, 'doldoc');
      assert.strictEqual(ed.document.languageId, 'doldoc');
      assert.strictEqual(ed.document.getText(), 'One\n');
      assert.deepStrictEqual([ed.viewColumn, [...views].find(x => x.file.path === u.path).panel.viewColumn], [1, 2], 'text left, page right');
      const page = await viewOf(u);
      await ed.edit(b => b.insert(new vscode.Position(1, 0), '$TX+CX,"Two"$'));
      await shows(page, ' Two');
      assert.strictEqual(Buffer.from(bytes(u)).toString(), 'One\n');
      assert((await probe(page)).cursor, 'the text cursor is on the page');
      assert(await ed.document.save());
      assert.strictEqual(Buffer.from(bytes(u)).toString(), 'One\n$TX+CX,"Two"$');
      fs.writeFileSync(u.fsPath, 'Changed outside');
      await shows(page, 'Changed outside');
      await until('text follows', () => ed.document.getText() === 'Changed outside');
    });
    await test('the page scrolls along, and a click on it moves the text cursor', async () => {
      const u = file('Long.DD', Array.from({length: 300}, (_, i) => `Line ${i}`).join('\n')), ed = await textOf(u);
      await commands.executeCommand('doldoc.page', u);
      const v = await viewOf(u);
      await shows(v, 'Line 299');
      ed.revealRange(new vscode.Range(150, 0, 150, 0), vscode.TextEditorRevealType.AtTop);
      await until('it scrolls', async () => ed.visibleRanges[0].start.line > 100 && Math.abs((await probe(v)).top - ed.visibleRanges[0].start.line) < 3);
      ed.selection = new vscode.Selection(299, 8, 299, 8);
      await until('the cursor is followed', async () => (await probe(v)).top > 200);
    });
    await test('HolyC in the normal editor has a page, too', async () => {
      const u = file('Code.HC', 'U0 Hi() {"Hi\\n";}\n');
      await commands.executeCommand('vscode.openWith', u, 'default');
      const ed = window.activeTextEditor;
      assert.strictEqual(ed.document.uri.scheme, 'file');
      await commands.executeCommand('doldoc.page', u);
      const v = await viewOf(u);
      await ed.edit(b => b.insert(new vscode.Position(1, 0), '$TX+CX,"live"$'));
      await shows(v, '   live');
    });
    await test('$ closes itself', async () => {
      const u = file('Dollar.DD', '$FG,RED$x'), ed = await textOf(u), type = s => commands.executeCommand('type', {text: s});
      ed.selection = new vscode.Selection(0, 0, 0, 0);
      await type('$');
      assert.strictEqual(ed.document.getText(), '$$$FG,RED$x');
      await type('UL'); await type('$');
      assert.strictEqual(ed.document.getText(), '$UL$$FG,RED$x', 'typing the second one goes past it');
      await commands.executeCommand('deleteLeft'); await type('$');
      assert.strictEqual(ed.document.getText(), '$UL$$FG,RED$x', 'closing a command by hand adds one only');
    });
    await test('sprites and special characters survive an edit', async () => {
      const b = bytes(Uri.file(path.join(TREE, 'PersonalMenu.DD'))), u = file('Menu.DD', b), ed = await textOf(u);
      await ed.edit(x => x.insert(new vscode.Position(0, 0), 'Ä'));
      assert(await ed.document.save());
      assert(Buffer.from(bytes(u)).equals(Buffer.concat([Buffer.of(142), Buffer.from(b)])));
    });
    await test('typographic characters become plain, impossible ones are refused', async () => {
      const u = file('Save.DD', 'x\n'), ed = await textOf(u);
      await ed.edit(b => b.insert(new vscode.Position(0, 0), '“It’s” – '));
      assert(await ed.document.save());
      assert.strictEqual(Buffer.from(bytes(u)).toString(), '"It\'s" - x\n');
      await ed.edit(b => b.insert(new vscode.Position(0, 0), '☃'));
      assert(!await ed.document.save().then(x => x, () => false));
      assert.strictEqual(Buffer.from(bytes(u)).toString(), '"It\'s" - x\n');
      const [d] = await until('it is underlined', () => { const d = vscode.languages.getDiagnostics(ed.document.uri); return d.length && d; });
      assert.match(d.message, /no character “☃”/);
    });
    await test('the normal text editor is replaced', async () => {
      const u = file('Guard.DD', 'Ä\n');
      fs.writeFileSync(u.fsPath, Buffer.of(142, 10));
      await commands.executeCommand('vscode.openWith', u, 'default');
      await until('redirected', () => window.activeTextEditor?.document.uri.scheme === 'doldoc');
      assert.strictEqual(window.activeTextEditor.document.getText(), 'Ä\n');
      await until('the other one is closed', () => !window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputText && t.input.uri.scheme === 'file'));
    });
    await test('a damaged document is read-only', async () => {
      const u = file('Damaged.DD', Uint8Array.of(65, 0, 1, 2, 3)), ed = await textOf(u);
      await commands.executeCommand('type', {text: 'x'});
      assert.strictEqual(ed.document.getText(), 'A');
    });
    await test('help while typing', async () => {
      const u = file('Help.DD', '$$ $FG,$ $LK,"Print",A="MN:Print"$ $TX+$\n$TR,"One"$\n$ID,2$a\n$TR,"Two"$\n$ID,2$b\n$ID,-4$c $XX$'), {document: doc} = await textOf(u), at = n => new vscode.Position(0, n);
      const labels = async (n, c) => (await commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, at(n), c)).items.map(i => i.label.label ?? i.label);
      assert((await labels(1, '$')).includes('FG'));
      assert((await labels(7, ',')).includes('LTRED'));
      assert((await labels(39, '+')).includes('CX'));
      const [link] = await commands.executeCommand('vscode.executeLinkProvider', doc.uri);
      assert.match(decodeURIComponent(link.target.query), /MN:Print/);
      const [h] = await commands.executeCommand('vscode.executeHoverProvider', doc.uri, at(5));
      assert.match(h.contents[0].value, /Text color/);
      const symbols = await commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri);
      assert.deepStrictEqual(symbols.map(s => [s.name, s.children.map(c => c.name)]), [['One', ['Two']]]);
      await until('the mistake is underlined', () => vscode.languages.getDiagnostics(doc.uri).some(d => /no command “XX”/.test(d.message)));
    });
    await test('a picture becomes a sprite', async () => {
      const u = file('Picture.DD', 'Look:\n'), ed = await textOf(u);
      // 3 x 1 pixels: red, blue and see-through
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAYAAAAb4BS0AAAAFUlEQVR4nGNYxcDwPzT0/38GBgYGACDsBFKD8YldAAAAAElFTkSuQmCC', 'base64');
      assert(await ext.insertPicture(ed.document, new vscode.Position(1, 0), png, 'image/png'));
      assert(await ed.document.save());
      const {es, errs} = D.parse(D.decode(bytes(u))), sp = es.find(e => e.t === 'SP');
      assert.deepStrictEqual(errs, []);
      assert.strictEqual(Buffer.from(sp.data).toString('hex'), '17' + '0000000000000000' + '0300000001000000' + '0409ff' + 'ffffffffff' + '00');
      assert.match(D.decode(bytes(u)), /^Look:\n\$SP,"",BI=1\$\$CM\+LX,0,1\$\n␀/);
    });
    await test('a picture file can be pasted and dropped', async () => {
      const ed = await textOf(file('Paste.DD', 'x')), pic = Uri.file(path.join(__dirname, '../icon.png')), data = new vscode.DataTransfer(), end = new vscode.Position(0, 1);
      data.set('text/uri-list', new vscode.DataTransferItem(String(pic)));
      const [paste] = await ext.pasting.provideDocumentPasteEdits(ed.document, [new vscode.Range(end, end)], data);
      assert.strictEqual(paste.insertText, '$SP,"",BI=1$$CM+LX,0,32$');
      assert(await workspace.applyEdit(paste.additionalEdit));
      const {data: b} = D.parse(ed.document.getText()).bins.get(1);
      assert.deepStrictEqual([b[0], b[9] | b[10] << 8, b[13] | b[14] << 8, b.length], [23, 256, 256, 17 + 65536 + 1]);
      assert.deepStrictEqual([b[17], b[17 + 256 * 20 + 20]], [1, 15], 'the icon has TempleOS colors already, they stay as they are');
    });
    await test('copied text takes its pictures along', async () => {
      const from = await textOf(file('From.DD', new Uint8Array(fs.readFileSync(path.join(TREE, 'PersonalMenu.DD'))))), text = from.document.getText(), pic = D.parse(text).es.filter(e => e.t === 'SP');
      const [a, b] = [pic[2].a, pic[3].b].map(n => from.document.positionAt(n)), data = new vscode.DataTransfer();
      ext.pasting.prepareDocumentPaste(from.document, [new vscode.Range(a, b)], data);
      const to = await textOf(file('To.DD', 'Here: '));
      for (let i = 0; i < 2; i++) { // the second time the pictures are there already
        const end = to.document.positionAt(to.document.getText().length), [edit] = await ext.pasting.provideDocumentPasteEdits(to.document, [new vscode.Range(end, end)], data), all = new vscode.WorkspaceEdit();
        all.insert(to.document.uri, end, edit.insertText);
        assert(await workspace.applyEdit(all));
        if (edit.additionalEdit) assert(await workspace.applyEdit(edit.additionalEdit));
      }
      const {es, bins, errs} = D.parse(to.document.getText());
      assert.deepStrictEqual(errs, []);
      assert.deepStrictEqual([...bins.keys()], [1, 2]);
      assert.deepStrictEqual(es.filter(e => e.t === 'SP').map(e => Buffer.compare(Buffer.from(e.data), Buffer.from(pic[2 + (e.BI - 1)].data)) + ' ' + e.BI), ['0 1', '0 2', '0 1', '0 2']);
      const all = new vscode.DataTransfer(); // everything, with the picture lines
      ext.pasting.prepareDocumentPaste(to.document, [new vscode.Range(0, 0, to.document.lineCount, 0)], all);
      const {text: copied, take} = JSON.parse(await all.get('application/x-doldoc').asString());
      assert(!copied.includes('␀'));
      assert.deepStrictEqual(Object.keys(take), ['1', '2']);
    });
    await test('a new document, and one for the stick', async () => {
      const said = [], real = {}, image = path.join(TREE, '../../Emachines EM350/TempleOS-USB.img'), before = fs.readFileSync(image), made = path.join(dir, 'Stick.img');
      const answers = {showSaveDialog: ({title}) => Uri.file(path.join(dir, /Image/.test(title) ? 'Stick.img' : 'New.DD')), showQuickPick: items => items.at(-1), showOpenDialog: () => [Uri.file(image)], showInformationMessage: s => { said.push(s); }};
      for (const k in answers) { real[k] = window[k]; window[k] = async (...a) => answers[k](...a); }
      try {
        await commands.executeCommand('doldoc.new');
        const ed = window.activeTextEditor, [text] = [ed.document.getText()];
        assert.match(text, /^\$WW,1\$.*Title/);
        assert.strictEqual(ed.document.offsetAt(ed.selection.active), text.length);
        await ed.edit(b => b.insert(ed.selection.active, 'Not saved yet'));
        await commands.executeCommand('doldoc.stick', ed.document.uri);
        assert.match(said.join(), /Ed\("::\/Home\/New\.DD"\);/);
        assert(fs.readFileSync(made).includes('Not saved yet'));
        assert(fs.readFileSync(image).equals(before), 'the image it came from is unchanged');
      } finally { Object.assign(window, real); }
    });
    await test('links lead somewhere', async () => {
      const u = Uri.file(path.join(TREE, 'Doc/Welcome.DD')), go = to => commands.executeCommand('doldoc.follow', String(u), to);
      await go('FI:::/Doc/HelpIndex.DD');
      await until('a page', () => /HelpIndex\.DD$/.test(window.tabGroups.activeTabGroup.activeTab?.input.uri?.path));
      await go('MN:Print');
      await until('source code', () => /Str.*\.HC$|\.HC$|\.HH$/.test(window.activeTextEditor?.document.uri.path));
      log(`      MN:Print is ${path.basename(window.activeTextEditor.document.uri.path)}: ${window.activeTextEditor.document.lineAt(window.activeTextEditor.selection.active).text.trim()}`);
      await go('BF:John,3:16');
      await until('the Bible', () => /Bible\.TXT$/.test(window.activeTextEditor?.document.uri.path));
      log(`      BF:John,3:16 is line ${window.activeTextEditor.selection.active.line + 1}: ${window.activeTextEditor.document.lineAt(window.activeTextEditor.selection.active).text.trim()}`);
    });
  } finally {
    await commands.executeCommand('workbench.action.closeAllEditors');
  }
  log(failed.length ? `${failed.length} failed` : 'all passed');
  if (failed.length) throw Error(`${failed.length} failed: ${failed.join(', ')}`);
};
