import { MarkdownRenderChild, setIcon } from "obsidian";
import { parseBlock, withLook, type Block } from "./block";
import { Board } from "./board";
import type { SavedBoard } from "./boards";
import type CardgrovePlugin from "./main";
import { BACKGROUNDS, DENSITIES, THEMES } from "./main";

// A ```cardgrove block: a live board inside a note.
export class BoardEmbed extends MarkdownRenderChild {
  private block: Block;
  private near = false; // drawn once it comes close to the screen
  private drawn = "";
  private board: Board | null = null;

  constructor(el: HTMLElement, private plugin: CardgrovePlugin, source: string, private sourcePath: string) {
    super(el);
    this.block = parseBlock(source);
  }

  onload() {
    this.containerEl.addClass("ct-embed");
    this.containerEl.style.setProperty("--ct-height", `${this.block.height}px`);
    this.plugin.embeds.add(this);
    const io = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      io.disconnect();
      this.near = true;
      this.sync();
    }, { rootMargin: "200px" });
    io.observe(this.containerEl);
    this.register(() => { io.disconnect(); this.plugin.embeds.delete(this); });
  }

  // Draws again when the block stands for something else than before, such as a saved board that was changed.
  sync() {
    if (!this.near || !this.plugin.notes.size) return;
    const el = this.containerEl;
    // A card can show the very note this block is in, which would never end.
    const found = el.closest(".ct-card") ? "A board, shown when you open the note." : this.find();
    const now = JSON.stringify(found);
    if (now === this.drawn) return;
    this.drawn = now;
    if (this.board) this.removeChild(this.board);
    this.board = null;
    el.empty();
    const problem = typeof found === "string" ? found : this.draw(found);
    el.toggleClass("is-empty", !!problem);
    if (problem) { el.empty(); el.createDiv({ cls: "ct-embed-empty", text: problem }); }
  }

  private find(): SavedBoard | string {
    const b = this.block;
    const { conf, app } = this.plugin;
    if (b.problem) return b.problem;
    const look = { theme: THEMES.find((t) => t === b.look.theme), background: BACKGROUNDS.find((t) => t === b.look.background), density: DENSITIES.find((t) => t === b.look.density) };
    if (b.board) {
      const saved = conf.boards.find((x) => x.name.toLowerCase() === b.board!.toLowerCase());
      return saved ? withLook(saved, look) : `There is no saved board called "${b.board}".`;
    }
    const notes: string[] = [];
    for (const link of b.notes) {
      const file = app.metadataCache.getFirstLinkpathDest(link, this.sourcePath);
      if (!file) return `There is no note called "${link}".`;
      notes.push(file.path);
    }
    // Without a note the block is about the note it is in; a path starts there.
    if (b.mode !== "folder" && notes.length < (b.mode === "path" ? 2 : 1)) notes.unshift(this.sourcePath);
    const name = this.sourcePath.split("/").pop()!.replace(/\.md$/, "");
    return {
      name: `Board in ${name}`, mode: b.mode, notes: b.mode === "folder" ? [] : notes, by: b.by, expanded: [], tags: b.tags, hidden: b.hidden, extra: b.extra,
      folder: b.mode !== "folder" ? "" : b.folder || app.vault.getFileByPath(this.sourcePath)?.parent?.path || "/",
      ...look,
    };
  }

  private draw(saved: SavedBoard): string | null {
    const board = new Board(this.plugin.app, this.plugin, this.containerEl.createDiv(), null);
    const problem = board.prepare(saved);
    if (problem) return problem;
    this.board = this.addChild(board);
    const bar = this.containerEl.createDiv("ct-embed-bar");
    const button = (icon: string, label: string, run: () => unknown) => {
      const b = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.onclick = (e) => { e.stopPropagation(); run(); };
    };
    button("minus", "Zoom out", () => board.zoom(1 / 1.2));
    button("plus", "Zoom in (or Ctrl + wheel)", () => board.zoom(1.2));
    button("maximize", "Fit to view", () => board.fit());
    button("cardgrove", "Open in Cardgrove", async () => (await this.plugin.activate())?.openBoard(saved));
    return null;
  }
}
