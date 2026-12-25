"""Asks a real TempleOS (Terry's own ISO, in QEMU) how it draws every document in "TempleOS original" (.DD, and HolyC
with sprites in it) and in this folder. Writes pages.txt, which test.js holds render.js against, and ../data/templeos.js, which has TempleOS's font,
symbols and defines. Takes about a minute. Needs what "Emachines EM350/mkusb.py" needs, whose TempleOS harness it uses."""
import base64, hashlib, importlib.util, json, os, re, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(os.path.dirname(os.path.dirname(HERE)), "TempleOS-on-metal")    # has to be next to this repository
TREE = os.path.join(REPO, "TempleOS original", "TempleOS")
spec = importlib.util.spec_from_file_location("mkusb", os.path.join(REPO, "Emachines EM350", "mkusb.py"))
mkusb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mkusb)
TIME = 1.25     # what tS says while the pages are drawn. test.js has the same number
MINE = 0x18000000
VMS = 4

HOLYC = mkusb.PRELUDE + r"""
I64 fix_seed;
F64 FixTS() {return @@TIME@@;}
Bool FixBlink(F64 Hz=2.5) {no_warn Hz; return FALSE;}
U16 FixRand() {fix_seed=(fix_seed*1103515245+12345)&0x7FFFFFFF; return (fix_seed>>8)&0xFFFF;}
U0 Hook(U8 *old,U8 *new) {*old=0xE9; old++; *old(I32 *)=new-(old+4);}

U0 Page(I64 num,CDoc *doc,I64 open,I64 top)
{//Draw one screenful the way the window manager does, but with time standing still.
  U8 *res=MAlloc(640*480);
  doc->win_task=Fs;
  doc->cur_entry=doc;
  doc->cur_col=0;
  doc->top_line_num=top;
  doc->line_start_col=0;
  doc->flags|=DOCF_DONT_HIGHLIGHT_CURSOR|DOCF_DO_FULL_REFRESH;
  MemSet(gr.text_base,0,80*60*4);
  TextRect(Fs->win_left,Fs->win_right,Fs->win_top,Fs->win_bottom,Fs->text_attr<<8);
  DocRecalc(doc,RECALCt_TO_SCRN);
  GrUpdateTextBG;
  GrUpdateTextFG;
  fix_seed=1;
  DocRecalc(doc,RECALCt_TO_SCRN);
  MemCpy(res,gr.dc2->body,640*480);
  UsbLog("P %d %d %d %X\n",num,open,top,res);
}

U0 Pages(I64 num,CDoc *doc)
{//Once with all trees closed, once with all of them open.
  I64 open,top;
  for (open=0;open<2;open++) {
    DocCollapse(!open,doc);
    doc->win_task=Fs;
    doc->flags|=DOCF_DO_FULL_REFRESH;
    DocRecalc(doc,RECALCt_TO_SCRN);
    for (top=0;top<=doc->max_y;top+=57)
      Page(num,doc,open,top);
  }
}

U0 Terrys(I64 num,U8 *name)
{
  Pages(num,DocRead(name));
}

U0 Mine(I64 num,U8 *src,I64 size)
{
  CDoc *doc=DocNew("::/Tmp/Mine.DD");
  U8 *buf=CAlloc(size+1);
  MemCpy(buf,src,size);
  DocLoad(doc,buf,size);
  Pages(num,doc);
}

U0 Names()
{//Everything the highlighter and the links look up, the font, and the picture for a broken sprite.
  U8 *res=MAlloc(16*1024*1024),*dst=res;
  CHashTable *t=adam_task->hash_table;
  CHash *h;
  I64 i,j;
  while (t) {
    for (i=0;i<=t->mask;i++)
      for (h=t->body[i];h;h=h->next) {
	StrPrint(dst,"%s\t%d\t",h->str,HashTypeNum(h));
	dst+=StrLen(dst);
	if (h->type&HTG_SRC_SYM && h(CHashSrcSym *)->src_link) {
	  StrCpy(dst,h(CHashSrcSym *)->src_link);
	  dst+=StrLen(dst);
	}
	if (h->type&HTT_DEFINE_STR && StrLen(h(CHashDefineStr *)->data)<200) {
	  *dst++='\t';
	  StrCpy(dst,h(CHashDefineStr *)->data);
	  dst+=StrLen(dst);
	  for (j=1;j<h(CHashDefineStr *)->cnt;j++) {
	    *dst++=2;
	    StrCpy(dst,h(CHashDefineStr *)->sub_idx[j]);
	    dst+=StrLen(dst);
	  }
	}
	*dst++=1;
      }
    t=t->next;
  }
  UsbLog("NAMES %X %d\n",res,dst-res);
  UsbLog("FONT %X %d\n",text.font,2048);
  UsbLog("EMPTY %X %d\n",gr.empty_sprite,SpriteSize(gr.empty_sprite));
}

Hook(&tS,&FixTS);
Hook(&Blink,&FixBlink);
Hook(&RandU16,&FixRand);
gr.dc2->flags|=DCF_ON_TOP;
WinMax;
Fs->text_attr=DOC_ATTR_DFT_TEXT;
@@JOBS@@
UsbLog("DONE\n");
"""


def is_document(path):
    if path.endswith(".DD"):
        return True
    with open(path, "rb") as fh:
        return path.endswith((".HC", ".HH")) and b"\0" in fh.read()


def boot(k):
    """One TempleOS draws every VMS-th document. Gives {(document, trees open, top row): picture} and the names."""
    time.sleep(k)
    jobs = [f'Terrys({i},"::/{d}.Z");' for i, d in enumerate(terrys) if i % VMS == k]
    args, addr = [], MINE
    if k == 0:
        jobs.append("Names;")
        for i, d in enumerate(mine):
            size = os.path.getsize(os.path.join(HERE, d))
            args += ["-device", f"loader,file={mkusb.esc(os.path.join(HERE, d))},addr={addr:#x},force-raw=on"]
            jobs.append(f"Mine({len(terrys)+i},{addr:#x},{size});")
            addr += size + 4096 & ~4095
    with tempfile.TemporaryDirectory() as tmp:
        script = HOLYC.replace("@@TIME@@", str(TIME)).replace("@@JOBS@@", "\n".join(jobs))
        proc, qmp, log = mkusb.vm(tmp, script, "-m", "2G", "-cdrom", mkusb.ISO, "-boot", "d", *args)

        def read(addr, size):
            f = os.path.join(tmp, "mem")
            qmp("pmemsave", val=int(addr, 16), size=int(size), filename=f.replace("\\", "/"))
            with open(f, "rb") as fh:
                return fh.read()
        try:
            mkusb.run(qmp, log, "DONE", timeout=300)
            with open(log, encoding="latin1") as fh:
                said = fh.read()
            return ({(int(n), int(o), int(t)): read(a, 640 * 480)
                     for n, o, t, a in re.findall(r"^P (\d+) (\d+) (\d+) ([0-9A-F]+)$", said, re.M)},
                    {w: read(a, s) for w, a, s in re.findall(r"^(NAMES|FONT|EMPTY) ([0-9A-F]+) (\d+)$", said, re.M)})
        finally:
            proc.kill()
            proc.wait()


def write_data(names, font, empty):
    hi = re.search(r"const HI = '(.{128})'", open(os.path.join(HERE, "../doldoc.js"), encoding="utf-8").read())[1]
    files, syms = [], {}
    for row in names.split(b"\1"):
        p = "".join(chr(c) if c < 128 else hi[c - 128] for c in row).split("\t")
        if len(p) < 3 or int(p[1]) not in (0, 2, 3, 4, 5, 6, 9, 10, 11, 12):
            continue
        s = syms.setdefault(p[0], [int(p[1]), "", None])    # the first one in the table wins, like in HashFind
        if not s[1] and (m := re.fullmatch(r"FL:.(:/.*),(\d+)", p[2])):
            f = ":" + m[1]
            if f not in files:
                files.append(f)
            s[1] = f"{files.index(f)}:{m[2]}"
        if s[2] is None and p[1] == "2" and len(p) > 3:
            s[2] = "\t".join(p[3:])
    with open(os.path.join(TREE, "Adam/God/GodBible.HC"), encoding="cp437") as fh:
        bible = fh.read()
    books, lines = (re.findall(r'"(.*?)\\0"', bible.split(f'DefineLstLoad("{n}"')[1].split(");")[0])
                    for n in ("ST_BIBLE_BOOKS", "ST_BIBLE_BOOK_LINES"))
    assert len(books) == 66 and len(lines) == 67    # the last line is where the Bible ends
    js = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
    defs = {n: s[2] for n, s in syms.items() if s[2] is not None}
    with open(os.path.join(HERE, "../data/templeos.js"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(f"""// Read out of the memory of a running TempleOS V5.03 by test/templeos.py. Public domain, by Terry A. Davis.
var TOS = {{
// the font (one byte per pixel row, lowest bit left) and the picture shown for a broken sprite
font: '{base64.b64encode(font).decode()}',
empty: '{base64.b64encode(empty).decode()}',
// every name TempleOS knows: name|kind|file:line
files: {js(files)},
syms: {js(chr(10).join(f"{n}|{s[0]}|{s[1]}" for n, s in syms.items()))},
// what the defines stand for
defs: {js({n: v.split(chr(2))[0] for n, v in defs.items()})},
// lists of defines, for the list widget
lists: {js({n: v.split(chr(2)) for n, v in defs.items() if chr(2) in v})},
// the line of /Misc/Bible.TXT each book starts on
books: {js(dict(zip(books, map(int, lines))))}
}};
if (typeof module !== 'undefined') module.exports = TOS;
""")


if __name__ == "__main__":
    terrys = sorted(os.path.relpath(os.path.join(d, f), TREE).replace("\\", "/")
                    for d, _, fs in os.walk(TREE) for f in fs if is_document(os.path.join(d, f)))
    mine = sorted(f for f in os.listdir(HERE) if f.endswith(".DD"))
    with ThreadPoolExecutor(VMS) as pool:
        results = list(pool.map(boot, range(VMS)))
    pages = {k: v for r, _ in results for k, v in r.items()}
    data = next(d for _, d in results if d)
    write_data(data["NAMES"], data["FONT"], data["EMPTY"])
    with open(os.path.join(HERE, "pages.txt"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# document, trees open, first row shown, SHA-1 of the window's 624x456 pixels in a real TempleOS\n")
        for (n, o, t), pix in sorted(pages.items()):
            win = b"".join(pix[y * 640 + 8:y * 640 + 632] for y in range(16, 472))
            h = hashlib.sha1(bytes(c & 15 for c in win)).hexdigest()[:12]
            fh.write(f"{(terrys + mine)[n]}\t{o}\t{t}\t{h}\n")
    print(len(terrys) + len(mine), "documents,", len(pages), "pages")
