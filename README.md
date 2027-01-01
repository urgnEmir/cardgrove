# Cardgrove

See your [Obsidian](https://obsidian.md) notes as cards you can read, with their links in color, and lay them out on boards.

![A board in the Corkboard theme: one note in the middle, its linked notes in colored groups around it, with sticky notes, arrows and a red circle](docs/board.webp)

The graph tells you that two notes are linked. Cardgrove tells you **how**: every property that holds a link is a type of link, with a name and a color of its own. It was made for two things, studying how topics build on each other and writing worlds and characters, and it works in any vault that has links.

## What it does

### Links around a note

The open note stands in the middle, in full. Around it are the notes it is linked to, grouped by the type of the link. Click a card to bring it to the middle, double-click to open the note.

![The note Flip-flop in the Blueprint theme, with its parent above and its prerequisites and related notes at the sides](docs/links.webp)

### Branches, folders and paths

Show everything below a note as a tree, or follow one type of link, such as all the prerequisites of a topic. Show a whole folder. Or find the shortest way from one note to another.

![Nine notes below Digital design as a tree, with their prerequisites as red arrows](docs/branch.webp)

### Boards

- Put several notes side by side and drag cards and groups where you want them.
- Add sticky notes with Markdown, tasks and links. They stick to the card they touch.
- Draw with a pen, a highlighter and arrows. Both ends of an arrow stay attached.
- A board saves itself from the first change on. `Ctrl+Z` goes back.

### Writing from the board

- Drag the dot on the edge of a card onto another card and choose the type of the link. It is written into the properties of the note.
- Drag it onto an empty spot to make a new note that is already linked.
- Select several cards with `Shift+click` to link or tag them all at once.

### Recall mode

Cards show only their title until you open them. Mark what you knew and what you missed, then repeat only what you missed.

### Twelve themes

![The same board in the themes Glass, Codex, Blueprint, Minimal, Native, Grove, Astral, Parchment, Terminal, Corkboard, Brutalist and Neon noir](docs/themes.webp)

Each board can have its own. There are three card sizes, and you choose the color and line of every link type.

## Getting started

1. In Obsidian, open **Settings → Community plugins → Browse**, search for **Cardgrove**, install and enable it.
2. Open a note that has links.
3. Run **Cardgrove: Show links of current note** from the command palette.

To install it by hand, put `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/urgnEmir/cardgrove/releases/latest) into `.obsidian/plugins/cardgrove/` in your vault.

### How a link gets its type

The name of the property is the type. Nothing has to be set up first.

```yaml
---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Latch]]"
related:
  - "[[Counter]]"
summary: Edge-triggered single-bit memory cell
---
```

Trees are built from `parent`, and small cards show the `summary`. You can choose other properties for both in the settings. Links in the text of a note are shown as `link`.

### Keys

Cardgrove sets no hotkeys. These five go well together, if they are free in your **Settings → Hotkeys**:

| Command | Suggestion |
| --- | --- |
| Show links of current note | `Alt+G` |
| Show branch of current note | `Alt+B` |
| Show all notes in this folder | `Alt+A` |
| Add another note to the board | `Alt+N` |
| Pin or unpin the board | `Alt+P` |

While a board is in front:

| Key | What it does |
| --- | --- |
| `Alt+←`, `Alt+→` | go back and forward |
| `Ctrl+Z`, `Ctrl+Shift+Z` | undo and redo |
| `Ctrl+F` | find a card |
| `0`, `+`, `-` | fit, zoom in, zoom out |
| `D` | draw, with `P` pen, `H` highlighter, `A` arrow, `E` eraser |
| `Alt+Z` | zen mode: only the cards |
| `Alt+V` | viewer mode: nothing can be changed |
| `Alt+D` | background pattern on and off |

On a Mac, use `Cmd` instead of `Ctrl`.

## A board inside a note

Save a board and copy it as a block from the list of boards, or write one by hand:

````markdown
```cardgrove
note: [[Finite state machine]]
by: prerequisite
theme: parchment
```
````

![A note with a live board between its text: what a state machine is built on, as a tree](docs/note.webp)

| Line | What it does |
| --- | --- |
| `board` | a saved board, by its name |
| `note` or `notes` | the notes to show; without it, the note the block is in |
| `by` | a tree along one type of link; `<-prerequisite` follows it backwards |
| `folder` | all notes of a folder |
| `to` | the shortest path from `note` to this one |
| `tags`, `hide` | show only notes with these tags, hide these link types |
| `theme`, `background`, `size`, `height` | how it looks |

## Works with

None of these is needed, but Cardgrove knows them:

- **Excalidraw**: drawings are shown as drawings.
- **Metadata Menu** and **Fileclass**: a note stands below its class and wears the icon of the class.
- **Atlas VTT**: statblocks are drawn on the cards.

## Your notes and your data

- A note is changed only when you ask for it: by linking, by editing properties or tags, or by making a new note from the board. Everything else in the note stays as it is.
- Boards, sticky notes and drawings are kept in the plugin's `data.json`, not in your notes. If you sync your vault, what two computers changed on boards is brought together, card by card.
- No account, no payment, no ads, no telemetry. Cardgrove sends nothing anywhere. When you export a board as a picture, the images on its cards are read once more, and that includes images your notes load from the web.

## Good to know

- Desktop only, from Obsidian 1.7.2 on.
- So far it has been tested on Linux. Nothing in it is made for one system only, but if something is off on Windows or macOS, please [open an issue](https://github.com/urgnEmir/cardgrove/issues).
- Trees and folders start with the first 300 notes. **Show all** brings the rest.

## Development

You need a current version of Node.js (24 or newer).

```bash
npm install
npm run build      # checks the types and writes main.js
npm test           # unit tests
npm run test:live  # drives hidden copies of Obsidian with mouse and keyboard; needs Linux and an installed Obsidian
```

The pictures above come from [`test/vault`](test/vault), a small vault with invented notes. To try things out, open it as a vault and put the plugin into it; its note `Start here` tells you what to try.

## License

[MIT](LICENSE)
