# DolDoc for TempleOS

Write [TempleOS](https://templeos.org/) documents in VS Code, and see them just as TempleOS shows them while you type.

![The text of a document on the left, its page with colors, links, trees, a picture and 3D models on the right](https://raw.githubusercontent.com/AlexKeil777/TempleOS-on-metal/main/vscode-doldoc/images/page.png)

DolDoc is the document format of TempleOS, the operating system that Terry A. Davis wrote on his own. Everything in it is a DolDoc document, from the help pages to the source code: text with colors, links, folding trees, sprites, 3D models and songs in it.

## What you get

**The real page.** The extension draws documents with Terry's own layout and drawing code, translated from HolyC. The 111 documents that come with TempleOS, and its 54 HolyC files with sprites in them, come out the same as in a running TempleOS, down to the last pixel: 1674 screens, all compared. The 3D models turn, the marquees scroll, the blinking text blinks, trees fold, links work and songs play.

**It follows every key press.** You don't need to save first.

![Typing a document while its page follows along](https://raw.githubusercontent.com/AlexKeil777/TempleOS-on-metal/main/vscode-doldoc/images/typing.gif)

**Help while you type.** Type `$` for a list of all commands. Point at a command to read what it does. Mistakes are underlined, colors have a color picker, trees show up in the outline, and Ctrl+click follows links.

**Pictures.** Paste or drop a PNG or JPEG into the text, and it becomes a sprite in TempleOS's 16 colors. When you copy text into another document, its sprites come along.

**Nothing breaks.** An ordinary text editor ruins the sprites and special characters of a TempleOS file when it saves it, because it doesn't know what they are. This one gives back every byte. `.DD` files always open safely, and for HolyC files that need it you get a warning first.

## How to use it

- **Open a `.DD` file** to see its page. The pencil at the top right opens the text next to it. So does a double-click on the page, right where you clicked.
- **Start a new one** with *File > New File… > DolDoc Document*.
- **HolyC files are documents, too.** Right-click a `.HC` or `.HH` file and choose *Edit DolDoc Text*, or *Open With… > DolDoc Page*.
- **The buttons at the bottom right of the page** change its size and play its song. Ctrl and the mouse wheel change the size, too.

A command stands between two dollar signs. The ones you need most:

| Command | What it does |
| --- | --- |
| `$WW,1$` | wraps long lines. Put it at the top |
| `$FG,RED$text$FG$` | colored text. `$BG,…$` colors the background |
| `$UL,1$text$UL,0$` | underlined. `$IV,…$` is inverted, `$BK,…$` blinks |
| `$TX+CX,"text"$` | centered |
| `$LK,"text",A="FI:Other.DD"$` | a link to another document |
| `$TR,"heading"$` | a tree. Put `$ID,2$` in front of what belongs in it, and `$ID,-2$` behind it |
| `$SP,"",BI=1$` | shows sprite 1 of the document |
| `$SO,"",A="5qCDEFG"$` | a song |
| `$$` | a dollar sign |

The sprites themselves are at the end of the text, folded away under *Pictures*.

## On a real TempleOS

TempleOS has no USB driver, so it can't read a stick with your documents on it. If you start it from a stick made with [TempleOS on metal](https://github.com/AlexKeil777/TempleOS-on-metal), right-click a document and choose *Put on My TempleOS Stick…*. That makes a new image for the stick, with the document in `/Home`. The image you start from stays as it is.

## Good to know

- A link like `FI:::/Doc/Welcome.DD` leads to a file of TempleOS. It works if that file is in a folder around your document. [Here are all of them](https://github.com/AlexKeil777/TempleOS-on-metal/tree/main/TempleOS%20original/TempleOS).
- Buttons, macros and forms belong to HolyC programs. They are drawn, but they do nothing here.
- TempleOS has 16 colors and no letters beyond the old PC character set. Curly quotes and long dashes become plain ones when you save. What TempleOS has no character for is underlined, and the document can't be saved with it.
- In TempleOS, a file whose name ends in `.Z` is compressed. Save it without the `.Z` there to open it here.
- The page is 78 columns wide, like a TempleOS window that fills the screen.

## Credits

TempleOS, DolDoc, the font and the drawing code are the work of Terry A. Davis (1969–2018), who gave them to the public domain. So is this extension.
