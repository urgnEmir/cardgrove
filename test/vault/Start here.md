# Start here

This small vault is built for testing and exploring **Cardgrove**. It contains digital logic study notes (`Logic/`), an invented coastal setting (`Story/`), two class notes (`_classes/`), and embedded boards in `Boards in a note`.

Open `Logic/Flip-flop` and run **Cardgrove: Show links of current note** from the command palette to begin.

## Seven behaviours to check first

1. **Pop-out window**: move the Cardgrove tab to a pop-out window.
   - Dragging a card (such as `Register`) moves it and saves its new place.
   - Dragging the dot on `Setup time` onto `Latch` opens the link menu, writes the chosen link, and leaves no dashed drag line behind.
   - Double-clicking an empty spot and typing `read` writes `read` in the sticky note and does not switch on drawing mode.
2. **Pinned Markdown tab**: open `Digital design` in the only Markdown tab and pin it, then double-click `Latch` on the board. The pinned tab keeps `Digital design` and `Latch` opens in a new tab. When no tab is pinned, double-clicking reuses the existing Markdown tab.
3. **External `data.json` edits**: with a saved board open that has a sticky note, edit `.obsidian/plugins/cardgrove/data.json` from outside Obsidian to add another saved board and change the sticky's text. The new board appears, the open board updates its sticky text, and both survive the next save.
4. **`Ctrl+Enter` in a sticky note**: double-click an empty spot, type a line, and press `Ctrl+Enter`. The sticky note saves and closes its text field.
5. **Class cards without a tag**: show `_classes/Wanderer` and `_classes/Keeper` on a board. `Wanderer` has only `fields: []`, so its card names no tag and explains that notes join through their `fileClass` property (notice `Edda Moss` has `#wanderer` and does *not* join it, whereas `Hollis Oakhart` and `Jory Pike` do). `Keeper` still names `#keeper`.
6. **Readable contrast in every theme**: check group tabs and link labels for `link`, `parent`, `related`, and `prerequisite` across all 12 Cardgrove themes, in both dark and light Obsidian modes. Every label should stay legible (contrast ratio at least 4.5).
7. **`Alt+Left` and `Alt+Right`**: with the cursor in a Markdown editor, `Alt+Left` reaches the editor instead of being swallowed. With the board in front, `Alt+Left` and `Alt+Right` step back and forward through board history. While typing in a sticky note, those keys are left alone.

## More things to try

- **Link & undo**: drag the dot on `Setup time` (which has no frontmatter properties) onto `Latch`, pick `prerequisite`, and press `Ctrl+Z`. The file returns to its exact original bytes.
- **Auto-saving a board**: drag any card on an unsaved board; Cardgrove saves it as *Untitled board 1*.
- **Sticky notes & groups**: double-click an empty spot, type text containing `d`, `p`, `h`, `a`, `e`, and press `Esc` to keep it. Add a task (`- [ ] check timing`) and tick its checkbox. Drag from a sticky's side dot to a card to attach an arrow. Shift-select two stickies, click **Group**, and drag the group tab to move both together.
- **Drawing mode**: press `D`, draw with the pen (`P`), erase with the eraser (`E`), and leave with `Esc`.
- **Recall mode**: open Recall mode from the `…` menu and step through cards using arrow keys, `Space` to reveal, `1` (missed), and `2` (known).
- **Shared neighbours & clear placement**: add `Counter` to the `Flip-flop` board and click the **in common** button to highlight `Sequential circuits`. Move a card aside and add another note — the new group lands clear of existing cards.
- **Rich cards & classes**: open `Story/Tamsin Vale` and switch Card size to **Rich** to see `level` and `role` badges alongside the `Keeper` flame icon.
- **Export & embeds**: run **Save the board as a picture** to write a PNG into the vault, and open `Boards in a note` in Reading view to see both `cardgrove` code blocks draw live boards.
