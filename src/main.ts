import { addIcon, App, type Events, Notice, Plugin, PluginSettingTab, Setting, SliderComponent, TFile, TFolder, debounce, getAllTags, getLinkpath, normalizePath, parseYaml, setIcon } from "obsidian";
import { buildEdges, changedKeys, classFolders, classTags, classesOf, indexEdges, mainClass, type Edge, type GraphIndex, type NoteInfo } from "./graph";
import { addLinkTo, changeLinkKey, changeTagsIn, linkpathOf, removeLinkFrom, setFieldIn, setSummaryIn, type Field } from "./write";
import { boardChanges, changeLabel, movedPath, renameInBoards, same, withFields, type SavedBoard } from "./boards";
import { isOlder, readBoards, Versions, type Seen } from "./sync";
import { UndoStack, applyFields, changedFields, matchesSide, type FieldChange, type UndoEntry } from "./history";
import { BUILTIN_COLORS, classColor, isArrowed, isDashed, typeColor, type EdgeStyle } from "./colors";
import type { Density } from "./layout";
import { MINIMAPS, type MinimapMode } from "./minimap";
import { badgesOf, imageOf } from "./text";
import { CardgroveView, VIEW_TYPE } from "./view";
import { resolveHex, type Board } from "./board";
import { BoardEmbed } from "./embed";
import { STAG } from "./icon";

export const THEMES = ["glass", "codex", "blueprint", "minimal", "native", "grove", "astral", "parchment", "terminal", "corkboard", "brutalist", "neon noir"] as const;
export type ThemeName = (typeof THEMES)[number];
export const BACKGROUNDS = ["dots", "grid", "none"] as const;
export const DENSITIES = ["compact", "normal", "rich"] as const satisfies readonly Density[];

export const PAPER_LOOKS = { theme: "Match theme", paper: "Paper" } as const; // how sticky notes look

export interface CardNote extends NoteInfo { summary?: string; badges: string[]; image?: string; cls?: string }

export interface Settings {
  colors: Record<string, string>;
  hidden: string[];
  parentKey: string;
  summaryKey: string;
  excerptChars: number;
  foldAt: number;
  theme: ThemeName;
  background: (typeof BACKGROUNDS)[number];
  pattern: "dots" | "grid"; // the last background that was not "none"
  density: Density;
  papers: keyof typeof PAPER_LOOKS;
  minimap: MinimapMode;
  badgeKeys: string[];
  edgeStyles: Record<string, EdgeStyle>;
  boards: SavedBoard[];
  seen: Seen; // the saves these boards come from, on every computer
  typeOrder: string[]; // link types as they were first seen, which decides their automatic colors
}

const DEFAULTS: Settings = { colors: {}, hidden: [], parentKey: "parent", summaryKey: "summary", excerptChars: 220, foldAt: 4, theme: "glass", background: "dots", pattern: "dots", density: "normal", papers: "theme", minimap: "auto", badgeKeys: ["level", "role"], edgeStyles: {}, boards: [], seen: {}, typeOrder: [] };

export interface NewNote {
  text?: string; // what the note says, from a sticky note
  name: string;
  folder: string;
  from: string; // the note the link was dragged from
  type: string;
  inNew: boolean; // the new note holds the link, instead of the note it was dragged from
  cls: string; // path of a class note, or ""
  summary: string;
}

// What was changed in the properties of one note; the rest is not written.
export interface NoteEdit { summary?: string; addTags: string[]; removeTags: string[]; fields: Field[] }

type Outcome = Record<"added" | "already" | "failed", string[]>;

// What one write did to one note, for undo.
type NoteChange = FieldChange & { path: string };

const noteName = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

export const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

const toList = (v: unknown): string[] => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]).map(String);

export default class CardgrovePlugin extends Plugin {
  conf!: Settings;
  private versions!: Versions;
  private saving: Promise<void> | null = null;
  graph: GraphIndex = { out: new Map(), in: new Map() };
  notes = new Map<string, CardNote>();
  classes = new Map<string, { icon: string; color: string; tag: string | null }>(); // class note path -> how its notes are marked
  types: string[] = []; // every link type in the vault, for the menu and settings
  classDir = "_classes/";
  boards = new Set<Board>(); // every board on screen, in tabs and in notes
  embeds = new Set<BoardEmbed>();
  private prints = new Map<string, string>(); // what each note contributes to a board, to see which ones changed
  private classPrint = "";
  private edited = new Set<string>(); // notes whose text changed since the last update
  classAlias = "fileClass";
  history = new UndoStack(); // what the boards wrote to notes, for Ctrl+Z
  managed = new Set<string>(); // property names that Metadata Menu or Fileclass classes define

  async onload() {
    addIcon("cardgrove", STAG);
    const data = await this.read();
    if (!data) await this.keepUnreadable();
    this.conf = data ?? structuredClone(DEFAULTS);
    this.versions = new Versions(this.conf.boards);
    this.registerView(VIEW_TYPE, (leaf) => new CardgroveView(leaf, this));
    this.registerMarkdownCodeBlockProcessor("cardgrove", (source, el, ctx) => ctx.addChild(new BoardEmbed(el, this, source, ctx.sourcePath)));
    this.registerHoverLinkSource(VIEW_TYPE, { display: "Cardgrove", defaultMod: true });
    this.addRibbonIcon("cardgrove", "Open Cardgrove", () => this.activate());
    this.addCommand({ id: "open", name: "Open", callback: () => this.activate() });
    const showActive = (mode: "focus" | "branch") => async () => {
      // On a board "current" is the note in its middle. Links that are already shown lead back to the open note instead.
      const board = this.app.workspace.getActiveViewOfType(CardgroveView)?.board;
      if (board?.main && board.mode !== "folder" && board.mode !== mode) { board.show(board.main, mode); return; }
      const f = this.app.workspace.getActiveFile();
      (await this.activate())?.show(f?.path ?? board?.main ?? null, mode);
    };
    this.addCommand({ id: "show-links", name: "Show links of current note", callback: showActive("focus") });
    this.addCommand({ id: "show-branch", name: "Show branch of current note", callback: showActive("branch") });
    this.addCommand({
      id: "show-folder",
      name: "Show all notes in this folder",
      callback: async () => {
        const folder = this.app.workspace.getActiveFile()?.parent?.path ?? "/";
        const view = await this.activate();
        // The top folder is the whole vault, which is rarely what a note there is about.
        if (folder === "/") view?.pickFolder();
        else view?.showFolder(folder);
      },
    });
    this.addCommand({ id: "add-note", name: "Add another note to the board", callback: async () => (await this.activate())?.pickNote() });
    this.addCommand({ id: "choose-folder", name: "Choose a folder", callback: async () => (await this.activate())?.pickFolder() });
    this.addCommand({ id: "find-path", name: "Find path from current note to another", callback: async () => {
      const f = this.app.workspace.getActiveFile(); // read before the board takes the focus
      const view = await this.activate();
      const from = f?.path ?? view?.main;
      if (from) view?.findPath(from);
    } });
    this.addCommand({ id: "recall", name: "Start or stop recall mode", callback: async () => (await this.activate())?.toggleRecall() });
    this.addCommand({ id: "copy-block", name: "Copy the board as a block for a note", callback: async () => {
      const text = (await this.activate())?.asBlock();
      if (!text) { new Notice("There is nothing on the board to copy."); return; }
      await navigator.clipboard.writeText(text);
      new Notice("Copied. Paste it into a note.");
    } });
    this.addCommand({ id: "copy-picture", name: "Copy the board as a picture", callback: async () => (await this.activate())?.picture("clipboard") });
    this.addCommand({ id: "save-picture", name: "Save the board as a picture", callback: async () => (await this.activate())?.picture("file") });
    this.addCommand({ id: "boards", name: "Save or open a board", callback: async () => (await this.activate())?.openBoards() });
    this.addCommand({ id: "find-card", name: "Find card on board", callback: async () => (await this.activate())?.openFind() });
    const step = (by: -1 | 1) => (checking: boolean) => {
      const view = this.app.workspace.getActiveViewOfType(CardgroveView)?.board ?? this.tabs()[0];
      if (!view?.canGo(by)) return false;
      if (!checking) view.go(by);
      return true;
    };
    this.addCommand({ id: "go-back", name: "Go back", checkCallback: step(-1) });
    this.addCommand({ id: "go-forward", name: "Go forward", checkCallback: step(1) });
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (file instanceof TFolder) menu.addItem((i) => i.setTitle("Show folder in Cardgrove").setIcon("folder-tree").onClick(async () => (await this.activate())?.showFolder(file.path)));
      else if (file instanceof TFile && file.extension === "md") menu.addItem((i) => i.setTitle("Add to Cardgrove").setIcon("cardgrove").onClick(async () => (await this.activate())?.add(file.path)));
    }));
    this.addCommand({
      id: "toggle-pin",
      name: "Pin or unpin the board",
      callback: async () => (await this.activate())?.togglePin(),
    });
    // No command comes with keys: which ones are free, each person knows best. Obsidian also takes a command's keys away from every other view,
    // even while the command is not available. So the board listens for Alt+Z, Alt+V, Alt+D and Alt with an arrow itself.
    const inFront = (run: (board: Board) => void) => (checking: boolean) => {
      const board = this.app.workspace.getActiveViewOfType(CardgroveView)?.board;
      if (board && !checking) run(board);
      return !!board;
    };
    this.addCommand({ id: "zen", name: "Toggle zen mode", checkCallback: inFront((b) => void b.toggleZen()) });
    this.addCommand({ id: "viewer", name: "Toggle viewer mode (read only)", checkCallback: inFront((b) => void b.toggleViewer()) });
    this.addCommand({ id: "background", name: "Toggle background pattern", checkCallback: inFront((b) => void b.togglePattern()) });
    this.addSettingTab(new CardgroveSettings(this.app, this));

    const rebuild = debounce(() => this.update(), 300, true);
    this.registerEvent(this.app.metadataCache.on("resolved", rebuild));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => { this.edited.add(file.path); rebuild(); }));
    // Both plugins send these after their settings change. The names are theirs, so Obsidian's types do not know them.
    this.registerEvent((this.app.workspace as Events).on("fileclass:indexed", rebuild));
    this.registerEvent((this.app.metadataCache as Events).on("metadata-menu:indexed", rebuild));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      for (const e of this.history.all()) {
        for (const f of e.files ?? []) f.path = movedPath(f.path, oldPath, file.path, file instanceof TFolder);
        if (e.boards) e.boards = renameInBoards(e.boards, oldPath, file.path, file instanceof TFolder) as typeof e.boards;
      }
      for (const view of this.boards) view.handleRename(oldPath, file.path, file instanceof TFolder);
      const boards = renameInBoards(this.conf.boards, oldPath, file.path, file instanceof TFolder);
      if (JSON.stringify(boards) !== JSON.stringify(this.conf.boards)) { this.conf.boards = boards; void this.store(); }
      rebuild();
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      for (const view of this.boards) view.handleDelete(file.path);
      rebuild();
    }));
    this.app.workspace.onLayoutReady(() => { this.rebuild(); this.refreshViews(); });
  }

  // A data.json that is there but cannot be read, for example after a crash in the middle of a save. The next save would replace it, with every board in it.
  private async keepUnreadable() {
    const { adapter } = this.app.vault, dir = this.manifest.dir!;
    const text = (await adapter.exists(`${dir}/data.json`)) ? await adapter.read(`${dir}/data.json`) : "";
    if (!text.trim()) return;
    const kept = `${dir}/data-unreadable-${Date.now()}.json`;
    await adapter.write(kept, text);
    new Notice(`Cardgrove could not read its settings and saved boards, so it starts without them. The file is kept as ${kept}`, 0);
  }

  // What data.json holds, or null when it is missing or nothing of ours.
  private async read(): Promise<Settings | null> {
    const data = (await this.loadData()) as Partial<Settings> | null;
    if (!data || typeof data !== "object" || Array.isArray(data) || ("boards" in data && !Array.isArray(data.boards))) return null;
    return { ...structuredClone(DEFAULTS), ...data, ...readBoards(data) };
  }

  // Every save goes through here, and what changes while one is on its way goes along with it. There is no time for that
  // while the plugin is being turned off: when it is turned on again right away, it reads the file at once.
  store(): Promise<void> {
    this.versions.mark(this.conf);
    return this._loaded ? (this.saving ??= this.writeData()) : this.saveData(this.conf);
  }

  // A file that came a moment ago, which Obsidian has not told of yet, is taken in first, or this would wipe it out.
  private async writeData() {
    try {
      const file = await this.app.vault.adapter.stat(`${this.manifest.dir}/data.json`);
      if (file && file.mtime > (this._lastDataModifiedTime ?? 0)) await this.takeIn();
    } catch (e) { console.error("Cardgrove:", e); } // whatever came, what was changed here is saved
    this.saving = null;
    await this.saveData(this.conf);
  }

  // Something else wrote data.json, such as a sync from another computer.
  async onExternalSettingsChange() { if (await this.takeIn()) await this.store(); }

  // Brings together what is in data.json and what is here. True when that is more than the file holds.
  // shortcut: only boards are merged, of the general settings those in the file count; merge them as well when someone misses one.
  private async takeIn(): Promise<boolean> {
    let theirs = await this.read();
    for (let i = 0; !theirs && i < 5; i++) { await sleep(100); theirs = await this.read(); } // it can be half written, and Obsidian does not tell when the rest is there
    if (!theirs) return false;
    const { conf } = this;
    if (isOlder(theirs, conf)) {
      const back = (this._lastDataModifiedTime ?? 0) > (conf.seen[this.versions.run] ?? 0) + 2000; // some disks round the time up
      if (back) this.offerOlder(theirs);
      return back; // otherwise it is an own save, and the next one is on its way
    }
    const had = conf.boards, known = this.versions.meet(conf, theirs);
    this.use({ ...theirs, ...known, typeOrder: [...new Set([...theirs.typeOrder, ...conf.typeOrder])] });
    for (const b of known.boards) if (![...had, ...theirs.boards].some((x) => x.id === b.id)) new Notice(`Two computers changed the same board, and both versions stay. The one from this computer is now called "${b.name}".`, 0);
    return !same(known.boards, theirs.boards);
  }

  // Put back by hand from a backup, or by a sync that does not know better. Only a person can tell.
  private offerOlder(older: Settings) {
    new Notice(createFragment((f) => {
      f.createDiv({ text: "An older version of Cardgrove's settings and boards took the place of the newest one. It was not used." });
      f.createEl("button", { text: "Use the older one" }).onclick = () => { this.use({ ...older, seen: this.conf.seen }); void this.store(); };
    }), 0);
  }

  // Puts these settings and boards in place of the ones before, and shows what is different.
  private use(next: Settings) {
    const { conf } = this, had = conf.boards, rest = ({ boards: _, seen: __, ...s }: Settings) => s, restyled = !same(rest(next), rest(conf));
    Object.assign(conf, next); // the same object, as an open settings tab holds on to it
    this.renameBoards(new Map(had.flatMap((b) => conf.boards.filter((x) => x.id === b.id && x.name !== b.name).map((x) => [b.name, x]))));
    if (restyled) { this.rebuild(); this.refreshViews(); } else this.syncEmbeds();
    for (const view of this.boards) { const b = conf.boards.find((x) => view.shows(x.name)); if (b) view.adopt(b); }
  }

  rebuild() {
    const { metadataCache, vault } = this.app;
    // Settings of Fileclass or of Metadata Menu, which it follows up; they share their names. The usual defaults without either.
    const plugins = this.app.plugins?.plugins;
    const menus = [plugins?.fileclass?.settings, plugins?.["metadata-menu"]?.settings];
    const mm = menus.find((s) => s?.classFilesPath) ?? menus.find(Boolean); // one may be installed but not set up
    const classDir = (this.classDir = String(mm?.classFilesPath || "_classes/").replace(/\/?$/, "/"));
    const fcAlias = (this.classAlias = String(mm?.fileClassAlias || "fileClass"));
    const byTag = new Map<string, string>();
    const byName = new Map<string, string>();
    const byFolder: [string, string][] = [];
    const extended = new Map<string, string>();
    this.managed.clear();
    this.classes.clear();
    const files = vault.getMarkdownFiles();
    // Oldest first, so a new class takes the next color and the others keep theirs.
    files.filter((f) => f.path.startsWith(classDir)).sort((a, b) => a.stat.ctime - b.stat.ctime || a.path.localeCompare(b.path))
      .forEach((f, i) => {
        const fm = metadataCache.getFileCache(f)?.frontmatter;
        // The tag that brings a note into the class; without a usable one the fileClass property does it.
        this.classes.set(f.path, { icon: String(fm?.icon ?? ""), color: classColor(i), tag: classTags(fm, f.basename)[0] ?? null });
      });
    for (const f of files) {
      if (!f.path.startsWith(classDir)) continue;
      const fm = metadataCache.getFileCache(f)?.frontmatter;
      const name = f.basename.toLowerCase();
      byName.set(name, f.path);
      for (const field of (Array.isArray(fm?.fields) ? fm.fields : []) as ({ name?: unknown } | null)[]) if (field?.name) this.managed.add(String(field.name));
      for (const t of classTags(fm, name)) byTag.set(t, f.path);
      for (const dir of classFolders(fm)) byFolder.push([dir, f.path]);
    }

    for (const f of files) {
      const base: unknown = this.classes.has(f.path) && metadataCache.getFileCache(f)?.frontmatter?.extends;
      const path = base ? byName.get(String(base).toLowerCase()) : undefined;
      if (path) extended.set(f.path, path);
    }

    // Only notes become cards; links to images, PDFs and other files are left out.
    const resolve = (link: string, from: string) => {
      const dest = metadataCache.getFirstLinkpathDest(getLinkpath(link), from);
      return dest?.extension === "md" ? dest.path : undefined;
    };
    this.notes.clear();
    for (const f of files) {
      const c = metadataCache.getFileCache(f);
      const fm = c?.frontmatter;
      const info: CardNote = {
        path: f.path,
        tags: (c ? getAllTags(c) ?? [] : []).map((t) => t.slice(1).toLowerCase()),
        fmLinks: (c?.frontmatterLinks ?? []).flatMap((l) => {
          const target = resolve(l.link, f.path);
          return target ? [{ key: l.key.replace(/\.\d+$/, ""), target }] : [];
        }),
        bodyLinks: (c?.links ?? []).flatMap((l) => resolve(l.link, f.path) ?? []),
        fileClass: toList(fm?.[fcAlias]),
        extendsClass: f.path.startsWith(classDir) && fm?.extends ? String(fm.extends) : undefined,
        summary: typeof fm?.[this.conf.summaryKey] === "string" ? (fm[this.conf.summaryKey] as string) : undefined,
        badges: badgesOf(fm, this.conf.badgeKeys),
        image: imageOf(fm),
      };
      info.cls = this.classes.has(f.path) ? f.path : mainClass(classesOf(info, { byTag, byName, byFolder }), extended);
      this.notes.set(f.path, info);
    }
    const edges = buildEdges([...this.notes.values()], this.conf.parentKey, { byTag, byName, byFolder });
    this.graph = indexEdges(edges);
    this.prints = new Map([...this.notes].map(([p, n]) => [p, JSON.stringify(n)]));
    this.classPrint = JSON.stringify([[...this.classes], [...byTag], byFolder]);
    this.types = [...new Set(["parent", "prerequisite", "related", ...edges.map((e) => e.type)])].sort((a, b) => {
      const pin = ["parent", "prerequisite", "related"];
      const ia = pin.indexOf(a), ib = pin.indexOf(b);
      return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib) || a.localeCompare(b);
    });
    const fresh = this.types.filter((t) => !Object.hasOwn(BUILTIN_COLORS, t) && !this.conf.typeOrder.includes(t));
    // Saved along with the next change a person makes. A computer nobody uses must not write: its file would be the newest, with older boards.
    if (fresh.length) this.conf.typeOrder = [...this.conf.typeOrder, ...fresh];
  }

  // After a change in the vault: every board redraws only as much as the change asks for.
  private update() {
    const { prints, classPrint, graph, edited } = this;
    this.edited = new Set();
    this.rebuild();
    const changed = changedKeys(prints, this.prints);
    for (const view of this.boards) {
      if (classPrint !== this.classPrint) view.render(false);
      else view.update(changed, edited, [graph, this.graph]);
    }
    this.syncEmbeds();
  }

  refreshViews() {
    for (const view of this.boards) view.render(false);
    this.syncEmbeds();
  }

  syncEmbeds() { for (const e of this.embeds) e.sync(); }

  // ---- saved boards ----

  // Writes a changed board, and shows it wherever else it is open. `from` is the tab it was changed in.
  storeBoard(board: SavedBoard, from?: Board) {
    this.conf.boards = this.conf.boards.map((b) => (b.name === board.name ? board : b));
    void this.store();
    this.syncEmbeds();
    for (const view of this.boards) if (view !== from) view.adopt(board);
  }

  // The same for what a tab saves by itself, with a step for Ctrl+Z.
  recordBoard(before: SavedBoard, after: SavedBoard, from: Board) {
    this.storeBoard(after, from);
    const fields = boardChanges(before, after), label = changeLabel(fields, after.name);
    if (!label) return;
    const entry: UndoEntry = { label, boards: [before, after], undo: () => back(0), redo: () => back(1) };
    const back = (side: 0 | 1) => {
      const to = entry.boards![side], from = entry.boards![side ? 0 : 1], now = this.conf.boards.find((b) => b.name === to.name);
      if (!now) { new Notice(`There is no board called "${to.name}" any more.`); return false; }
      // Opening and folding a group is no step of its own, so it does not count.
      if (boardChanges(now, from).some((k) => k !== "expanded" && fields.includes(k))) { new Notice(`"${to.name}" was changed somewhere else since, so nothing was changed.`); return false; }
      this.storeBoard(withFields(now, to, fields));
      return true;
    };
    this.history.push(entry);
  }

  // Boards with another name or look, by the name they had. All at once, as one can have got the name of another.
  renameBoards(to: Map<string, SavedBoard>) {
    for (const view of this.boards) view.boardsEdited(to);
    for (const e of this.history.all()) if (e.boards) e.boards = e.boards.map((b) => ({ ...b, name: to.get(b.name)?.name ?? b.name })) as typeof e.boards;
  }

  // Tabs that were never shown since startup hold a placeholder instead of the real view.
  private tabs(): Board[] {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v): v is CardgroveView => v instanceof CardgroveView).map((v) => v.board);
  }

  color(type: string) { return typeColor(type, this.conf.colors, this.conf.typeOrder); }
  dashed(type: string) { return isDashed(type, this.conf.edgeStyles); }
  arrowed(type: string) { return isArrowed(type, this.conf.edgeStyles); }

  async activate(): Promise<Board | null> {
    const ws = this.app.workspace;
    let leaf = ws.getActiveViewOfType(CardgroveView)?.leaf ?? ws.getLeavesOfType(VIEW_TYPE)[0]; // with several boards open, the one in front
    if (!leaf) {
      leaf = ws.getLeaf("split", "vertical");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await ws.revealLeaf(leaf);
    return leaf.view instanceof CardgroveView ? leaf.view.board : null;
  }

  keyFor(type: string) { return type === "parent" ? this.conf.parentKey : type; }

  // Writes "[[target]]" under `key` in the source note's properties. Other properties stay as they are.
  async addLink(src: string, type: string, target: string, undoable = true) {
    const [from, to] = [src, target].map((p) => this.app.vault.getFileByPath(p)?.basename);
    const log: NoteChange[] = [];
    const done = await this.writeLink(src, type, target, log);
    if (undoable) this.remember(`Add ${type} link`, log);
    new Notice(done === "added" ? `Added ${to} to ${this.keyFor(type)} in ${from}.`
      : done === "already" ? `${to} is already a ${type} of ${from}.`
      : `Could not write to ${from ?? src}. Check the properties at the top of the note.`);
  }

  // The same link in several notes, one after the other, with one message at the end.
  async addLinks(sources: string[], type: string, target: string) {
    const got: Outcome = { added: [], already: [], failed: [] };
    const log: NoteChange[] = [];
    for (const src of sources) if (src !== target) got[await this.writeLink(src, type, target, log)].push(src);
    this.remember(`Link ${sources.length} notes as ${type}`, log);
    this.report(`Added ${target.split("/").pop()!.replace(/\.md$/, "")} to ${this.keyFor(type)} in`, got);
  }

  private async writeLink(src: string, type: string, target: string, log: NoteChange[]): Promise<"added" | "already" | "failed"> {
    const tfile = this.app.vault.getFileByPath(target);
    if (!this.app.vault.getFileByPath(src) || !tfile) return "failed";
    if ((this.graph.out.get(src) ?? []).some((e) => e.to === target && e.type === type && e.source === "frontmatter")) return "already";
    const link = `[[${this.app.metadataCache.fileToLinktext(tfile, src, true)}]]`;
    let added = false;
    const ok = await this.write(src, (fm) => { added = addLinkTo(fm, this.keyFor(type), link, this.sameAs(target, src)); }, log);
    return !ok ? "failed" : added ? "added" : "already";
  }

  // Changes the properties of one note, and notes in `log` what changed. False when the note is gone or its properties cannot be read.
  private async write(path: string, change: (fm: Record<string, unknown>) => void, log?: NoteChange[]): Promise<boolean> {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return false;
    try {
      await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        const before = structuredClone(fm);
        change(fm);
        const c = changedFields(before, fm);
        if (c.keys.length) log?.push({ path, ...c });
      });
      return true;
    } catch (e) { // properties that are not valid YAML
      console.error("Cardgrove:", e);
      return false;
    }
  }

  // One step for Ctrl+Z, when anything was written at all.
  private remember(label: string, log: NoteChange[]) {
    if (log.length) this.history.push({ label, files: log, undo: () => this.restore(log, "before"), redo: () => this.restore(log, "after") });
  }

  // Puts the changed properties back to one side. Nothing is written when a note is gone or was changed by hand since.
  private async restore(log: NoteChange[], to: "before" | "after"): Promise<boolean> {
    const from = to === "before" ? "after" : "before";
    for (const c of log) {
      const file = this.app.vault.getFileByPath(c.path);
      if (!file) { new Notice(`${noteName(c.path)} no longer exists, so nothing was changed.`); return false; }
      // Read from the file itself: the cache lags behind a write that just happened.
      const yaml = (await this.app.vault.read(file)).match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
      let fm: Record<string, unknown> = {};
      try { fm = ((yaml && parseYaml(yaml)) || {}) as Record<string, unknown>; } catch { /* unreadable properties count as changed */ }
      if (!matchesSide(fm, c, from)) { new Notice(`${noteName(c.path)} was changed since, so nothing was changed.`); return false; }
    }
    for (const c of log) await this.write(c.path, (fm) => applyFields(fm, c, to));
    return true;
  }

  async saveEdit(path: string, edit: NoteEdit) {
    const log: NoteChange[] = [];
    const ok = await this.write(path, (fm) => {
      if (edit.summary !== undefined) setSummaryIn(fm, this.conf.summaryKey, edit.summary, this.managed.has(this.conf.summaryKey));
      changeTagsIn(fm, edit.addTags, edit.removeTags, this.managed.has("tags"));
      for (const f of edit.fields) setFieldIn(fm, f.key, f.value, this.managed.has(f.key));
    }, log);
    this.remember(`Edit properties of ${noteName(path)}`, log);
    if (!ok) new Notice(`Could not write to ${path.split("/").pop()!.replace(/\.md$/, "")}. Check the properties at the top of the note.`);
  }

  async addTag(paths: string[], tag: string) {
    const got: Outcome = { added: [], already: [], failed: [] };
    const log: NoteChange[] = [];
    for (const p of paths) {
      let changed = false;
      const ok = await this.write(p, (fm) => { changed = changeTagsIn(fm, [tag], []); }, log);
      got[ok ? (changed ? "added" : "already") : "failed"].push(p);
    }
    this.remember(`Add #${tag}`, log);
    this.report(`Added #${tag} to`, got);
  }

  allTags() { return [...new Set([...this.notes.values()].flatMap((n) => n.tags))].sort(); }

  private report(what: string, got: Outcome) {
    const count = (n: number) => `${n} note${n === 1 ? "" : "s"}`;
    const lines = [`${what} ${count(got.added.length)}.`];
    if (got.already.length) lines.push(`${count(got.already.length)} had it already.`);
    if (got.failed.length) lines.push(`Could not write to: ${got.failed.map((p) => p.split("/").pop()!.replace(/\.md$/, "")).join(", ")}. Check the properties at the top of those notes.`);
    new Notice(lines.join("\n"), got.failed.length ? 0 : undefined); // a failure stays until it is clicked away
  }

  // Makes a note that is linked from the start. Returns why it could not, or null.
  async createNote(n: NewNote): Promise<string | null> {
    const { vault, fileManager, metadataCache } = this.app;
    const source = vault.getFileByPath(n.from);
    if (!source) return "The note you dragged from no longer exists.";
    const path = normalizePath(`${n.folder}/${n.name.trim()}.md`);
    if (await vault.adapter.exists(path)) return `"${path}" already exists.`;
    let file: TFile;
    try {
      file = await vault.create(path, `# ${n.name.trim()}\n${n.text ? `\n${n.text}\n` : ""}`);
    } catch (e) {
      console.error("Cardgrove:", e);
      return `Could not create "${path}".`;
    }
    const cls = this.classes.get(n.cls);
    const className = n.cls.split("/").pop()!.replace(/\.md$/, "");
    await fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (cls?.tag) fm.tags = [cls.tag];
      else if (cls) fm[this.classAlias] = className;
      if (n.inNew) fm[this.keyFor(n.type)] = [`[[${metadataCache.fileToLinktext(source, file.path, true)}]]`];
      if (n.summary.trim()) setSummaryIn(fm, this.conf.summaryKey, n.summary);
    });
    // file.path, not path: another plugin may have moved the note because of its tag.
    if (!n.inNew) await this.addLink(n.from, n.type, file.path, false);
    else new Notice(`Created ${file.basename}, linked to ${source.basename}.`);
    // Undoing only the link would leave the new note behind, linked to nothing.
    this.history.push({ label: "Create note", undo: () => { new Notice(`Creating a note cannot be undone here. Delete ${file.basename} if you do not want it.`); return false; }, redo: () => false });
    return null;
  }

  async removeLink(e: Edge) {
    const file = this.app.vault.getFileByPath(e.from);
    if (!file || e.source !== "frontmatter" || !e.key) return;
    let removed = false;
    const log: NoteChange[] = [];
    await this.write(e.from, (fm) => { removed = removeLinkFrom(fm, e.key!, this.sameAs(e.to, e.from), this.managed.has(e.key!)); }, log);
    this.remember(`Remove ${e.key} link`, log);
    new Notice(removed ? `Removed the ${e.key} link from ${file.basename}.` : `No ${e.key} link to remove in ${file.basename}.`);
  }

  // One write, so the link is never missing from the note in between.
  async changeLinkType(e: Edge, newType: string) {
    const file = this.app.vault.getFileByPath(e.from);
    const target = this.app.vault.getFileByPath(e.to);
    if (!file || !target || e.source !== "frontmatter" || !e.key) return;
    const oldKey = e.key, newKey = this.keyFor(newType), same = this.sameAs(e.to, e.from);
    let changed = false;
    const log: NoteChange[] = [];
    await this.write(e.from, (fm) => {
      // Reuse the link as written, so an alias like [[Note|Name]] survives.
      const written = [fm[oldKey]].flat().find((v) => { const p = linkpathOf(v); return p !== null && same(p); });
      const link = typeof written === "string" ? written : `[[${this.app.metadataCache.fileToLinktext(target, e.from, true)}]]`;
      changed = changeLinkKey(fm, oldKey, newKey, link, same, this.managed.has(oldKey));
    }, log);
    this.remember(`Change ${oldKey} link to ${newKey}`, log);
    new Notice(changed ? `Moved ${target.basename} from ${oldKey} to ${newKey} in ${file.basename}.` : `No ${oldKey} link to change in ${file.basename}.`);
  }

  private sameAs(target: string, from: string) {
    return (linkpath: string) => this.app.metadataCache.getFirstLinkpathDest(linkpath, from)?.path === target;
  }

  async save() { await this.store(); this.refreshViews(); }
}

class CardgroveSettings extends PluginSettingTab {
  icon = "cardgrove";

  constructor(app: App, private plugin: CardgrovePlugin) { super(app, plugin); }

  // The settings as a list, which Obsidian draws itself and finds in its search.
  getSettingDefinitions() {
    const plugin = this.plugin; // its settings are replaced when another computer changed them, so they are read each time
    // `render` must give nothing back: Obsidian would call it when the page is closed.
    const row = (name: string, desc: string, render: (row: Setting) => void) => ({ name, desc, render });
    const save = async (change: Partial<Settings>, rebuild = false) => { Object.assign(plugin.conf, change); if (rebuild) plugin.rebuild(); await plugin.save(); };
    const text = (name: string, desc: string, get: () => string, change: (v: string) => Partial<Settings>) =>
      row(name, desc, (r) => { r.addText((t) => t.setValue(get()).onChange((v) => save(change(v), true))); });
    const slider = (name: string, desc: string, key: "excerptChars" | "foldAt", limits: [number, number, number]) =>
      row(name, desc, (r) => { r.addSlider((sl) => sl.setLimits(...limits).setValue(plugin.conf[key]).onChange((v) => save({ [key]: v }))); });
    const choice = <K extends "theme" | "background" | "density" | "minimap" | "papers">(name: string, desc: string, key: K, options: Record<string, string>) =>
      row(name, desc, (r) => { r.addDropdown((d) => d.addOptions(options).setValue(plugin.conf[key]).onChange((v) => save({ [key]: v }))); });
    const named = (options: readonly string[]) => Object.fromEntries(options.map((o) => [o, capital(o)]));
    return [
      { type: "group" as const, items: [
        text("Parent property", "The property that places a note under another one.", () => plugin.conf.parentKey, (v) => ({ parentKey: v.trim() || DEFAULTS.parentKey })),
        text("Summary property", "Shown on a card instead of the start of the note.", () => plugin.conf.summaryKey, (v) => ({ summaryKey: v.trim() || DEFAULTS.summaryKey })),
        slider("Excerpt length", "Characters from the start of a note when it has no summary.", "excerptChars", [80, 600, 20]),
        slider("Fold groups after", "A group with more cards than this folds the rest into a stack.", "foldAt", [2, 12, 1]),
      ] },
      { type: "group" as const, heading: "Appearance", items: [
        choice("Theme", "The look of the board. Native uses the colors of your Obsidian theme.", "theme", named(THEMES)),
        choice("Background", "The pattern behind the cards.", "background", named(BACKGROUNDS)),
        choice("Card size", "Compact shows titles only. Rich adds the properties below.", "density", named(DENSITIES)),
        choice("Sticky notes", "Match theme makes them dark on a dark board. Paper keeps them light everywhere.", "papers", PAPER_LOOKS),
        choice("Minimap", "A small map in the corner of the board. Auto shows it when part of the board is off screen.", "minimap", named(MINIMAPS)),
        text("Properties on rich cards", "Separated by commas, for example: level, role.", () => plugin.conf.badgeKeys.join(", "), (v) => ({ badgeKeys: v.split(",").map((k) => k.trim()).filter(Boolean) })),
      ] },
      { type: "group" as const, heading: "Link lines", items: [
        row("Look of each link type", "Click a color, the line or the arrow to change it.", (r) => this.lines(r)),
      ] },
    ];
  }

  // Obsidian before 1.13 does not know that list, so it is drawn here. There a slider shows its number only on request.
  display() {
    this.containerEl.empty();
    for (const { heading, items } of this.getSettingDefinitions()) {
      if (heading) new Setting(this.containerEl).setName(heading).setHeading();
      for (const { name, desc, render } of items) {
        const row = new Setting(this.containerEl).setName(name).setDesc(desc);
        render(row);
        for (const c of row.components) if (c instanceof SliderComponent) c.setDynamicTooltip();
      }
    }
  }

  // Every type of link with its color, line and arrow, below the search for them.
  private lines(setting: Setting) {
    const { plugin } = this, el = setting.settingEl;
    const restyle = async (type: string, change: EdgeStyle) => {
      const s = plugin.conf, next = { ...s.edgeStyles[type], ...change };
      // Only differences are kept, so a type set back to its default leaves nothing behind.
      if (next.dashed === isDashed(type, {})) delete next.dashed;
      if (next.arrow === isArrowed(type, {})) delete next.arrow;
      const { [type]: _, ...rest } = s.edgeStyles;
      s.edgeStyles = Object.keys(next).length ? { ...rest, [type]: next } : rest;
      await plugin.save();
    };
    setting.addSearch((f) => f.setPlaceholder("Find a link type").onChange((v) => {
      const q = v.trim().toLowerCase();
      for (const row of rows) row.toggleClass("is-hidden", !row.dataset.type!.toLowerCase().includes(q));
      none.toggleClass("is-hidden", rows.some((r) => !r.hasClass("is-hidden")));
    }));
    el.addClass("ct-lines-setting");
    const list = el.createDiv("ct-lines");
    const none = el.createDiv({ cls: "ct-lines-none is-hidden", text: "No link type with that name." });
    const rows = plugin.types.map((type) => {
      const row = list.createDiv("ct-line");
      row.dataset.type = type;
      const pick = row.createEl("input", { cls: "ct-line-color", attr: { type: "color", "aria-label": `Color for ${type}` } });
      row.createSpan({ cls: "ct-line-name", text: type, title: type });
      const dash = row.createEl("button", { cls: "ct-line-dash" });
      dash.createSpan();
      const arrow = row.createEl("button", { cls: "clickable-icon" });
      setIcon(arrow, "arrow-right");
      const reset = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": `Reset ${type} to its default look` } });
      setIcon(reset, "rotate-ccw");
      const sync = () => {
        const dashed = plugin.dashed(type), arrowed = plugin.arrowed(type);
        row.style.setProperty("--ct-color", plugin.color(type));
        pick.value = resolveHex(plugin.color(type), el);
        dash.toggleClass("is-dashed", dashed);
        dash.setAttr("aria-label", `${type}: ${dashed ? "dashed" : "solid"} line, click for ${dashed ? "solid" : "dashed"}`);
        arrow.toggleClass("is-on", arrowed);
        arrow.setAttr("aria-label", `Arrow on ${type} lines`);
        arrow.setAttr("aria-pressed", String(arrowed));
        reset.toggleClass("is-unused", !plugin.conf.colors[type] && !plugin.conf.edgeStyles[type]);
      };
      pick.oninput = () => row.style.setProperty("--ct-color", pick.value);
      pick.onchange = async () => { plugin.conf.colors[type] = pick.value; sync(); await plugin.save(); };
      dash.onclick = async () => { await restyle(type, { dashed: !plugin.dashed(type) }); sync(); };
      arrow.onclick = async () => { await restyle(type, { arrow: !plugin.arrowed(type) }); sync(); };
      reset.onclick = async () => { delete plugin.conf.colors[type]; delete plugin.conf.edgeStyles[type]; sync(); await plugin.save(); };
      sync();
      return row;
    });
  }
}
