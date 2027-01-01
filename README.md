![Cardgrove](docs/logo.svg)

See your [Obsidian](https://obsidian.md) notes as cards you can read, with their links in color, and lay them out on boards.

![A board in the Corkboard theme: one note in the middle, its linked notes in colored groups around it, with sticky notes, arrows and a red circle](docs/board.webp)

The graph tells you that two notes are linked. Cardgrove tells you **how**: every property that holds a link is a type of link, with a name and a color of its own. Study how topics build on each other, write worlds and characters, or use it in any vault that has links.

## What it does

- **Links around a note.** The open note stands in the middle, in full, and its linked notes around it, grouped by type.
- **Trees, folders and paths.** See everything below a note, all prerequisites of a topic, or the shortest way from one note to another.
- **Boards.** Drag cards where you want them, add sticky notes, draw with a pen and arrows. A board saves itself.
- **Writing.** Drag a line from one card to another, and the link is written into your note.
- **Recall mode.** Cards show only their titles, and you repeat only what you missed.
- **Live boards inside your notes**, and [twelve themes](docs/themes.webp).

![Nine notes below Digital design as a tree, with their prerequisites as red arrows](docs/branch.webp)

## Getting started

1. In Obsidian, open **Settings → Community plugins → Browse**, search for **Cardgrove**, install and enable it.
2. Open a note that has links.
3. Run **Cardgrove: Show links of current note** from the command palette.

The name of a property is the type of its links. Nothing has to be set up first:

```yaml
parent: "[[Sequential circuits]]"
prerequisite: "[[Latch]]"
```

Everything else is in the **[guide](docs/guide.md)**: keys, link types, boards inside notes and the plugins Cardgrove knows.

## Your notes and your data

- A note is changed only when you ask for it: by linking, by editing properties or tags, or by making a new note from the board. Everything else in the note stays as it is.
- Boards, sticky notes and drawings are kept in the plugin's `data.json`, not in your notes.
- To know what is linked to what, Cardgrove reads the names, properties and links of all notes in the vault. It puts something on the clipboard only when you copy a board, and never reads from it.
- No account, no payment, no ads, no telemetry. Cardgrove sends nothing anywhere. When you export a board as a picture, the images on its cards are read once more, and that includes images your notes load from the web.

Desktop only, from Obsidian 1.7.2 on. So far it has been tested on Linux. If something is off on Windows or macOS, please [open an issue](https://github.com/urgnEmir/cardgrove/issues).

[Build and test it](CONTRIBUTING.md) · [MIT license](LICENSE)
