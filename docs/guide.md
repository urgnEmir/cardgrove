# Cardgrove guide

Everything that does not fit on the [front page](../README.md).

## Looking at your notes

### Links around a note

The open note stands in the middle, in full. Around it are the notes it is linked to, grouped by the type of the link. Click a card to bring it to the middle, double-click to open the note.

![The note Flip-flop in the Blueprint theme, with its parent above and its prerequisites and related notes at the sides](links.webp)

### Branches, folders and paths

Show everything below a note as a tree, or follow one type of link, such as all the prerequisites of a topic. Show a whole folder. Or find the shortest way from one note to another.

Trees and folders start with the first 300 notes. **Show all** brings the rest.

### Twelve themes

![The same board in the themes Glass, Codex, Blueprint, Minimal, Native, Grove, Astral, Parchment, Terminal, Corkboard, Brutalist and Neon noir](themes.webp)

Each board can have its own. There are three card sizes, and you choose the color and line of every link type.

## Boards

- Put several notes side by side and drag cards and groups where you want them.
- Add sticky notes with Markdown, tasks and links. They stick to the card they touch.
- Draw with a pen, a highlighter and arrows. Both ends of an arrow stay attached.
- A board saves itself from the first change on. `Ctrl+Z` goes back.

## Writing from the board

- Drag the dot on the edge of a card onto another card and choose the type of the link. It is written into the properties of the note.
- Drag it onto an empty spot to make a new note that is already linked.
- Select several cards with `Shift+click` to link or tag them all at once.

## Recall mode

Cards show only their title until you open them. Mark what you knew and what you missed, then repeat only what you missed.

## How a link gets its type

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

## Keys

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

![A note with a live board between its text: what a state machine is built on, as a tree](note.webp)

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

## Several computers

If you sync your vault, what two computers changed on boards is brought together, card by card.

## Installing by hand

Put `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/urgnEmir/cardgrove/releases/latest) into `.obsidian/plugins/cardgrove/` in your vault.

Every release is built and signed on GitHub from the source in this repository.
