import { App, Component, type HoverParent, type HoverPopover, Keymap, type KeymapEventHandler, MarkdownRenderer, Menu, type Modifier, Notice, requestUrl, Scope, setIcon, TFile, TFolder, type WorkspaceSidedock } from "obsidian";
import type CardgrovePlugin from "./main";
import { BACKGROUNDS, DENSITIES, PAPER_LOOKS, THEMES, capital, type Settings } from "./main";
import { BoardsModal, CreateNoteModal, EditModal, FolderModal, NoteModal, PickTypeModal, TagModal, TypeModal } from "./modals";
import { boardChanges, cleanPositions, freeName, mergeBoard, movedDrawings, movedGroup, movedPath, movedPositions, movedStickies, ownLook, renameInBoards, toggledPattern, type By, type Look, type Mode, type OwnLook, type Place, type Point, type Positions, type SavedBoard } from "./boards";
import { cleanPapers, newId, type Sticky } from "./sticky";
import { Stickies } from "./stickies";
import { cleanDrawings } from "./draw";
import { Drawings, TOOLS } from "./drawings";
import { Sway, insideFrame, sideOf, snapPoint, trackDrag } from "./drag";
import { boardCrossEdges, classWays, collapseTree, countTags, cycleTag, descendants, forest, matchesTagFilter, neighbors, parseTagFilter, pruneBranch, sharedNotes, shortestPath, touches, type Edge, type GraphIndex, type NeighborGroup, type TagFilter } from "./graph";
import { arrowBase, bezierPoint, boardConnector, branchLayout, bounds, clearOf, connector, focusLayout, forestLayout, metricsFor, nextBox, pathLayout, peekLayout, slots, sagged, skipsCards, treeCrossConnector, trimmedPath, type BranchLayout, type GroupBox, type Rect, type Side } from "./layout";
import { colorToHex } from "./colors";
import { drawBoard, imageName } from "./export";
import { formatBlock } from "./block";
import { Minimap, MINIMAPS } from "./minimap";
import { VIEW_TYPE } from "./view";
import { excerpt, hasAtlasStatblock, IMAGE_KEYS, isDrawing, propertiesMarkdown, stripLeadHeading, stripTitle } from "./text";

const BRANCH_LIMIT = 300;
const ARROW = 10; // length of an arrowhead
const UNDERLAID = ["astral", "corkboard", "neon noir"]; // themes whose lines glow or cast a shadow
const BOARD_GAP = 120; // between the graphs of two notes on one board
const name = (path: string) => path.split("/").pop()!.replace(/(\.excalidraw)?\.md$/, "");

const LAZY_AFTER = 30; // boards with more cards than this fill them as they come into view
const HOVER_DELAY = 140;
const SEARCH_FROM = 12; // a list of link types longer than this gets a search field
const LEGEND_FROM = 800; // narrower panes start with the list of link types closed
const DROP_MIN = 36; // a link dropped closer than this to where it started was not meant as a new note
const PAN_EDGE = 48; // dragging a link or card this close to the edge moves the board
const LIFT = "1.03"; // the size of what is being carried
const GLIDE_UP_TO = 150; // boards with more cards than this jump to a new layout instead of moving there
const SAVE_AFTER = 400; // ms after the last change to a saved board

type Curve = ReturnType<typeof connector>;
type ArrowAt = "start" | "end" | "both" | null;

// A drawn link. It reads the boxes it joins again each time, so it can follow them.
interface Line { ends: Rect[]; always?: boolean; paint: () => Element[]; els: Element[] }

// Something that can be moved by hand: what comes along with it, and for a card of a group the frame it returns to when dropped there.
export interface Piece { key: string; el: HTMLElement; rect: Rect; els: HTMLElement[]; rects: Rect[]; parts: Piece[]; ring: boolean; home?: Home }
interface Home { frame: Rect; line?: () => Line } // line: its own link, which a card inside the frame does not have yet

interface Star { center: string; groups: NeighborGroup[]; loose: { g: NeighborGroup; item: NeighborGroup["items"][number] }[] }
interface Peek { id: string; path: string; group: string; side: Side; anchor: Rect; links: NeighborGroup[] }

// What lies on the cards, as it was saved.
const cleanLayers = (l: Partial<Record<"stickies" | "stickyGroups" | "drawings", unknown>>) => {
  const papers = cleanPapers(l.stickies, l.stickyGroups);
  return { ...papers, drawings: cleanDrawings(l.drawings, papers) };
};

const shifted = <T extends Rect | undefined>(r: T, x: number, y: number): T => r && { ...r, x: r.x + x, y: r.y + y };

interface CardgroveState extends Place { pinned: boolean; viewer: boolean; expanded: string[]; branchExtra: string[]; tagFilterRaw: string }

// The real color behind any CSS color, for inputs that only take #rrggbb.
export function resolveHex(css: string, host: HTMLElement): string {
  const hex = colorToHex(css, "");
  if (hex) return hex;
  const probe = host.createSpan();
  probe.style.color = css;
  const ctx = createEl("canvas", { attr: { width: 1, height: 1 } }).getContext("2d")!;
  ctx.fillStyle = getComputedStyle(probe).color;
  probe.remove();
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return a ? "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("") : "#888888";
}

// Reads a file for a picture of the board. What comes from the web is read by Obsidian: most sites let no page read their pictures.
async function load(url: string): Promise<Blob> {
  if (!/^https?:/i.test(url)) return (await window.fetch(url)).blob(); // a file on this computer
  const { arrayBuffer, headers } = await requestUrl(url);
  return new Blob([arrayBuffer], { type: headers["content-type"] });
}

// What the board tells the tab it lives in. A board inside a note has none: it can be looked at, not edited.
export interface Host { titleChanged(): void; stateChanged(): void }

// The drawing itself: notes as cards with their links, used by the tab and by the blocks in notes.
export class Board extends Component implements HoverParent {
  hoverPopover: HoverPopover | null = null; // set by Obsidian while a page preview is open
  scope: Scope | null = null;
  center: string | null = null;
  extras: string[] = []; // more notes on the same board, each with its own links around it
  folder = ""; // the folder shown in folder mode
  mode: Mode = "focus";
  pinned = false;
  private viewer = false; // looking only: nothing on the board writes to a note
  private zen = false;
  private viewerBtn!: HTMLElement;
  private shared = false; // what several main notes have in common stands out
  private sharedBtn!: HTMLElement;
  by: By | null = null;
  avoid: string[] = [];
  // Group ids opened past the fold, and "<path>|below" for tree cards whose notes are folded away. Reset when the center changes.
  expanded = new Set<string>();
  private limitBoost = false; // "Show all" was pressed: no limit until the board changes
  private peeked = new Set<string>(); // neighbors with their own links open, as "group|path"; gone when the board changes
  private recall = false; // studying: cards show their title until they are opened. Kept in memory only.
  private revealed = new Set<string>();
  private marks = new Map<string, "known" | "missed">();
  private round: Set<string> | null = null; // the notes being repeated, or null for the whole board
  private painters = new Map<string, (() => void)[]>(); // redraw one note's cards without the rest of the board
  private recallBar!: HTMLElement;
  private selected = new Set<string>(); // notes picked with Shift+click
  private bulk!: HTMLElement;
  look: Look | null = null; // filters and theme of the saved board that is open
  private ownExtra: string[] = []; // the same filters for when no saved board is open
  private ownTags = "";
  legendQuery = "";
  tx = 0; ty = 0; scale = 1;
  private needsFit = true; // fit once the board has content and a real size
  private userMoved = false; // after a manual pan or zoom, resizing the pane no longer re-fits

  viewport!: HTMLElement;
  world!: HTMLElement;
  private svg!: SVGSVGElement;
  private legend!: HTMLElement;
  private bar!: HTMLElement;
  private spare: HTMLElement[] = []; // what leaves the toolbar when a pane is narrow, in this order
  private status!: HTMLElement;
  private allBtn!: HTMLElement;
  private modeBtn!: HTMLElement;
  private pinBtn!: HTMLElement;
  private boardsBtn!: HTMLElement;
  private content: Component | null = null;
  private legendToggle!: HTMLElement;
  private map: Minimap | null = null; // not in the blocks in notes
  private legendChosen = false; // opened or closed by hand, so the width of the pane no longer decides
  private looks!: HTMLElement;
  private looksBtn!: HTMLElement;
  folded = new WeakMap<Element, string[]>(); // the notes inside each folded stack
  private token = 0;
  private clickTimer = 0;
  private history: Place[] = [];
  private historyIdx = -1;
  private hasRestoredState = false;
  private backBtn!: HTMLButtonElement;
  private forwardBtn!: HTMLButtonElement;
  private findBar!: HTMLElement;
  private findInput!: HTMLInputElement;
  private findCount!: HTMLElement;
  private findIdx = 0;
  private foundPath: string | undefined; // the note the search stands on
  private hoverTimer = 0;
  private hovered: HTMLElement | null = null;
  private tagTimer = 0;
  private scrolls = new Map<string, number>(); // how far each main card was read, kept across redraws
  private lazy: IntersectionObserver | null = null;
  private waiting = new WeakMap<Element, () => Promise<void>>();
  shown = new Set<string>(); // every note on the board, also inside stacks and folded branches
  private parts = new WeakMap<Element, Component>(); // what a refilled card body has to unload
  private lines: Line[] = [];
  private stars = new Map<string, Point>(); // how far each main note stands from the middle, as it was drawn last
  private arriving: { notes: string[]; taken: Rect[]; aside: Positions } | null = null; // main notes that are being added, and what they must not cover
  pieces = new Map<Element, Piece>();
  drag: { keys: Set<string>; cancel: () => void } | null = null; // from the press on
  late: boolean | null = null; // a redraw that waits for the drag to end, and whether it should fit
  private boardTimer = 0;
  private bases = new WeakMap<Look, SavedBoard>(); // each look with the saved board it shows, so that saving it adds only what was changed here
  editing: (() => void) | null = null; // keeps what is being typed on a sticky note

  readonly stickies = new Stickies(this);
  readonly drawings = new Drawings(this);
  private paperKeys: KeymapEventHandler[] = [];

  constructor(readonly app: App, readonly plugin: CardgrovePlugin, readonly contentEl: HTMLElement, private host: Host | null) { super(); }

  // The board can be moved to a pop-out window, which has a document and events of its own.
  private get win() { return this.contentEl.win; }
  private get doc() { return this.contentEl.doc; }

  get tagFilterRaw() { return this.look ? this.look.tags : this.ownTags; }
  // A title-only card has nothing to open, so studying needs at least the normal size.
  private get density() { const density = this.look?.density ?? this.plugin.conf.density; return this.recall && density === "compact" ? "normal" : density; }
  private get background() { return this.look?.background ?? this.plugin.conf.background; }
  private get limit() { return this.limitBoost ? Infinity : BRANCH_LIMIT; }
  get canEdit() { return !!this.host && !this.viewer; }
  private get theme() { return this.look?.theme ?? this.plugin.conf.theme; }
  set tagFilterRaw(v: string) { if (this.look) this.look.tags = v; else this.ownTags = v; }
  // Link types drawn on top of the tree in the branch and folder views.
  get branchExtra() { return this.look ? this.look.extra : this.ownExtra; }
  set branchExtra(v: string[]) { if (this.look) this.look.extra = v; else this.ownExtra = v; }
  private get hidden() { return this.look ? this.look.hidden : this.plugin.conf.hidden; }
  private async setHidden(v: string[]) {
    if (this.look) { this.look.hidden = v; this.saveState(); this.render(false); }
    else { this.plugin.conf.hidden = v; await this.plugin.save(); }
  }

  getDisplayText() { return this.look ? `Cardgrove: ${this.look.name}` : this.mode === "path" && this.center ? `Cardgrove: ${name(this.center)} → ${name(this.extras[0] ?? "")}` : this.mode === "folder" ? `Cardgrove: ${this.folder}` : this.center ? `Cardgrove: ${name(this.center)}` : "Cardgrove"; }

  onload() {
    this.plugin.boards.add(this);
    const root = this.contentEl;
    root.empty();
    root.addClass("cardgrove-view");
    this.viewport = root.createDiv("ct-viewport");
    this.world = this.viewport.createDiv("ct-world");
    this.svg = this.world.createSvg("svg", { cls: "ct-edges" });
    this.drawings.build(root, !!this.host);

    root.tabIndex = -1; // clicking the board gives it the keyboard
    const bar = this.bar = root.createDiv("ct-toolbar");
    this.backBtn = this.button(bar, "arrow-left", "Go back", () => this.go(-1));
    this.forwardBtn = this.button(bar, "arrow-right", "Go forward", () => this.go(1));
    this.status = bar.createSpan("ct-status");
    this.allBtn = bar.createEl("button", { cls: "ct-show-all", text: "Show all", attr: { "aria-label": "Show every note, however many there are. Large boards take a moment." } });
    this.allBtn.onclick = () => { this.limitBoost = true; this.render(true); };
    this.modeBtn = this.button(bar, "git-fork", "Show the branch below this note", () => this.show(this.main, this.mode === "focus" ? "branch" : "focus"));
    this.modeBtn.oncontextmenu = (e) => { e.preventDefault(); if (this.main) this.branchMenu(e, this.main); };
    const folderBtn = this.button(bar, "folder-tree", "Show all notes in this note's folder (right-click to choose)", () => {
      const folder = this.app.vault.getFileByPath(this.main ?? "")?.parent?.path ?? "/";
      if (this.mode === "folder" || folder === "/") this.pickFolder();
      else this.showFolder(folder);
    });
    folderBtn.oncontextmenu = (e) => { e.preventDefault(); this.pickFolder(); };
    const line = () => bar.createSpan("ct-toolbar-line"); // between where to go, what to add, and how it looks
    line();
    const findBtn = this.button(bar, "search", "Find a card", () => this.openFind());
    const addBtn = this.button(bar, "plus", "Add another note to the board", () => this.pickNote());
    this.sharedBtn = this.button(bar, "combine", "Show what these notes have in common", () => this.toggleShared());
    const stickyBtn = this.button(bar, "sticky-note", "Add a sticky note (or double-click an empty spot)", () => this.stickies.add());
    stickyBtn.addClass("ct-edit-only");
    const drawBtn = this.button(bar, "pencil-line", "Draw on the board (D)", () => this.drawings.toggle());
    drawBtn.addClass("ct-edit-only");
    line();
    this.boardsBtn = this.button(bar, "bookmark", "Save or open a board", () => this.openBoards());
    this.pinBtn = this.button(bar, "pin", "Pin: stop following the open note", () => this.togglePin());
    const fitBtn = this.button(bar, "maximize", "Fit to view", () => this.fit());
    this.looksBtn = this.button(bar, "palette", "Appearance", () => this.toggleLooks());
    this.looksBtn.setAttr("aria-expanded", "false");
    this.viewerBtn = this.button(bar, "eye", "Viewer mode: notes cannot be changed here. Click to leave it", () => this.toggleViewer());
    const more = this.button(bar, "more-horizontal", "More", () => {
      const menu = new Menu(), spare = bar.findAll("button.is-spare") as HTMLButtonElement[];
      if (this.status.hasClass("is-spare")) menu.addItem((i) => i.setTitle(this.status.textContent).setIsLabel(true));
      for (const b of spare) {
        const icon = Array.from(b.querySelector("svg")?.classList ?? []).find((c) => c.startsWith("lucide-")) ?? null;
        menu.addItem((i) => i.setTitle((b.textContent || b.getAttr("aria-label")!).replace(/ \(.*/, "")).setIcon(icon).setDisabled(b.disabled).setChecked(b.hasClass("is-active")).onClick(() => b.click()));
      }
      if (spare.length) menu.addSeparator();
      menu.addItem((i) => i.setTitle("Recall mode").setIcon("graduation-cap").setChecked(this.recall).onClick(() => this.toggleRecall()));
      const { nextUndo, nextRedo } = this.plugin.history;
      menu.addItem((i) => i.setTitle(nextUndo ? `Undo ${nextUndo}` : "Undo").setIcon("undo-2").setDisabled(!nextUndo || !this.canEdit).onClick(() => void this.undo(false)));
      menu.addItem((i) => i.setTitle(nextRedo ? `Redo ${nextRedo}` : "Redo").setIcon("redo-2").setDisabled(!nextRedo || !this.canEdit).onClick(() => void this.undo(true)));
      if (this.canEdit && Object.keys(this.positions).length) menu.addItem((i) => i.setTitle("Reset layout").setIcon("layout-grid").onClick(() => this.resetPositions()));
      if (this.canEdit && this.drawings.list.length) menu.addItem((i) => i.setTitle("Clear drawings").setIcon("eraser").onClick(() => this.drawings.clear()));
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Viewer mode").setIcon("eye").setChecked(this.viewer).onClick(() => this.toggleViewer()));
      menu.addItem((i) => i.setTitle("Zen mode").setIcon("maximize-2").onClick(() => this.toggleZen()));
      menu.addSeparator();
      menu.addItem((i) => i.setTitle("Copy as PNG").setIcon("copy").onClick(() => void this.picture("clipboard")));
      menu.addItem((i) => i.setTitle("Save as PNG").setIcon("image-down").onClick(() => void this.picture("file")));
      const at = more.getBoundingClientRect();
      menu.showAtPosition({ x: at.left, y: at.bottom + 4 }, this.doc);
    });
    this.spare = [this.status, ...bar.findAll(".ct-toolbar-line"), folderBtn, fitBtn, this.forwardBtn, this.sharedBtn, drawBtn, stickyBtn, this.pinBtn, this.looksBtn, this.boardsBtn, this.allBtn, addBtn, findBtn, this.modeBtn, this.backBtn];
    this.looks = root.createDiv({ cls: "ct-looks is-hidden", attr: { role: "group", "aria-label": "Appearance" } });
    this.registerDomEvent(root, "pointerdown", (e) => {
      const t = e.target as Node;
      if (!this.looks.contains(t) && !this.looksBtn.contains(t)) this.toggleLooks(false);
    });

    this.buildFind(root);
    this.recallBar = root.createDiv({ cls: "ct-bulk ct-recall is-hidden", attr: { role: "toolbar", "aria-label": "Recall mode" } });
    this.bulk = root.createDiv({ cls: "ct-bulk is-hidden", attr: { role: "toolbar", "aria-label": "Selected notes" } });
    if (this.host) this.drawings.buildBar(root, drawBtn);
    if (this.host) this.map = new Minimap(root, (x, y) => {
      this.tx = this.viewport.clientWidth / 2 - x * this.scale; this.ty = this.viewport.clientHeight / 2 - y * this.scale;
      this.userMoved = true;
      this.apply();
    });
    if (this.host) this.bindKeys();
    if (this.host) this.registerDomEvent(this.contentEl, "keydown", (e) => this.recallKey(e));
    this.bindHover();
    this.legend = root.createDiv("ct-legend");
    this.legendToggle = this.button(root, "list", "Show link types", () => this.chooseLegend(true));
    this.legendToggle.addClass("ct-legend-toggle");
    this.setLegend(!!this.host);
    this.legendChosen = !this.host;

    if (this.host) this.registerEvent(this.app.workspace.on("file-open", (f) => {
      // While Obsidian starts it opens the last note again, which must not replace a restored board.
      if (!this.app.workspace.layoutReady || this.pinned || f?.extension !== "md" || f.path === this.center) return;
      if (this.look || this.recall || this.mode === "path") return; // these stay until the user leaves them
      // A board the user put together stays, and so does a folder while its own notes are opened.
      if (this.mode === "focus" ? this.extras.length : this.mode === "folder" && this.inFolder(f.path)) return;
      this.show(f.path, "focus");
    }));
    this.bindPanZoom();
    if (this.host) {
      // A group's frame is as good as empty: what is in it are cards.
      const free = (e: MouseEvent) => this.canEdit && !e.defaultPrevented && !(e.target as HTMLElement).closest(".ct-node:not(.ct-group), .ct-tab");
      this.registerDomEvent(this.viewport, "dblclick", (e) => { if (free(e)) this.stickies.add({ at: this.toWorld(e.clientX, e.clientY) }); });
      this.registerDomEvent(this.viewport, "contextmenu", (e) => {
        if (!free(e)) return;
        e.preventDefault();
        const at = this.toWorld(e.clientX, e.clientY), menu = new Menu();
        menu.addItem((i) => i.setTitle("Add sticky note").setIcon("sticky-note").onClick(() => this.stickies.add({ at })));
        menu.showAtMouseEvent(e);
      });
    }
    this.registerDomEvent(this.world, "dragstart", (e) => { if (this.drag) e.preventDefault(); }); // a picture on a card would be dragged instead
    if (this.host) {
      this.bindDrop();
      // Nobody should be left without Obsidian's own controls in another tab.
      this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => { if (this.zen && leaf && !leaf.view.containerEl.contains(this.contentEl)) this.toggleZen(false); }));
      // The board can get into another split, or into a window of its own, whose body receives its classes only after the move.
      this.registerEvent(this.app.workspace.on("layout-change", () => this.markZen()));
      this.register(this.contentEl.onWindowMigrated(() => this.markZen()));
      // The mouse is kept off statblocks by the styles.
      this.registerDomEvent(this.viewport, "keydown", (e) => {
        if (!this.viewer || e.key === "Tab" || e.key === "Escape" || !(e.target as HTMLElement).closest(".atlas-statblock")) return;
        e.preventDefault();
        e.stopPropagation();
      }, { capture: true });
    }
    // Obsidian's onResize misses the pane settling after a reload, so watch the board itself.
    const ro = new ResizeObserver(() => this.win.requestAnimationFrame(() => this.resized()));
    ro.observe(this.viewport);
    this.register(() => ro.disconnect());
    // A restored tab gets its board from setState, which usually runs after this.
    if (!this.hasRestoredState && !this.center) this.show(this.app.workspace.getActiveFile()?.path ?? null, "focus");
    else this.render(true);
  }

  onunload() {
    this.settle();
    this.saveBoard();
    this.toggleZen(false);
    this.plugin.boards.delete(this);
    this.lazy?.disconnect();
    window.clearTimeout(this.hoverTimer);
    window.clearTimeout(this.tagTimer);
    window.clearTimeout(this.clickTimer);
  }

  // ---- state kept with the workspace ----

  state(): CardgroveState {
    return { ...this.place(), pinned: this.pinned, viewer: this.viewer, expanded: [...this.expanded], branchExtra: this.ownExtra, tagFilterRaw: this.ownTags };
  }

  restore(state: unknown) {
    const s = state as Partial<CardgroveState> | null;
    if (s?.mode === "focus" || s?.mode === "branch" || s?.mode === "folder" || s?.mode === "path") {
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
      this.hasRestoredState = s.mode === "folder" || typeof s.center === "string"; // an empty board is not worth restoring
      this.mode = s.mode;
      this.center = typeof s.center === "string" ? s.center : null;
      this.extras = strings(s.extras);
      this.folder = typeof s.folder === "string" ? s.folder : "";
      this.by = s.by && typeof s.by.type === "string" ? { type: s.by.type, dir: s.by.dir === "out" ? "out" : "in" } : null;
      this.avoid = strings(s.avoid);
      this.pinned = s.pinned === true;
      this.viewer = s.viewer === true;
      this.expanded = new Set(strings(s.expanded));
      this.peeked.clear();
      this.ownExtra = strings(s.branchExtra);
      this.ownTags = typeof s.tagFilterRaw === "string" ? s.tagFilterRaw : "";
      const l = s.look;
      this.look = l && typeof l.name === "string"
        ? { name: l.name, theme: THEMES.find((t) => t === l.theme), background: BACKGROUNDS.find((t) => t === l.background), density: DENSITIES.find((t) => t === l.density), papers: l.papers === "theme" || l.papers === "paper" ? l.papers : undefined, hidden: strings(l.hidden), tags: typeof l.tags === "string" ? l.tags : "", extra: strings(l.extra), positions: cleanPositions(l.positions), ...cleanLayers(l) } : null;
      // The saved board is the newer one. A state without positions is from before boards saved themselves and may hold changes of its own.
      const saved = l?.positions && this.saved(l.name);
      if (saved) {
        this.expanded = new Set(saved.expanded);
        Object.assign(this, { mode: saved.mode, center: saved.notes[0] ?? null, extras: saved.notes.slice(1), folder: saved.folder, by: saved.by ?? null, avoid: [...saved.hidden], look: this.lookOf(saved) });
      }
      this.history = [this.place()];
      this.historyIdx = 0;
      this.needsFit = true;
      // Without notes yet, the first rebuild after startup draws it.
      if (!this.hasRestoredState) this.show(this.app.workspace.getActiveFile()?.path ?? null, "focus");
      else if (this.plugin.notes.size) this.render(true);
    }
  }

  private saveState() {
    this.host?.stateChanged();
    if (!this.host || !this.look) return;
    window.clearTimeout(this.boardTimer);
    this.boardTimer = window.setTimeout(() => this.saveBoard(), SAVE_AFTER);
  }

  // Ends what is still going on by hand: a drag is dropped, a text being typed is kept.
  settle() { this.drag?.cancel(); this.editing?.(); }

  private leave() { this.settle(); this.saveBoard(); }

  // Whether this tab shows a saved board; a block in a note only borrows it.
  shows(title: string) { return !!this.host && this.look?.name === title; }

  private saved(title?: string) { return this.plugin.conf.boards.find((b) => b.name === title); }

  // Writes the open saved board when it changed: after a short wait, or at once before something else takes its place.
  private saveBoard(now = false) {
    if (!now && !this.boardTimer) return;
    window.clearTimeout(this.boardTimer);
    this.boardTimer = 0;
    const was = this.saved(this.look?.name);
    if (!was || (this.mode !== "folder" && !this.mains().length)) return;
    const base = this.bases.get(this.look!) ?? was, mine = { ...this.snapshot(was.name, ownLook(this.look!)), id: was.id, at: was.at };
    this.bases.set(this.look!, mine);
    const next = mergeBoard(base, was, mine); // another tab or computer may have changed it meanwhile
    if (boardChanges(was, next).length) this.plugin.recordBoard(was, next, this);
  }

  // This board was changed somewhere else: in another tab, on another computer, or by undo.
  adopt(b: SavedBoard) {
    const base = this.look && this.bases.get(this.look);
    if (!this.shows(b.name) || (base && !boardChanges(base, b).length)) return; // nothing new, so a text being typed is left alone
    this.leave(); // what is still going on here goes on top of that
    b = this.saved(b.name) ?? b;
    const found = this.placeOf(b);
    if (typeof found === "string") return;
    this.expanded = new Set(b.expanded);
    Object.assign(this, found.place);
    if (this.historyIdx >= 0) this.history[this.historyIdx] = this.place();
    this.host?.titleChanged();
    this.host?.stateChanged();
    this.glide(() => this.render(false));
  }

  handleRename(oldPath: string, newPath: string, isFolder: boolean) {
    const fix = (p: string) => movedPath(p, oldPath, newPath, isFolder);
    const fixPlace = (p: Place): Place => ({ ...p, center: p.center && fix(p.center), extras: p.extras.map(fix), folder: isFolder ? fix(p.folder) : p.folder });
    for (const l of new Set([this.look, ...this.history.map((p) => p.look)])) if (l) {
      const base = this.bases.get(l);
      if (base) this.bases.set(l, renameInBoards([base], oldPath, newPath, isFolder)[0]);
      Object.assign(l, { positions: l.positions && movedPositions(l.positions, oldPath, newPath, isFolder), stickies: l.stickies && movedStickies(l.stickies, oldPath, newPath, isFolder), drawings: l.drawings && movedDrawings(l.drawings, oldPath, newPath, isFolder) });
    }
    Object.assign(this, fixPlace(this.place()));
    this.history = this.history.map(fixPlace);
    this.expanded = new Set([...this.expanded].map((k) => movedGroup(k, oldPath, newPath, isFolder)));
    this.host?.titleChanged();
    this.saveState();
  }

  handleDelete(path: string) {
    const drop = (p: Place): Place => {
      if (this.saved(p.look?.name)) return p; // it belongs to the board, and can come back
      const rest = [p.center, ...p.extras].filter((x): x is string => !!x && x !== path);
      return { ...p, center: rest[0] ?? null, extras: rest.slice(1) };
    };
    Object.assign(this, drop(this.place()));
    const before = this.history;
    this.history = [];
    let idx = -1;
    before.forEach((p, i) => {
      const next = drop(p);
      if ((next.center || next.mode === "folder") && !this.same(next, this.history.at(-1))) this.history.push(next);
      if (i === this.historyIdx) idx = this.history.length - 1;
    });
    this.historyIdx = Math.max(idx, this.history.length ? 0 : -1);
    this.host?.titleChanged();
    this.syncToolbar();
    this.saveState();
  }

  // ---- moving between boards ----

  private place(): Place { return { mode: this.mode, center: this.center, extras: [...this.extras], folder: this.folder, look: this.look, by: this.by, avoid: this.avoid }; }
  private same(a: Place, b?: Place) {
    // A saved board is one place, whatever changes on it. The folder only matters in the folder view; elsewhere it is a leftover.
    const id = (p: Place) => JSON.stringify(p.look ? [p.look.name] : ["", p.mode, ...(p.mode === "folder" ? [p.folder] : [p.center, p.extras, p.mode === "branch" && p.by])]);
    return !!b && id(a) === id(b);
  }

  private moveTo(next: Partial<Place>, record = true) {
    this.leave();
    this.limitBoost = false;
    if (("center" in next && next.center !== this.center) || (next.mode ?? this.mode) !== this.mode) this.peeked.clear();
    Object.assign(this, next);
    if (record && !this.same(this.place(), this.history[this.historyIdx])) {
      this.history = [...this.history.slice(0, this.historyIdx + 1), this.place()].slice(-50);
      this.historyIdx = this.history.length - 1;
    } else if (this.historyIdx >= 0) this.history[this.historyIdx] = this.place();
    this.selected.clear();
    this.stickies.selected.clear();
    this.resetRecall();
    this.host?.titleChanged();
    this.saveState();
    this.render(true);
  }

  canGo(by: -1 | 1) { return !!this.history[this.historyIdx + by]; }

  go(by: -1 | 1) {
    if (!this.canGo(by)) return;
    this.leave();
    this.historyIdx += by;
    const to = this.history[this.historyIdx];
    // A saved board comes back as it is now, or going back would undo what was saved since.
    const saved = this.saved(to.look?.name), found = saved && this.placeOf(saved);
    if (saved && typeof found === "object") this.expanded = new Set(saved.expanded);
    this.moveTo({ ...to, ...(typeof found === "object" && found.place) }, false);
  }

  show(path: string | null, mode: Mode) {
    this.leave();
    if (path !== this.center) this.expanded.clear();
    this.moveTo({ center: path, extras: [], mode, look: null, by: null });
  }

  private showBy(path: string, by: By) {
    this.leave();
    if (path !== this.center) this.expanded.clear();
    this.moveTo({ center: path, extras: [], mode: "branch", look: null, by });
  }

  // Every chain that starts at a note: what it names, and what names it, for each link type.
  private branchMenu(at: { x: number; y: number }, path: string) {
    const menu = new Menu();
    const count = (edges: Edge[] | undefined) => { const n = new Map<string, number>(); for (const e of edges ?? []) n.set(e.type, (n.get(e.type) ?? 0) + 1); return n; };
    const { graph, types } = this.plugin;
    menu.addItem((i) => i.setTitle(`Branches of ${name(path)}`).setDisabled(true));
    let any = false;
    for (const dir of ["out", "in"] as const) {
      const found = count(graph[dir].get(path));
      for (const type of types.filter((t) => found.has(t))) {
        any = true;
        menu.addItem((i) => {
          i.setTitle(`${dir === "in" ? "← " : ""}${type} (${found.get(type)})`).onClick(() => (type === "parent" && dir === "in" ? this.show(path, "branch") : this.showBy(path, { type, dir })));
          i.dom?.style.setProperty("--ct-color", this.plugin.color(type));
          i.dom?.addClass("ct-type-item");
        });
      }
      menu.addSeparator();
    }
    if (!any) menu.addItem((i) => i.setTitle("This note has no links yet").setDisabled(true));
    menu.showAtPosition({ x: at.x, y: at.y }, this.doc);
  }

  findPath(from: string) {
    new NoteModal(this.app, (f) => {
      if (f.path === from) { new Notice("Choose another note than the one you start from."); return; }
      if (!shortestPath(this.plugin.graph, from, f.path, new Set(this.hidden))) {
        new Notice(`No connection found between ${name(from)} and ${name(f.path)}.${this.hidden.length ? ` Hidden link types were left out: ${this.hidden.join(", ")}.` : ""}`);
        return;
      }
      this.moveTo({ mode: "path", center: from, extras: [f.path], avoid: [...this.hidden], look: null });
    }, `Find the path from ${name(from)} to…`).open();
  }

  showFolder(folder: string) { this.moveTo({ folder, extras: [], mode: "folder", look: null }); }

  // ---- saved boards ----

  openBoards() { this.leave(); new BoardsModal(this.app, this).open(); }

  // A first name for the board on screen, or "" when there is nothing to save.
  suggestName(): string {
    if (this.mode === "folder") return this.folder === "/" ? "Entire vault" : this.folder.split("/").pop()!;
    if (this.mode === "branch") return this.board().slice(0, 1).map(name).join("") + (this.by ? ` (${this.by.type})` : "");
    return this.board().map(name).join(this.mode === "path" ? " → " : " + ");
  }

  snapshot(title: string, own: OwnLook): SavedBoard {
    const filters = { hidden: this.mode === "path" ? [...this.avoid] : [...this.hidden], tags: this.tagFilterRaw, extra: [...this.branchExtra] };
    const notes = this.mode === "folder" ? [] : this.mode === "branch" ? [this.center!] : this.mains();
    return { name: title, ...own, ...filters, mode: this.mode, notes, folder: this.mode === "folder" ? this.folder : "", expanded: [...this.expanded], by: this.mode === "branch" ? this.by : null, positions: { ...this.look?.positions }, stickies: [...this.stickies.list], stickyGroups: [...this.stickies.groups], drawings: [...this.drawings.list] };
  }

  private nameBoard(title: string, own: OwnLook): SavedBoard {
    this.saveBoard(); // what is still to be saved belongs to the board that was open
    const saved = { ...this.snapshot(title, own), id: newId() };
    this.look = this.lookOf(saved);
    if (this.historyIdx >= 0) this.history[this.historyIdx] = this.place(); // the same board, now with a name
    return saved;
  }

  saveAs(title: string, own: OwnLook): SavedBoard {
    const saved = this.nameBoard(title, own);
    this.lookChanged();
    return saved;
  }

  // Moved cards, sticky notes and drawings need a board to be kept on, so the first one saves it.
  keep(change: Pick<Look, "positions" | "stickies" | "stickyGroups" | "drawings">) {
    const { stickies, stickyGroups = this.stickies.groups } = change;
    if (stickies && !change.drawings && this.drawings.list.length) change = { ...change, drawings: this.drawings.after({ stickies, stickyGroups }) }; // one undo step for both
    if (!this.saved(this.look?.name)) {
      const { conf } = this.plugin;
      const title = freeName(conf.boards, "Untitled board");
      conf.boards = [...conf.boards, this.nameBoard(title, ownLook(this.look ?? {}))];
      void this.plugin.store();
      new Notice(`Saved as "${title}". Rename it under "Save or open a board".`);
      this.host?.titleChanged();
      this.syncToolbar();
    }
    Object.assign(this.look!, change);
    this.host?.stateChanged();
    this.saveBoard(true);
  }

  private get positions(): Positions { return this.look?.positions ?? {}; }

  private resetPositions(keys = Object.keys(this.positions)) {
    this.keep({ positions: Object.fromEntries(Object.entries(this.positions).filter(([k]) => !keys.includes(k))) });
    this.glide(() => this.render(false));
  }

  // The board as a block for a note: by name when it is a saved one, else in full.
  asBlock(): string | null {
    const title = this.suggestName();
    if (!title) return null;
    const saved = this.look && this.plugin.conf.boards.some((b) => b.name === this.look!.name);
    if (saved) return formatBlock(this.look!.name);
    return formatBlock({ ...this.snapshot(title, ownLook(this.look ?? {})), ...(this.mode !== "folder" && { notes: this.board() }) }, (p) => this.app.metadataCache.fileToLinktext(this.app.vault.getFileByPath(p)!, "", true));
  }

  private lookOf(b: SavedBoard): Look {
    const look: Look = { name: b.name, ...ownLook(b), hidden: [...b.hidden], tags: b.tags, extra: [...b.extra], positions: cleanPositions(b.positions), ...cleanLayers(b) };
    this.bases.set(look, b);
    return look;
  }

  // The place a saved board stands for, or why it cannot be shown.
  private placeOf(b: SavedBoard): { place: Partial<Place>; lost: number } | string {
    const there = b.notes.filter((p) => this.plugin.notes.has(p)).length;
    if (b.mode === "folder" ? b.folder !== "/" && !this.app.vault.getFolderByPath(b.folder) : there < (b.mode === "path" ? 2 : 1))
      return b.mode === "path" && there ? `One end of "${b.name}" no longer exists.` : `Nothing on "${b.name}" exists any more.`;
    return { lost: b.notes.length - there, place: { mode: b.mode, folder: b.folder, look: this.lookOf(b), by: b.by ?? null, avoid: [...b.hidden], ...(b.mode === "folder" ? { extras: [] } : { center: b.notes[0], extras: b.notes.slice(1) }) } };
  }

  // For a board that is not loaded yet. Returns why it cannot be shown, or null.
  prepare(b: SavedBoard): string | null {
    const found = this.placeOf(b);
    if (typeof found === "string") return found;
    this.expanded = new Set(b.expanded);
    Object.assign(this, found.place);
    this.hasRestoredState = true;
    return null;
  }

  // From here on what changes is saved by itself.
  openBoard(b: SavedBoard): boolean {
    this.leave();
    b = this.saved(b.name) ?? b;
    const found = this.placeOf(b);
    if (typeof found === "string") { new Notice(found); return false; }
    const { place, lost } = found;
    if (lost) new Notice(`${lost} note${lost === 1 ? "" : "s"} of "${b.name}" no longer exist${lost === 1 ? "s" : ""} and ${lost === 1 ? "is" : "are"} left out.`);
    this.expanded = new Set(b.expanded);
    this.moveTo(place);
    return true;
  }

  boardsEdited(to: Map<string, SavedBoard>) {
    // Opening a board twice gives its places in the history a look each.
    const looks = [...new Set([this.look, ...this.history.map((p) => p.look)])].filter((l): l is Look => !!l && to.has(l.name));
    if (!this.host || !looks.length) return;
    for (const l of looks) { const b = to.get(l.name)!; Object.assign(l, { papers: undefined }, ownLook(b), { name: b.name }); }
    this.lookChanged();
  }

  private lookChanged() {
    this.host?.titleChanged();
    this.saveState();
    this.render(false);
  }

  pickFolder() { new FolderModal(this.app, [...this.plugin.notes.keys()], (f) => this.showFolder(f)).open(); }

  private inFolder(path: string) { return this.folder === "/" || path.startsWith(`${this.folder}/`); }

  // ---- several notes on one board ----

  // The main notes. One whose file is not there, perhaps only until a sync is done, still belongs to the board, but is not on screen.
  private mains() { return [this.center, ...this.extras].filter((p): p is string => !!p); }
  private board() { return this.mains().filter((p) => this.plugin.notes.has(p)); }
  get main(): string | null { return this.board()[0] ?? this.center; }

  add(...paths: string[]) {
    const board = this.mode === "folder" ? [] : this.board();
    if (!board.length) {
      if (paths[0] !== this.center) this.expanded.clear();
      this.moveTo({ mode: "focus", center: paths[0], extras: paths.slice(1), look: null, by: null });
      return;
    }
    const fresh = paths.filter((p) => !board.includes(p));
    if (this.mode === "focus" && !fresh.length) { this.panTo(paths[0]); return; }
    // What was moved by hand, and what lies on the board, can be where the next note would come.
    const taken = this.mode !== "focus" ? [] : [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-node:not(.ct-edge-pill, .ct-hint)")].map((n) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight })).concat(this.drawings.rects());
    // Places it had when it was on this board before no longer fit.
    if (this.look) this.look.positions = Object.fromEntries(Object.entries(this.positions).filter(([k]) => !fresh.includes(k.split("|")[0])));
    const { aside } = (this.arriving = { notes: fresh, taken, aside: {} });
    this.moveTo({ mode: "focus", extras: [...this.extras, ...fresh] });
    this.arriving = null;
    if (this.look && Object.keys(aside).length) this.keep({ positions: { ...this.positions, ...aside } });
  }

  // Notes dragged in from Obsidian's file list join the board; a folder opens as one.
  private bindDrop() {
    const dragged = () => {
      // Not part of the public API. Without it nothing can be dropped, and all else works as before.
      const d = this.app.dragManager?.draggable, items = d?.files ?? [d?.file];
      return { notes: items.filter((f): f is TFile => f instanceof TFile && f.extension === "md"), folder: items.find((f): f is TFolder => f instanceof TFolder) };
    };
    const over = (e: DragEvent) => {
      const { notes, folder } = dragged();
      if (!notes.length && !folder) return;
      e.preventDefault();
      e.stopPropagation(); // the tab would open the note in place of the board
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      this.app.dragManager?.setAction?.(notes.length ? "Add to the board" : "Show this folder");
      this.viewport.addClass("is-drop");
    };
    this.registerDomEvent(this.viewport, "dragenter", over);
    this.registerDomEvent(this.viewport, "dragover", over);
    this.registerDomEvent(this.viewport, "dragleave", (e) => { if (!this.viewport.contains(e.relatedTarget as Node | null)) this.viewport.removeClass("is-drop"); });
    this.registerDomEvent(this.viewport, "drop", (e) => {
      this.viewport.removeClass("is-drop");
      const { notes, folder } = dragged();
      if (!notes.length && !folder) return;
      e.preventDefault();
      e.stopPropagation();
      if (notes.length) this.add(...notes.map((f) => f.path));
      else this.showFolder(folder!.path);
    });
  }

  pickNote() { new NoteModal(this.app, (f) => this.add(f.path)).open(); }

  private removeFromBoard(path: string) {
    const rest = this.mains().filter((p) => p !== path);
    this.moveTo({ center: rest[0] ?? null, extras: rest.slice(1) });
  }

  // A clicked card takes the place of the note it belongs to; the other notes on the board stay.
  // That is looking around, so a saved board is left as it is.
  private focusCard(path: string, owner?: string) {
    const board = this.board();
    if (this.mode !== "focus" || board.length < 2 || !owner) { this.show(path, "focus"); return; }
    if (board.includes(path)) { this.panTo(path); return; }
    const next = board.map((p) => (p === owner ? path : p));
    this.moveTo({ center: next[0], extras: next.slice(1), look: null });
  }

  private panTo(path: string) {
    const el = [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-center")].find((n) => n.dataset.path === path);
    if (el) this.panToEl(el);
  }

  private panToEl(el: HTMLElement) {
    this.world.addClass("ct-smooth");
    window.setTimeout(() => this.world.removeClass("ct-smooth"), 220);
    this.tx = this.viewport.clientWidth / 2 - (el.offsetLeft + el.offsetWidth / 2) * this.scale;
    this.ty = this.viewport.clientHeight / 2 - (el.offsetTop + el.offsetHeight / 2) * this.scale;
    this.userMoved = true;
    this.apply();
  }

  // `changed`: notes with other links, tags or summary. `edited`: notes with other text. `graphs`: before and after.
  update(changed: Set<string>, edited: Set<string>, graphs: GraphIndex[]) {
    if (!this.world) return;
    // A link anywhere can lengthen a branch or shorten a path.
    const far = this.mode === "branch" || this.mode === "path" || !this.shown.size;
    const own = this.mains().some((p) => changed.has(p)); // also one that was not there before
    if (changed.size && (far || own || (this.mode === "folder" && [...changed].some((p) => this.inFolder(p))) || touches(changed, this.shown, graphs))) this.render(false);
    else for (const p of edited) if (this.shown.has(p)) void this.refill(p);
  }

  // Reads one note again. The old text stays until the new one is ready, so nothing flickers.
  private async refill(path: string) {
    const token = this.token;
    for (const el of this.world.querySelectorAll<HTMLElement>(":scope > .ct-card")) {
      const last = [...el.querySelectorAll<HTMLElement>(":scope > .ct-body")].at(-1);
      if (el.dataset.path !== path || !last || last.hasClass("ct-closed") || this.waiting.has(el)) continue;
      const body = createDiv("ct-body markdown-rendered ct-loading");
      last.after(body);
      const part = this.content!.addChild(new Component());
      this.parts.set(body, part);
      await this.fill(path, body, el.hasClass("ct-center"), token, part);
      // Atlas draws its block in steps after the text is there.
      if (body.hasClass("ct-statblock")) await new Promise((r) => window.setTimeout(r, 300));
      if (token !== this.token) return;
      if (!body.isConnected) { this.content!.removeChild(part); continue; } // a newer text got here first
      let top = 0;
      for (const old of [...el.querySelectorAll<HTMLElement>(":scope > .ct-body")]) {
        if (old === body) break;
        if (!old.hasClass("ct-loading")) top = old.scrollTop;
        const gone = this.parts.get(old);
        if (gone && !old.hasClass("ct-loading")) this.content!.removeChild(gone);
        old.remove();
      }
      body.removeClass("ct-loading");
      body.scrollTop = top;
    }
  }

  render(fit: boolean) {
    if (!this.world) return;
    if (this.drag || this.editing) { this.late = this.late || fit; return; } // the card would be gone from under the pointer, or the text field from under the cursor
    this.wear(this.theme);
    Object.assign(this.contentEl.dataset, { ctBg: this.background, ctDensity: this.density, ctNotes: this.look?.papers ?? this.plugin.conf.papers });
    const token = ++this.token;
    this.painters.clear();
    this.shown.clear();
    if (fit) this.needsFit = true;
    this.clearHover();
    this.lazy?.disconnect();
    this.lazy = null;
    if (fit) this.scrolls.clear();
    else this.world.querySelectorAll<HTMLElement>(":scope > .ct-center").forEach((c) => {
      const body = c.querySelector<HTMLElement>(".ct-body");
      if (body?.dataset.loaded) this.scrolls.set(c.dataset.path!, body.scrollTop);
    });
    if (this.content) this.removeChild(this.content);
    this.content = this.addChild(new Component());
    this.world.querySelectorAll(":scope > .ct-node").forEach((n) => n.remove());
    this.svg.empty();
    this.lines = [];
    this.pieces.clear();
    this.syncToolbar();
    this.allBtn.hide();
    const rects: Rect[] = [];

    const members = this.mode === "folder" ? this.folderNotes() : [];
    if (this.mode === "folder" ? !members.length : this.mode === "focus" ? !this.board().length : this.mode === "path" ? this.board().length < 2 : !this.plugin.notes.has(this.center ?? "")) {
      this.status.setText("");
      this.renderLegend(new Map());
      const empty = this.world.createDiv("ct-node ct-empty");
      empty.setText(this.mode === "folder" ? (this.tagFilterRaw.trim() ? "No notes in this folder match the tags." : "No notes to show in this folder.") : this.mode === "path" ? "One end of this path no longer exists." : "Open a note to see its links here.");
      this.updateFind(false);
      this.syncSelection();
      this.syncRecall();
      this.fitToolbar();
      this.drawings.sync();
      this.map?.draw([]);
      this.tx = this.viewport.clientWidth / 2 - 160; this.ty = this.viewport.clientHeight / 2 - 20; this.scale = 1;
      this.apply();
      return;
    }
    if (this.mode === "focus") this.renderFocus(rects, token);
    else if (this.mode === "branch") this.renderBranch(rects, token);
    else if (this.mode === "path") this.renderPath(rects, token);
    else this.renderFolder(rects, members, token);
    this.stickies.draw(rects);
    this.drawings.sync();
    rects.push(...this.drawings.rects());
    this.updateFind(false);
    this.syncSelection();
    this.syncRecall();
    this.syncShared();
    this.fitToolbar();
    this.drawMap();
    if (this.needsFit && this.viewport.clientWidth > 50 && this.viewport.clientHeight > 50) { this.fit(rects); this.needsFit = false; }
    else this.apply();
  }

  drawMap() {
    this.map?.draw([...this.world.querySelectorAll<HTMLElement>(":scope > .ct-card, :scope > .ct-deck, :scope > .ct-sgroup, :scope > .ct-sticky")].map((c) => ({ rect: { x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight }, main: c.matches(".ct-center, .ct-root"), paper: c.matches(".ct-sticky, .ct-sgroup") ? getComputedStyle(c).getPropertyValue("--ct-paper") : undefined, frame: c.matches(".ct-sgroup:not(.is-folded)") })));
  }

  private resized() {
    if (!this.viewport.clientWidth) return; // a tab in the background has no size
    if (!this.legendChosen) this.setLegend(this.viewport.clientWidth >= LEGEND_FROM);
    else this.fitToolbar();
    if (this.needsFit) this.render(false);
    else if (!this.userMoved) this.fit();
    else this.apply(); // the minimap shows how much fits in the pane
  }

  // ---- focus view: the open note in the middle, grouped links around it ----

  private renderFocus(rects: Rect[], token: number) {
    const s = this.plugin.conf;
    const board = this.board();
    const onBoard = new Set(board);
    const filter = parseTagFilter(this.tagFilterRaw);
    const counts = new Map<string, number>();
    const count = (type: string, n: number) => counts.set(type, (counts.get(type) ?? 0) + n);
    let total = 0;
    const stars = board.map((center): Star & { all: NeighborGroup[] } => {
      // Links between two main notes are drawn as arcs, so they are left out of the groups.
      const all = neighbors(this.plugin.graph, center, new Set())
        .map((g) => ({ ...g, items: g.items.filter((i) => !onBoard.has(i.path)) })).filter((g) => g.items.length);
      for (const g of all) count(g.type, g.items.length);
      const groups: NeighborGroup[] = all.filter((g) => !this.hidden.includes(g.type))
        .map((g) => ({ ...g, items: g.items.filter((i) => this.matches(i.path, filter)) })).filter((g) => g.items.length);
      total += groups.reduce((t, g) => t + g.items.length, 0);
      // Cards taken out of their group stand on their own.
      const out = (g: NeighborGroup, i: NeighborGroup["items"][number]) => `${center}|${g.id}|${i.path}` in this.positions;
      const loose = groups.flatMap((g) => g.items.filter((i) => out(g, i)).map((item) => ({ g, item })));
      return { center, all, loose, groups: loose.length ? groups.map((g) => ({ ...g, items: g.items.filter((i) => !out(g, i)) })).filter((g) => g.items.length) : groups };
    });
    const cross = board.length > 1 ? boardCrossEdges(this.plugin.graph, board, new Set()) : [];
    for (const e of cross) count(e.type, 1);

    // What a neighbor is linked to beyond the board. Blocks in notes and recall stay with the first ring.
    const first = new Set([...board, ...stars.flatMap((st) => [...st.groups.flatMap((g) => g.items.map((i) => i.path)), ...st.loose.map((l) => l.item.path)])]);
    const hidden = new Set(this.hidden);
    const beyond = (path: string, skip = hidden) => (!this.host || this.recall ? [] : neighbors(this.plugin.graph, path, skip))
      .map((g) => ({ ...g, items: g.items.filter((i) => !first.has(i.path) && this.matches(i.path, filter)) })).filter((g) => g.items.length);

    // Open peeks count in the list as well, before hidden types are left out, so a type seen only there can be turned back on.
    for (const st of stars) {
      const drawn = st.groups.flatMap((g) => g.items.slice(0, slots(g.items.length, this.expanded.has(`${st.center}|${g.id}`), s.foldAt).cards).map((item) => ({ g, item })));
      for (const { g, item } of [...drawn, ...st.loose]) if (this.peeked.has(`${st.center}|${g.id}|${item.path}`)) for (const pg of beyond(item.path, new Set())) count(pg.type, pg.items.length);
    }

    const cards = stars.reduce((t, st) => t + 1 + st.loose.length + st.groups.reduce((n, g) => n + (this.expanded.has(`${st.center}|${g.id}`) ? g.items.length : Math.min(g.items.length, s.foldAt)), 0), 0);
    this.fillLazily(cards);
    const mids = new Map<string, Rect>();
    const auto: Rect[] = []; // where everything would be if nothing had been moved
    for (const st of stars) {
      const mid = this.renderStar(st, beyond, rects, auto, token);
      mids.set(st.center, mid);
      const crossing = cross.filter((e) => e.from === st.center || e.to === st.center);
      if (st.groups.length || st.loose.length || crossing.some((e) => !this.hidden.includes(e.type))) continue;
      this.emptyHint(mid, [...st.all.map((g) => g.type), ...crossing.map((e) => e.type)]);
    }
    this.renderArcs(cross.filter((e) => !this.hidden.includes(e.type)), mids, rects);

    this.renderLegend(counts, (t) => !this.hidden.includes(t), (t, on) => this.setHidden(on ? this.hidden.filter((x) => x !== t) : [...this.hidden, t]));
    const links = total ? `${total} linked note${total === 1 ? "" : "s"}` : stars.some((st) => st.all.length) ? "All links hidden" : "No links yet";
    this.status.setText(board.length > 1 ? `${board.length} notes on the board` : links);
  }

  // `hidden` lists the link types this note does have, when a filter hides them all.
  private emptyHint(mid: Rect, hidden: string[]) {
    const hint = this.world.createDiv("ct-node ct-hint");
    [...this.pieces.values()].find((p) => p.rect === mid)?.els.push(hint);
    Object.assign(hint.style, { left: `${mid.x}px`, top: `${mid.y + mid.h + 16}px`, width: `${mid.w}px` });
    if (!hidden.length) { hint.setText(!this.canEdit ? "No links yet." : "No links yet. Drag the dot on a card's edge onto another card to link them, or onto an empty spot for a new note."); return; }
    hint.createDiv({ text: "All linked notes are hidden by active filters." });
    hint.createEl("button", { text: "Clear filters" }).onclick = async () => {
      this.tagFilterRaw = "";
      this.saveState();
      await this.setHidden(this.hidden.filter((t) => !hidden.includes(t)));
    };
  }

  // Links between the main notes of a board, as labelled arcs over everything else.
  private renderArcs(edges: Edge[], mids: Map<string, Rect>, rects: Rect[]) {
    if (!edges.length) return;
    const below = [...rects];
    const lanes = new Map<string, number>();
    const drawn = new Set<Edge>();
    for (const e of edges) {
      if (drawn.has(e)) continue;
      // The same type both ways is one arc with an arrow at each end.
      const back = edges.find((o) => o.type === e.type && o.from === e.to && o.to === e.from);
      if (back) drawn.add(back);
      const pair = [e.from, e.to].sort().join("|"); // both directions share one set of lanes
      const lane = lanes.get(pair) ?? 0;
      lanes.set(pair, lane + 1);
      const ends = [mids.get(e.from)!, mids.get(e.to)!];
      const curve = () => boardConnector(ends[0], ends[1], Math.min(...below.map((r) => r.y)), lane);
      const c = curve();
      const pill = this.pill(c.label, e, back);
      this.line(ends, curve, e.type, back ? "both" : "end", { from: e.from, to: e.to, type: e.type }, (n) => this.setAt(pill, n.label)).always = true; // over every card, whichever moves
      rects.push({ x: c.label[0] - 50, y: c.label[1] - 12, w: 100, h: 24 });
    }
  }

  // The name of a link on its line, with the menu to change or remove it.
  private pill(at: number[], e: Edge, back?: Edge) {
    const pill = this.world.createDiv({ cls: "ct-node ct-edge-pill", text: e.type });
    this.setAt(pill, at);
    pill.style.setProperty("--ct-color", this.plugin.color(e.type));
    Object.assign(pill.dataset, { from: e.from, to: e.to, type: e.type });
    pill.title = `${name(e.from)} ${back ? "↔" : "→"} ${name(e.to)}`;
    if (this.host) pill.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      if (!this.canEdit) return;
      const menu = new Menu();
      this.edgeItems(menu, ev, e, !!back);
      if (back) { menu.addSeparator(); this.edgeItems(menu, ev, back, true); }
      menu.showAtMouseEvent(ev);
    });
    return pill;
  }

  private setAt(el: HTMLElement, at: number[]) { Object.assign(el.style, { left: `${at[0]}px`, top: `${at[1]}px` }); }

  // ---- path view: the shortest way from one note to another ----

  private renderPath(rects: Rect[], token: number) {
    const [start, goal] = this.board();
    const path = shortestPath(this.plugin.graph, start, goal, new Set(this.avoid));
    const counts = new Map<string, number>(this.avoid.map((t) => [t, 0]));
    for (const e of path ?? []) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    // Unchecking a type looks for a way around it.
    this.renderLegend(counts, (t) => !this.avoid.includes(t), (t, on) => {
      this.avoid = on ? this.avoid.filter((x) => x !== t) : [...this.avoid, t];
      if (this.historyIdx >= 0) this.history[this.historyIdx] = this.place();
      this.saveState();
      this.needsFit = true;
    });
    const nodes = [start];
    for (const e of path ?? []) nodes.push(e.from === nodes.at(-1) ? e.to : e.from);
    if (!path) nodes.push(goal);
    const { metrics, treeCardH } = metricsFor(this.density);
    const at = pathLayout(nodes.length, metrics.cardW, treeCardH).map((r, i) => this.placed(nodes[i], r));
    nodes.forEach((p, i) => { this.movable(this.card(p, at[i], i === 0 || i === nodes.length - 1 ? "root" : "branch", token), p, at[i]); rects.push(at[i]); });
    if (!path) {
      this.status.setText("No connection");
      const hint = this.world.createDiv({ cls: "ct-node ct-hint", text: "No way between these notes without the unchecked link types." });
      const r = { x: at[0].x, y: at[0].h + 16, w: at[1].x + at[1].w - at[0].x, h: 20 };
      Object.assign(hint.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px` });
      rects.push(r);
      return;
    }
    this.status.setText(`${path.length} step${path.length === 1 ? "" : "s"}`);
    path.forEach((e, i) => {
      const curve = () => connector(at[i], at[i + 1]);
      const middle = (c: Curve) => bezierPoint(c.start, c.c1, c.c2, c.end, 0.5);
      const pill = this.pill(middle(curve()), e);
      this.line([at[i], at[i + 1]], curve, e.type, e.to === nodes[i + 1] ? "end" : "start", { from: e.from, to: e.to, type: e.type }, (c) => this.setAt(pill, middle(c)));
    });
  }

  private matches(path: string, filter: TagFilter) { return matchesTagFilter(this.plugin.notes.get(path)?.tags ?? [], filter); }

  // The notes the tag filter chooses from. Main notes always stay, so their tags are left out.
  private filterable(): string[] {
    if (this.mode === "folder") return [...this.plugin.notes.keys()].filter((p) => this.inFolder(p));
    if (this.mode === "branch") return this.center ? [...descendants(this.plugin.graph, this.center, this.limit, this.by?.type, this.by?.dir).children.keys()].filter((p) => p !== this.center) : [];
    const board = this.board();
    const linked = board.flatMap((c) => neighbors(this.plugin.graph, c, new Set(this.hidden)).flatMap((g) => g.items.map((i) => i.path)));
    return [...new Set(linked)].filter((p) => !board.includes(p));
  }

  // One note with its groups, placed to the right of whatever is already on the board. Returns where the note is.
  // `auto` collects where things would be if nothing had been moved, so moving one note leaves the next where it is.
  private renderStar({ center, groups, loose }: Star, beyond: (path: string) => NeighborGroup[], rects: Rect[], auto: Rect[], token: number): Rect {
    const s = this.plugin.conf;
    const { metrics } = metricsFor(this.density);
    const key = (g: NeighborGroup) => `${center}|${g.id}`;
    const vh = this.viewport.clientHeight || 700;
    const centerH = Math.round(Math.min(640, Math.max(280, vh * 0.6)));
    const layout = focusLayout(this.isDrawing(center) ? 900 : 440, centerH, groups.map((g) => ({ id: g.id, count: g.items.length, expanded: this.expanded.has(key(g)), role: g.role })), s.foldAt, metrics);
    const inner = bounds([layout.center, ...layout.groups.map((b) => b.rect)]);
    const groupOf = (box: GroupBox) => groups.find((x) => x.id === box.id)!;
    // The cards that have more links to show, each with the side of the board it faces.
    const peeksOf = (g: NeighborGroup, cards: Rect[], side: Side): Peek[] => cards.map((anchor, i) => ({ id: `${key(g)}|${g.items[i].path}`, path: g.items[i].path, group: key(g), side, anchor, links: beyond(g.items[i].path) })).filter((p) => p.links.length);
    const ring = (around: Rect, peeks: Peek[]) => peekLayout(around, peeks.filter((p) => this.peeked.has(p.id)).map((p) => ({ ...p, groups: p.links.map((g) => ({ id: g.id, count: g.items.length, expanded: this.expanded.has(`${p.id}|${g.id}`) })) })), s.foldAt, metrics);
    const still = layout.groups.filter((box) => !(key(groupOf(box)) in this.positions)).flatMap((box) => {
      const g = groupOf(box);
      return peeksOf(g, box.cards, g.role === "parent" ? "top" : g.role === "child" ? "bottom" : box.rect.x < layout.center.x ? "left" : "right");
    });
    const second = ring(inner, still);
    const own = bounds([inner, ...[...second.values()].flat().map((b) => b.rect)]);
    const before = auto.length ? bounds(auto) : null;
    const next = before ? before.x + before.w + BOARD_GAP - own.x : 0;
    let [dx, dy] = this.positions[`${center}|star`] ?? [next, 0];
    if (this.arriving?.notes.includes(center)) {
      dx = clearOf(own, next, this.arriving.taken, BOARD_GAP);
      if (dx !== Math.round(next)) this.arriving.aside[`${center}|star`] = [dx, 0];
      else dx = next;
    }
    this.stars.set(center, [dx, dy]);
    auto.push(shifted(own, dx, dy));
    const shiftBox = (b: GroupBox, x: number, y: number): GroupBox => ({ ...b, rect: shifted(b.rect, x, y), cards: b.cards.map((r) => shifted(r, x, y)), deck: shifted(b.deck, x, y) });
    const mid = this.placed(`${center}|center`, shifted(layout.center, dx, dy));

    // From here on everything is where it is drawn. What was moved has its second ring around itself.
    const boxes = layout.groups.map((box) => { const to = this.placed(key(groupOf(box)), shifted(box.rect, dx, dy)); return shiftBox(box, to.x - box.rect.x, to.y - box.rect.y); });
    const singles = loose.map(({ g, item }) => ({ g, item, rect: this.placed(`${key(g)}|${item.path}`, { x: 0, y: 0, w: metrics.cardW, h: metrics.cardH }) }));
    const rings = new Map([...second].map(([id, list]) => [id, list.map((b) => shiftBox(b, dx, dy))]));
    const peeks = still.map((p) => ({ ...p, anchor: shifted(p.anchor, dx, dy) }));
    const around = (rect: Rect, own: Peek[]) => { peeks.push(...own); for (const [id, list] of ring(rect, own)) rings.set(id, list); };
    for (const box of boxes) { const g = groupOf(box); if (key(g) in this.positions) around(box.rect, peeksOf(g, box.cards, sideOf(box.rect, mid))); }
    for (const { g, item, rect } of singles) around(rect, peeksOf({ ...g, items: [item] }, [rect], sideOf(rect, mid)));

    const midPiece = this.movable(this.card(center, mid, "center", token), `${center}|center`, mid);
    rects.push(mid);
    // Moved boxes can be on any side of each other.
    const facing = (r: Rect) => (["left", "right"].includes(sideOf(r, mid)) ? "horizontal" : "vertical");
    const axis = (g: NeighborGroup, r: Rect) => (this.isMoved(midPiece.key) || this.isMoved(key(g)) ? facing(r) : g.role === "other" ? "horizontal" : "vertical");
    const cards = new Map<string, Piece>(); // by the id their second ring has
    const place = (g: NeighborGroup, item: NeighborGroup["items"][number], r: Rect, home?: Home) => {
      const el = this.card(item.path, r, "neighbor", token, item.edge, g.type, center, item.back);
      const piece = this.movable(el, `${key(g)}|${item.path}`, r, home);
      cards.set(piece.key, piece);
      return piece;
    };
    const single = (g: NeighborGroup, path: string, r: Rect) => this.line([mid, r], () => connector(mid, r, facing(r)), g.type, this.arrowOf(g), { from: center, to: path });

    for (const box of boxes) {
      const g = groupOf(box), { rect } = box;
      rects.push(rect);
      this.line([mid, rect], () => connector(mid, rect, axis(g, rect)), g.type, this.arrowOf(g), { from: center, group: key(g) });
      const frame = this.movable(this.groupFrame(g, rect, key(g), box.hidden > 0 || this.expanded.has(key(g))), key(g), rect);
      box.cards.forEach((r, i) => {
        const piece = place(g, g.items[i], r, { frame: rect, line: () => single(g, g.items[i].path, r) });
        piece.el.dataset.group = key(g);
        frame.parts.push(piece);
      });
      if (box.deck) frame.els.push(this.deck(g, box.deck, key(g), box.hidden));
    }
    for (const { g, item, rect } of singles) {
      rects.push(rect);
      single(g, item.path, rect);
      const frame = boxes.find((b) => b.id === g.id)?.rect;
      place(g, item, rect, frame && { frame });
    }

    for (const p of peeks) for (const box of rings.get(p.id) ?? []) {
      const g = p.links.find((x) => x.id === box.id)!;
      const group = `${p.id}|${g.id}`;
      const { rect } = box;
      const owner = cards.get(p.id)!;
      rects.push(rect);
      this.line([owner.rect, rect], () => connector(owner.rect, rect, p.side === "left" || p.side === "right" ? "horizontal" : "vertical"), g.type, this.arrowOf(g), { from: p.path, group });
      const drawn = [this.groupFrame(g, rect, group, box.hidden > 0 || this.expanded.has(group)), ...box.cards.map((r, i) => {
        const card = this.card(g.items[i].path, r, "neighbor", token, g.items[i].edge, g.type, center, g.items[i].back);
        card.dataset.group = group;
        return card;
      })];
      if (box.deck) drawn.push(this.deck(g, box.deck, group, box.hidden));
      for (const el of drawn) el.addClass("ct-tier-2");
      owner.els.push(...drawn);
      owner.rects.push(rect);
      owner.ring = true;
    }
    for (const p of peeks) cards.get(p.id)!.els.push(this.peekButton(p, p.anchor));
    return mid;
  }

  // The arrow points at the note that holds the link: "A prerequisite: B" reads as B → A.
  private arrowOf(g: NeighborGroup) { return this.plugin.arrowed(g.type) ? ({ out: "start", in: "end", both: "both" } as const)[g.dir] : null; }

  // On the outer edge of a card, and low enough on it to leave the dot for drawing links free.
  private peekButton({ id, path, group, side, links }: Peek, r: Rect) {
    const open = this.peeked.has(id);
    const n = new Set(links.flatMap((g) => g.items.map((i) => i.path))).size;
    const b = this.world.createEl("button", { cls: "ct-node ct-fold-btn ct-peek-btn", text: open ? "−" : `+${n}` });
    b.dataset.card = path;
    b.setAttr("aria-label", open ? `Hide what ${name(path)} is linked to` : `Show ${n} more note${n === 1 ? "" : "s"} linked to ${name(path)}`);
    b.setAttr("aria-expanded", String(open));
    const x = side === "left" ? r.x : side === "right" ? r.x + r.w : r.x + r.w / 2;
    const y = side === "top" ? r.y : side === "bottom" ? r.y + r.h : r.y + r.h - 5;
    this.setAt(b, [x, y]);
    b.onclick = () => this.keepPlace((c) => c.dataset.path === path && c.dataset.group === group, () => {
      if (this.peeked.delete(id)) for (const k of this.expanded) { if (k.startsWith(`${id}|`)) this.expanded.delete(k); }
      else this.peeked.add(id);
    });
    return b;
  }

  private groupFrame(g: NeighborGroup, r: Rect, key: string, foldable: boolean) {
    const el = this.node("ct-group", r);
    el.dataset.group = key;
    el.style.setProperty("--ct-color", this.plugin.color(g.type));
    const label = g.role === "parent" ? (g.items.length > 1 ? "parents" : "parent") : g.role === "child" ? "children" : `${{ in: "← ", both: "↔ ", out: "" }[g.dir]}${g.type}`;
    const tab = el.createDiv("ct-tab");
    tab.createSpan({ text: label });
    tab.createSpan({ cls: "ct-count", text: String(g.items.length) });
    tab.title = g.dir === "both" ? `Each of these notes lists the other under ${g.type}` : g.dir === "in" && g.role === "other" ? `Notes that list this one under ${g.type}` : `${g.type} links`;
    if (foldable && this.expanded.has(key)) {
      const fold = tab.createEl("button", { cls: "ct-fold", text: "Fold" });
      fold.onclick = () => { this.expanded.delete(key); this.saveState(); this.render(false); };
    }
    return el;
  }

  private deck(g: NeighborGroup, r: Rect, key: string, hidden: number) {
    // The stack's offset copies need 8px, so the front card is that much smaller than its slot.
    const el = this.node("ct-deck", { ...r, w: r.w - 8, h: r.h - 8 }, "button") as HTMLButtonElement;
    el.dataset.group = key;
    el.style.setProperty("--ct-color", this.plugin.color(g.type));
    el.createDiv({ cls: "ct-deck-count", text: `+${hidden}` });
    el.createDiv({ cls: "ct-deck-names", text: g.items.slice(-hidden).slice(0, 3).map((i) => name(i.path)).join(", ") + (hidden > 3 ? "…" : "") });
    el.title = `Show all ${g.items.length}`;
    this.fold(el, g.items.slice(-hidden).map((i) => i.path));
    el.onclick = () => { this.expanded.add(key); this.saveState(); this.render(false); };
    return el;
  }

  // ---- branch view: everything below the note, as a top-down tree ----

  private renderBranch(rects: Rect[], token: number) {
    const all = descendants(this.plugin.graph, this.center!, this.limit, this.by?.type, this.by?.dir);
    const filter = parseTagFilter(this.tagFilterRaw);
    const pruned = filter.include.length || filter.exclude.length ? pruneBranch(all, (p) => this.matches(p, filter)) : null;
    const br = pruned?.branch ?? all;
    const found = pruned?.matched.size;
    if (found !== undefined) this.status.setText(found ? `${found} note${found === 1 ? "" : "s"} match the tags${br.truncated ? ` in the first ${BRANCH_LIMIT}` : ""}` : "No notes in this branch match the tags");
    else this.status.setText(br.truncated ? `Showing the first ${BRANCH_LIMIT} notes of this branch` : `${br.count - 1} note${br.count === 2 ? "" : "s"} ${this.by ? `along ${this.by.dir === "in" ? "← " : ""}${this.by.type}` : "below"}`);
    if (br.truncated) this.allBtn.show();
    const { metrics, treeCardH } = metricsFor(this.density);
    const { children, below } = this.foldTree(br.children);
    this.renderTree(branchLayout(this.center!, children, metrics.cardW, treeCardH), rects, token, pruned?.matched, this.by);
    this.foldButtons(br.children, below);
    if (all.count > 1) return;
    const root = rects[0];
    const hint = this.world.createDiv({ cls: "ct-node ct-hint", text: this.by ? `No notes along ${this.by.type} from here.` : "No notes below this one: none names it as its parent." });
    Object.assign(hint.style, { left: `${root.x + root.w / 2 - 150}px`, top: `${root.y + root.h + 16}px`, width: "300px" });
    if (this.host) hint.createDiv().createEl("button", { text: "Show its links" }).onclick = () => this.show(this.center, "focus");
  }

  // ---- folder view: every note of a folder, as trees ----

  private folderNotes() {
    const filter = parseTagFilter(this.tagFilterRaw);
    return [...this.plugin.notes.keys()].filter((p) => this.inFolder(p) && this.matches(p, filter)).sort();
  }

  private renderFolder(rects: Rect[], members: string[], token: number) {
    const f = forest(this.plugin.graph, members, this.limit);
    const where = this.folder === "/" ? "the vault" : this.folder.split("/").pop();
    this.status.setText(f.truncated ? `First ${BRANCH_LIMIT} of ${members.length} notes in ${where}` : `${members.length} note${members.length === 1 ? "" : "s"} in ${where}`);
    if (f.truncated) this.allBtn.show();
    const { metrics, treeCardH } = metricsFor(this.density);
    const { children, below } = this.foldTree(f.children);
    this.renderTree(forestLayout(f.lone, f.roots, children, metrics.cardW, treeCardH), rects, token);
    this.foldButtons(f.children, below);
  }

  private fold(el: Element, hidden: string[]) {
    this.folded.set(el, hidden);
    for (const p of hidden) this.shown.add(p);
  }

  private foldTree(children: Map<string, string[]>) { return collapseTree(children, (p) => this.expanded.has(`${p}|below`)); }

  // A button on the bottom edge of every card that has notes below it.
  private foldButtons(children: Map<string, string[]>, below: Map<string, string[]>) {
    for (const card of this.world.querySelectorAll<HTMLElement>(":scope > .ct-card")) {
      const path = card.dataset.path!;
      if (!children.get(path)?.length) continue;
      const hidden = below.get(path);
      const b = this.world.createEl("button", { cls: "ct-node ct-fold-btn", text: hidden ? `+${hidden.length}` : "−" });
      b.setAttr("aria-label", hidden ? `Show ${hidden.length} note${hidden.length === 1 ? "" : "s"} below ${name(path)}` : `Fold the notes below ${name(path)}`);
      b.setAttr("aria-expanded", String(!hidden));
      Object.assign(b.style, { left: `${card.offsetLeft + card.offsetWidth / 2}px`, top: `${card.offsetTop + card.offsetHeight}px` });
      b.dataset.below = `${path}|below`;
      this.pieces.get(card)?.els.push(b);
      if (hidden) this.fold(b, hidden);
      b.onclick = () => this.toggleBelow(b.dataset.below!);
    }
  }

  private toggleBelow(key: string) {
    const [path] = key.split("|below");
    this.keepPlace((c) => c.dataset.path === path, () => { if (!this.expanded.delete(key)) this.expanded.add(key); });
  }

  // Draws the board again after a change, with the clicked card where it was on screen.
  private keepPlace(isCard: (c: HTMLElement) => boolean, change: () => void) {
    const at = () => [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-card")].find(isCard);
    const before = at();
    const [x, y] = [before?.offsetLeft ?? 0, before?.offsetTop ?? 0];
    change();
    this.saveState();
    this.render(false);
    const after = at();
    if (after) { this.tx -= (after.offsetLeft - x) * this.scale; this.ty -= (after.offsetTop - y) * this.scale; this.userMoved = true; this.apply(); }
  }

  private renderTree({ nodes, links, frames }: BranchLayout, rects: Rect[], token: number, matched?: Set<string>, by?: By | null) {
    this.fillLazily(nodes.size);
    // Moved notes stand where they were put. One from a packed grid leaves it, and gets a line of its own.
    const moved = (p: string) => p in this.positions;
    const packs = frames.map((f) => {
      const rect = this.placed(`${f.parent}|frame`, f.rect);
      for (const m of f.members) nodes.set(m, shifted(nodes.get(m)!, rect.x - f.rect.x, rect.y - f.rect.y));
      return { parent: f.parent, rect, members: f.members.filter((m) => !moved(m)), all: f.members };
    });
    for (const [p, r] of nodes) if (moved(p)) nodes.set(p, this.placed(p, r));
    frames = packs.filter((f) => f.members.length);
    links = [...links, ...packs.flatMap((f) => f.all.filter(moved).map((m): [string, string] => [f.parent, m]))];
    // Legend: link types between the notes shown; parent lines are always drawn.
    const inside = [...nodes.keys()].flatMap((p) => (this.plugin.graph.out.get(p) ?? []).filter((e) => nodes.has(e.to)));
    const line = by?.type ?? "parent";
    const others = inside.filter((e) => e.type !== line);
    const counts = new Map<string, number>();
    for (const e of others) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    this.renderLegend(counts, (t) => this.branchExtra.includes(t), (t, on) => { this.branchExtra = on ? [...this.branchExtra, t] : this.branchExtra.filter((x) => x !== t); this.saveState(); });

    // The arrow points at the note that holds the link, as everywhere else.
    const out = by?.dir === "out";
    const lineArrow = this.plugin.arrowed(line) ? (out ? "start" : "end") : null;
    const link = (p: string, c: string) => {
      const a = nodes.get(p)!, b = nodes.get(c)!;
      return this.line([a, b], () => connector(a, b), line, lineArrow, out ? { from: p, to: c } : { from: c, to: p });
    };
    for (const [p, c] of links) link(p, c);
    const frameOf = new Map<string, Piece>();
    for (const f of frames) {
      const group = `${f.parent}|frame`;
      const owner = nodes.get(f.parent)!;
      this.line([owner, f.rect], () => connector(owner, f.rect), line, lineArrow, { from: f.parent, group });
      const el = this.node("ct-group", f.rect);
      el.style.setProperty("--ct-color", this.plugin.color(line));
      el.dataset.group = group;
      const frame = this.movable(el, group, f.rect);
      for (const m of packs.find((p) => p.parent === f.parent)!.all) frameOf.set(m, frame);
      rects.push(f.rect);
    }
    const arcs: { y: number; x0: number; x1: number; lane: number }[] = [];
    // A note that is reached twice has one place in the tree; its other links of that type are drawn across.
    const drawn = new Set([...links, ...frames.flatMap((f) => f.members.map((m) => [f.parent, m]))].map(([p, c]) => (out ? `${p}\0${c}` : `${c}\0${p}`)));
    const again = by ? inside.filter((e) => e.type === line && !drawn.has(`${e.from}\0${e.to}`)) : [];
    for (const e of [...again, ...others.filter((e) => this.branchExtra.includes(e.type))]) {
      const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
      let lane = 0;
      if (skipsCards(a, b)) {
        // Arcs of one row that share some width get lanes of their own.
        const arc = { y: a.y, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), lane };
        const taken = new Set(arcs.filter((o) => o.y === arc.y && o.x0 < arc.x1 && arc.x0 < o.x1).map((o) => o.lane));
        while (taken.has(lane)) lane++;
        arcs.push({ ...arc, lane });
      }
      this.line([a, b], () => treeCrossConnector(a, b, lane), e.type, this.plugin.arrowed(e.type) ? "start" : null, { from: e.from, to: e.to });
    }
    const groupOf = new Map(frames.flatMap((f) => f.members.map((m) => [m, `${f.parent}|frame`] as const)));
    for (const [p, r] of nodes) {
      const el = this.card(p, r, this.mode === "branch" && p === this.center ? "root" : "branch", token);
      if (this.mode === "folder" && !this.inFolder(p)) el.addClass("ct-outside");
      if (matched && !matched.has(p)) el.addClass("ct-ancestor-muted");
      const group = groupOf.get(p);
      if (group) el.dataset.group = group;
      const frame = frameOf.get(p);
      const piece = this.movable(el, p, r, frame && { frame: frame.rect, line: group ? () => link(group.slice(0, -"|frame".length), p) : undefined });
      if (group) frame!.parts.push(piece);
      rects.push(r);
    }
  }

  // ---- cards ----

  private card(path: string, r: Rect, kind: "center" | "neighbor" | "branch" | "root", token: number, edge?: Edge, type?: string, owner?: string, back?: Edge) {
    const el = this.node(`ct-card ct-${kind}`, r);
    el.dataset.path = path;
    this.shown.add(path);
    el.tabIndex = 0;
    if (type) el.style.setProperty("--ct-color", this.plugin.color(type));
    const info = this.plugin.notes.get(path);
    const density = this.density;
    const title = el.createDiv("ct-title");
    title.title = path;
    const cls = this.plugin.classes.get(info?.cls ?? "");
    if (cls) {
      const mark = title.createSpan({ cls: "ct-class", attr: { "aria-label": name(info!.cls!) } });
      mark.style.setProperty("--ct-class", cls.color);
      setIcon(mark, cls.icon);
      if (!mark.hasChildNodes()) mark.addClass("ct-class-dot"); // no icon set, or not one Obsidian knows
    }
    const picture = density === "rich" && !this.recall && kind !== "center" ? this.picturePath(path) : null;
    if (picture) title.createEl("img", { cls: "ct-thumb", attr: { src: picture, alt: "", loading: "lazy", draggable: "false" } });
    title.createSpan({ cls: "ct-name", text: name(path) });
    if (density === "rich" && !this.recall && kind !== "center" && info?.badges.length) {
      const badges = el.createDiv("ct-badges");
      for (const b of info.badges) badges.createSpan({ cls: "ct-badge", text: b, title: b });
    }
    const load = (body: HTMLElement) => {
      const fill = () => this.fill(path, body, kind === "center", token);
      if (this.lazy) { this.waiting.set(el, fill); this.lazy.observe(el); }
      else void fill();
    };
    if (this.recall) {
      const paint = () => this.paintRecall(el, path, load);
      this.painters.set(path, [...(this.painters.get(path) ?? []), paint]);
      paint();
    } else if (density !== "compact" || kind === "center") load(el.createDiv("ct-body markdown-rendered")); // compact: titles only, so the note is not even read

    // Obsidian decides whether Ctrl is needed, from the settings of its Page preview plugin.
    if (kind !== "center" && !this.recall) el.addEventListener("mouseover", (e) => {
      if (el.contains(e.relatedTarget as Node | null)) return; // only moved around inside the card
      this.app.workspace.trigger("hover-link", { event: e, source: VIEW_TYPE, hoverParent: this, targetEl: el, linktext: path, sourcePath: this.center ?? path });
    });

    if (!this.host) {
      // Inside a note a card is a link: one click opens it.
      const open = (e: MouseEvent | KeyboardEvent) => {
        const a = (e.target as HTMLElement).closest("a");
        if (a && !a.hasClass("internal-link")) return;
        e.preventDefault();
        e.stopPropagation();
        void this.app.workspace.openLinkText(a ? a.dataset.href ?? a.getText() : path, a ? path : "", Keymap.isModEvent(e));
      };
      el.addEventListener("click", open);
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(e); });
      return el;
    }

    if (this.canEdit) {
      const handle = el.createDiv("ct-handle");
      handle.title = "Drag onto another card to link them, or onto an empty spot for a new note";
      handle.addEventListener("pointerdown", (e) => this.startConnect(e, path, r));
    }

    el.addEventListener("mousedown", (e) => { if (e.shiftKey) e.preventDefault(); }); // no text selection while picking cards
    el.addEventListener("click", (e) => {
      if (e.shiftKey) { e.preventDefault(); window.clearTimeout(this.clickTimer); this.toggleSelected(path); return; }
      const a = (e.target as HTMLElement).closest("a");
      if (a?.hasClass("internal-link")) { e.preventDefault(); void this.app.workspace.openLinkText(a.dataset.href ?? a.getText(), path); return; }
      if (a || (e.target as HTMLElement).closest(".ct-handle, .ct-marks")) return;
      window.clearTimeout(this.clickTimer);
      // An opened main card is there to be read: only its title closes it.
      if (this.recall) { if (kind !== "center" || !this.revealed.has(path) || (e.target as HTMLElement).closest(".ct-title")) this.toggleRevealed(path); return; }
      if (kind === "center") return;
      // Wait a moment so a double click can open the note instead of re-centering.
      this.clickTimer = window.setTimeout(() => this.focusCard(path, owner), 220);
    });
    el.addEventListener("dblclick", (e) => { if (e.shiftKey || (e.target as HTMLElement).closest(".ct-marks")) return; window.clearTimeout(this.clickTimer); this.openNote(path); });
    el.addEventListener("keydown", (e) => {
      if (e.key === " " && e.target === el) { e.preventDefault(); this.recall ? this.toggleRevealed(path) : this.toggleSelected(path); return; }
      if (e.key !== "Enter" || (e.target as HTMLElement).closest("button")) return;
      e.preventDefault();
      if (e.shiftKey) this.openNote(path);
      else if (kind !== "center") this.focusCard(path, owner);
    });
    el.addEventListener("contextmenu", (e) => this.cardMenu(e, path, this.pieces.get(el)?.key, edge, back));
    return el;
  }

  private toggleShared() {
    this.shared = !this.shared;
    const n = this.syncShared();
    if (!this.shared) return;
    if (n) new Notice(`${n} note${n === 1 ? "" : "s"} in common.`);
    else { this.shared = false; this.syncShared(); new Notice("These notes have nothing in common here."); }
  }

  // Marks the notes that hang on more than one main note, with their frames and lines. Returns how many there are on screen.
  private syncShared(): number {
    this.world.querySelectorAll(".is-shared").forEach((n) => n.removeClass("is-shared"));
    const on = this.shared && this.mode === "focus" && this.board().length > 1;
    this.world.toggleClass("has-shared", on);
    this.sharedBtn?.toggleClass("is-active", on);
    this.sharedBtn?.setAttr("aria-pressed", String(on));
    if (!on) return 0;
    const both = sharedNotes(this.plugin.graph, this.board(), new Set(this.hidden)), groups = new Set<string>(), found = new Set<string>();
    for (const el of this.world.querySelectorAll<HTMLElement>(":scope > :is(.ct-card, .ct-deck)")) {
      const here = (this.folded.get(el) ?? [el.dataset.path!]).filter((p) => both.has(p));
      if (!here.length) continue;
      el.addClass("is-shared");
      if (el.dataset.group) groups.add(el.dataset.group);
      for (const p of here) found.add(p);
    }
    for (const n of this.world.querySelectorAll<HTMLElement | SVGElement>(".ct-group, .ct-edge, .ct-arrow")) if (groups.has(n.dataset.group!)) n.addClass("is-shared");
    return found.size;
  }

  // ---- recall: titles first, the rest on demand ----

  // Space is handled by the card that has the keyboard; this is for the keys that go from card to card.
  private recallKey(e: KeyboardEvent) {
    const at = e.target as HTMLElement;
    if (!this.recall || e.ctrlKey || e.metaKey || e.altKey || at.closest("input, textarea")) return;
    const way = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    const mark = ({ 1: "missed", 2: "known" } as const)[e.key as "1" | "2"], card = at.closest<HTMLElement>(".ct-card");
    if (!way && !mark && (e.key !== " " || card || at.closest("button"))) return;
    e.preventDefault();
    e.stopPropagation();
    const cards = [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-card:not(.ct-out-of-round)")];
    const box = (el: HTMLElement) => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
    if (!card) { this.goToCard(cards.find((c) => c.matches(".ct-center, .ct-root")) ?? cards[0]); return; }
    if (way) { this.goToCard(cards[nextBox(cards.map(box), box(card), way)]); return; }
    const path = card.dataset.path!;
    card.focus({ preventScroll: true }); // its buttons are made again
    if (!this.revealed.has(path)) this.toggleRevealed(path); // first the answer, then the mark
    else this.setMark(path, mark);
  }

  private goToCard(el?: HTMLElement) {
    if (!el) return;
    el.focus({ preventScroll: true });
    const r = el.getBoundingClientRect(), v = this.viewport.getBoundingClientRect(), low = this.recallBar.getBoundingClientRect().top;
    if (r.left < v.left || r.right > v.right || r.top < v.top || r.bottom > low) this.panToEl(el);
  }

  private setMark(path: string, value: "known" | "missed") {
    if (this.marks.get(path) === value) this.marks.delete(path); else this.marks.set(path, value);
    this.repaint(path);
  }

  toggleRecall() {
    this.recall = !this.recall;
    this.resetRecall();
    this.render(true); // the cards may change size
  }

  private resetRecall() {
    this.revealed.clear();
    this.marks.clear();
    this.round = null;
  }

  private paintRecall(el: HTMLElement, path: string, load: (body: HTMLElement) => void) {
    el.querySelectorAll(":scope > .ct-body, :scope > .ct-marks").forEach((n) => n.remove());
    const open = this.revealed.has(path), mark = this.marks.get(path);
    el.toggleClass("is-known", mark === "known");
    el.toggleClass("is-missed", mark === "missed");
    el.toggleClass("ct-out-of-round", !!this.round && !this.round.has(path));
    // A new element each time: a note that finishes loading after its card was closed has nowhere to show.
    const body = createDiv(open ? "ct-body markdown-rendered" : "ct-body ct-closed");
    el.insertBefore(body, el.querySelector(":scope > .ct-handle"));
    if (!open) { body.setText("Click to open"); return; }
    load(body);
    const marks = createDiv("ct-marks");
    el.insertBefore(marks, el.querySelector(":scope > .ct-handle"));
    for (const [value, text] of [["known", "Knew it"], ["missed", "Missed it"]] as const) {
      const b = marks.createEl("button", { text, attr: { "aria-pressed": String(mark === value), title: value === "missed" ? "Key 1" : "Key 2" } });
      b.onclick = () => this.setMark(path, value);
    }
  }

  private repaint(path: string) {
    for (const paint of this.painters.get(path) ?? []) paint();
    this.syncRecall();
  }

  private toggleRevealed(path: string) {
    if (!this.revealed.delete(path)) this.revealed.add(path);
    this.repaint(path);
  }

  private syncRecall() {
    const bar = this.recallBar;
    bar.empty();
    bar.toggleClass("is-hidden", !this.recall);
    if (!this.recall) return;
    const asked = [...this.painters.keys()].filter((p) => !this.round || this.round.has(p));
    const missed = asked.filter((p) => this.marks.get(p) === "missed");
    const known = asked.filter((p) => this.marks.get(p) === "known").length;
    bar.createSpan({ cls: "ct-bulk-count", text: `${known} of ${asked.length} known${missed.length ? `, ${missed.length} missed` : ""}`, attr: { "aria-live": "polite" } });
    const action = (text: string, run: () => void) => { bar.createEl("button", { text }).onclick = () => { run(); this.render(false); }; };
    if (missed.length) action(`Repeat missed (${missed.length})`, () => {
      this.round = new Set(missed);
      for (const p of missed) { this.revealed.delete(p); this.marks.delete(p); }
    });
    if (asked.some((p) => !this.revealed.has(p))) action("Open all", () => { for (const p of asked) this.revealed.add(p); });
    if (asked.some((p) => this.revealed.has(p))) action("Close all", () => this.revealed.clear());
    if (this.round || this.marks.size) action("Start over", () => this.resetRecall());
    bar.createEl("button", { text: "Exit" }).onclick = () => this.toggleRecall();
  }

  private isDrawing(path: string) { return isDrawing(this.app.metadataCache.getCache(path)?.frontmatter); }

  private hasStatblock(path: string) { return !!this.app.plugins?.plugins?.["atlas-vtt"] && hasAtlasStatblock(this.app.metadataCache.getCache(path)?.frontmatter); }

  // The picture for a small card. A statblock brings its own.
  private picturePath(path: string): string | null {
    const link = this.plugin.notes.get(path)?.image;
    const file = link && !this.hasStatblock(path) ? this.app.metadataCache.getFirstLinkpathDest(link, path) : null;
    return file && this.app.vault.getResourcePath(file);
  }

  private async fill(path: string, body: HTMLElement, full: boolean, token: number, owner: Component = this.content!) {
    const info = this.plugin.notes.get(path);
    let md = full ? undefined : info?.summary;
    if (this.isDrawing(path)) {
      // Embedded like in any note, so Excalidraw draws it and keeps its own image cache.
      const on = !!this.app.plugins?.plugins?.["obsidian-excalidraw-plugin"];
      if (on) body.addClass("ct-drawing");
      md = on ? `![[${path}]]` : md ?? "Excalidraw drawing. Turn on the Excalidraw plugin to see it here.";
    }
    if (md === undefined) {
      const file = this.app.vault.getFileByPath(path);
      if (!file) return;
      const text = await this.app.vault.cachedRead(file);
      const cache = this.app.metadataCache.getFileCache(file);
      const end = cache?.frontmatterPosition?.end.offset ?? 0;
      md = stripTitle(text.slice(end ? end + 1 : 0).trim(), name(path));
      if (!full) md = stripLeadHeading(md);
      if (!md && path.startsWith(this.plugin.classDir)) {
        // A Metadata Menu class holds settings, not content: say what brings notes into it.
        md = classWays(cache?.frontmatter, file.basename, this.plugin.classAlias);
      }
      if (this.hasStatblock(path)) {
        // Atlas draws the statblock of the note named by the render's source path, so the fence stays empty.
        body.addClass("ct-statblock");
        const fence = "```atlas-statblock\n```";
        md = full && md ? `${fence}\n\n${md}` : fence;
      } else if (!md) md = propertiesMarkdown(cache?.frontmatter, [this.plugin.conf.summaryKey, ...(body.parentElement?.querySelector(".ct-thumb") ? IMAGE_KEYS : [])]);
      else if (!full) md = excerpt(md, this.plugin.conf.excerptChars);
    }
    if (token !== this.token) return;
    if (!md) { body.createDiv({ cls: "ct-blank", text: "Empty note" }); return; }
    await MarkdownRenderer.render(this.app, md, body, path, owner);
    if (!full || token !== this.token) return;
    const top = this.scrolls.get(path);
    if (top) {
      body.scrollTop = top;
      // Images and statblocks grow a moment later; try once more unless the reader has moved on.
      const reached = body.scrollTop;
      if (reached < top) await new Promise<void>((r) => window.setTimeout(() => { if (body.scrollTop === reached) body.scrollTop = top; r(); }, 200));
    }
    body.dataset.loaded = "1";
  }

  // Large boards show every card at once but read and draw only the notes near the visible part.
  private fillLazily(cards: number) {
    if (cards <= LAZY_AFTER) return;
    this.lazy = new IntersectionObserver((entries, io) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        void this.waiting.get(en.target)?.();
        this.waiting.delete(en.target);
      }
    }, { root: this.viewport, rootMargin: "240px" });
  }

  private openNote(path: string) {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return;
    const { workspace } = this.app;
    // A note kept in a sidebar stays there, and so does a pinned one. The new tab goes next to that, as a plain one would open over the board.
    const notes = workspace.getLeavesOfType("markdown").filter((l) => ![workspace.leftSplit, workspace.rightSplit].includes(l.getRoot() as WorkspaceSidedock));
    const leaf = notes.find((l) => !l.getViewState().pinned) ?? (notes.length ? workspace.createLeafInParent(notes[0].parent, -1) : workspace.getLeaf("tab"));
    void leaf.openFile(file);
    workspace.setActiveLeaf(leaf, { focus: true });
  }

  private cardMenu(e: MouseEvent, path: string, place?: string, edge?: Edge, back?: Edge) {
    e.preventDefault();
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Open note").setIcon("file-text").onClick(() => this.openNote(path)));
    menu.addItem((i) => i.setTitle("Show branch").setIcon("git-fork").onClick(() => this.show(path, "branch")));
    menu.addItem((i) => i.setTitle("Show branch by type…").setIcon("list-tree").onClick(() => this.branchMenu(e, path)));
    menu.addItem((i) => i.setTitle("Find path to…").setIcon("route").onClick(() => this.findPath(path)));
    if (this.canEdit) menu.addItem((i) => i.setTitle("Edit properties…").setIcon("pencil").onClick(() => new EditModal(this.plugin, path).open()));
    const board = this.board();
    if (this.mode === "focus" && !board.includes(path)) menu.addItem((i) => i.setTitle("Add to board").setIcon("plus").onClick(() => this.add(path)));
    if (this.mode === "focus" && board.length > 1 && board.includes(path)) menu.addItem((i) => i.setTitle("Remove from board").setIcon("minus").onClick(() => this.removeFromBoard(path)));
    this.placeItem(menu, place);
    const piece = this.pieces.get((e.target as HTMLElement).closest(".ct-card")!);
    if (this.canEdit && piece) menu.addItem((i) => i.setTitle("Add sticky note").setIcon("sticky-note").onClick(() => this.stickies.add({ on: piece })));
    if (edge && this.canEdit) {
      menu.addSeparator();
      this.edgeItems(menu, e, edge, !!back);
      if (back) { menu.addSeparator(); this.edgeItems(menu, e, back, true); }
    }
    menu.showAtMouseEvent(e);
  }

  // ---- picking several cards ----

  private toggleSelected(path: string) {
    if (!this.canEdit) return;
    if (!this.selected.delete(path)) this.selected.add(path);
    this.syncSelection();
  }

  // Returns whether anything was selected.
  clearSelection(): boolean {
    const had = this.selected.size + this.stickies.selected.size > 0;
    this.selected.clear();
    this.stickies.selected.clear();
    if (had) this.syncSelection();
    return had;
  }

  syncSelection() {
    const cards = [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-card")];
    // A card that a filter took off the board must not be written to unseen.
    const shown = new Set(cards.map((c) => c.dataset.path!));
    for (const p of this.selected) if (!shown.has(p)) this.selected.delete(p);
    for (const c of cards) {
      const on = this.selected.has(c.dataset.path!);
      c.toggleClass("is-selected", on);
      if (on) c.setAttr("aria-selected", "true"); else c.removeAttribute("aria-selected");
    }
    const picked = [...this.selected], papers = this.stickies.syncSelected();
    this.setPaperKeys(papers > 0);
    this.bulk.empty();
    this.bulk.toggleClass("is-hidden", !picked.length && !papers);
    if (!picked.length && !papers) return;
    const notes = `${picked.length} note${picked.length === 1 ? "" : "s"}`;
    this.bulk.createSpan({ cls: "ct-bulk-count", text: `${papers ? [picked.length && `${picked.length} card${picked.length === 1 ? "" : "s"}`, `${papers} ${papers === 1 ? "sticky" : "stickies"}`].filter(Boolean).join(", ") : picked.length} selected`, attr: { "aria-live": "polite" } });
    const action = (text: string, run: (b: HTMLElement) => void) => { const b = this.bulk.createEl("button", { text }); b.onclick = () => run(b); };
    if (papers) this.stickies.tools(this.bulk, action);
    if (!picked.length) { action("Clear", () => this.clearSelection()); return; }
    const linkTo = (type: string) => new NoteModal(this.app, (f) => void this.plugin.addLinks(picked, type, f.path), `Choose the ${type} for ${notes}`).open();
    action("Link all to…", (b) => {
      const r = b.getBoundingClientRect();
      this.typeMenu({ x: r.left, y: r.top }, `Link ${notes} as:`, "Choose note", linkTo);
    });
    action("Add parent…", () => linkTo("parent"));
    action("Add tag…", () => new TagModal(this.app, `Tag ${notes}`, this.plugin.allTags(), (tag) => this.plugin.addTag(picked, tag)).open());
    const board = this.mode === "focus" ? this.board() : [];
    const fresh = picked.filter((p) => !board.includes(p));
    if (fresh.length) action(board.length ? "Add to board" : "Open on a board", () => {
      if (board.length) this.add(...fresh);
      else this.moveTo({ mode: "focus", center: fresh[0], extras: fresh.slice(1), look: null });
    });
    action("Clear", () => this.clearSelection());
  }

  // Shift+drag on an empty spot adds every card and sticky note that the box touches.
  private selectBox(e: PointerEvent) {
    this.settle();
    const from = this.toWorld(e.clientX, e.clientY);
    const cards = [...this.pieces.values()].filter((p) => p.el.hasClass("ct-card")).map((p) => ({ id: p.el.dataset.path!, rect: p.rect, set: this.selected }));
    const papers = this.stickies.shown().map((h) => ({ id: h.s.id, rect: h.rect, set: this.stickies.selected }));
    const all = [...cards, ...papers], had = [new Set(this.selected), new Set(this.stickies.selected)];
    const reset = () => { for (const [set, old] of [[this.selected, had[0]], [this.stickies.selected, had[1]]]) { set.clear(); for (const id of old) set.add(id); } };
    let at = e, box: HTMLElement | null = null, last = "";
    const follow = () => {
      const [x, y] = this.toWorld(at.clientX, at.clientY);
      const r = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) };
      Object.assign(box!.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      reset();
      for (const c of all) if (c.rect.x < r.x + r.w && c.rect.x + c.rect.w > r.x && c.rect.y < r.y + r.h && c.rect.y + c.rect.h > r.y) c.set.add(c.id);
      const now = [...this.selected, "|", ...this.stickies.selected].join();
      if (now !== last) { last = now; this.syncSelection(); }
    };
    this.late = null;
    const drag = (this.drag = { keys: new Set<string>(), cancel: () => {} });
    drag.cancel = trackDrag(e, {
      start: () => { this.clearHover(); box = this.world.createDiv("ct-select-box"); },
      move: (ev) => { at = ev; follow(); },
      frame: () => { if (this.panAtEdge(at)) follow(); },
      drop: () => {},
      cancel: () => { reset(); this.syncSelection(); },
      end: () => {
        this.drag = null;
        box?.remove();
        const late = this.late;
        this.late = null;
        if (late !== null) this.render(late);
      },
    });
  }

  private edgeItems(menu: Menu, e: MouseEvent, edge: Edge, twoWay = false) {
    const of = twoWay ? ` (from ${name(edge.from)})` : "";
    const what = `${edge.key ?? edge.type} link`;
    if (edge.source === "frontmatter") {
      menu.addItem((i) => i.setTitle(`Change link type${of}…`).setIcon("replace").onClick(() =>
        this.typeMenu(e, `${name(edge.from)} → ${name(edge.to)} as:`, "Change type", (type) => void this.plugin.changeLinkType(edge, type), edge.type)));
      menu.addItem((i) => i.setTitle(`Remove ${what} (from ${name(edge.from)})`).setIcon("unlink").onClick(() => this.plugin.removeLink(edge)));
    } else {
      const why = edge.source === "class" ? "Comes from the note's class" : "Written in the note text";
      menu.addItem((i) => i.setTitle(`${why}${of}: ${edge.source === "class" ? "change its tag, fileClass or folder" : "edit the note"} to remove it`).setIcon("lock").setDisabled(true));
    }
  }

  // ---- drawing a link by dragging ----

  private startConnect(e: PointerEvent, src: string, r: Rect) {
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0 || this.drag) return;
    this.clearHover();
    const start = [r.x + r.w, r.y + r.h / 2];
    const line = this.svg.createSvg("path", { cls: "ct-drag-line" });
    let at = e;
    const unmark = () => this.world.querySelectorAll(".ct-drop").forEach((n) => n.removeClass("ct-drop"));
    const draw = () => {
      const [x, y] = this.toWorld(at.clientX, at.clientY);
      line.setAttr("d", `M${start[0]},${start[1]} L${x},${y}`);
      unmark();
      this.cardAt(at)?.addClass("ct-drop");
    };
    this.late = null;
    const drag = (this.drag = { keys: new Set<string>(), cancel: () => {} });
    drag.cancel = trackDrag(e, {
      start: () => {},
      move: (ev) => { at = ev; draw(); },
      frame: () => { if (this.panAtEdge(at)) draw(); },
      drop: () => {
        const under = this.doc.elementFromPoint(at.clientX, at.clientY);
        const to = this.cardAt(at)?.dataset.path;
        const empty = !!under && this.viewport.contains(under) && !under.closest(".ct-card, .ct-sticky, .ct-deck, .ct-edge-pill, button");
        if (empty && Math.hypot(at.clientX - e.clientX, at.clientY - e.clientY) > DROP_MIN) new CreateNoteModal(this.plugin, src, () => {
          if (this.mode === "focus" && !this.board().includes(src)) new Notice(`Open ${name(src)} on the board to see the new note next to it.`);
        }).open();
        if (to && to !== src) this.typeMenu(at, `${name(src)} → ${name(to)} as:`, "Add link", (type) => void this.plugin.addLink(src, type, to));
      },
      cancel: () => {},
      end: () => {
        this.drag = null;
        line.remove();
        unmark();
        const late = this.late;
        this.late = null;
        if (late !== null) this.render(late);
      },
    });
  }

  // Moves the board while something is dragged near its edge. Returns whether it did.
  panAtEdge(at: MouseEvent): boolean {
    const v = this.viewport.getBoundingClientRect();
    const push = (near: number, far: number) => (near < PAN_EDGE ? PAN_EDGE - Math.max(0, near) : far < PAN_EDGE ? Math.max(0, far) - PAN_EDGE : 0) / 4;
    const dx = push(at.clientX - v.left, v.right - at.clientX), dy = push(at.clientY - v.top, v.bottom - at.clientY);
    if (!dx && !dy) return false;
    this.tx += dx; this.ty += dy;
    this.userMoved = true;
    this.apply();
    return true;
  }

  // ---- moving cards by hand ----

  // The box where it was put, or where the layout has it.
  private placed(key: string, r: Rect): Rect { const p = this.positions[key]; return p ? { ...r, x: p[0], y: p[1] } : r; }

  private isMoved(key: string) { return key in this.positions || !!this.drag?.keys.has(key); }

  private movable(el: HTMLElement, key: string, rect: Rect, home?: Home): Piece {
    const piece: Piece = { key, el, rect, els: [el], rects: [rect], parts: [], ring: false, home };
    this.pieces.set(el, piece);
    if (!this.host) return piece;
    // A main note is read and its text selected, so it is held by its title; a group by its tab.
    const holds = (t: HTMLElement) => (el.hasClass("ct-group") ? t === el ? !el.querySelector(".ct-tab") : !t.closest("button") : !t.closest("a, button, input, .ct-handle, .ct-marks") && (!el.hasClass("ct-center") || !!t.closest(".ct-title")));
    el.addEventListener("pointerdown", (e) => { if (e.button === 0 && this.canEdit && !this.drag && holds(e.target as HTMLElement)) this.startMove(e, piece); });
    if (el.hasClass("ct-group")) el.addEventListener("contextmenu", (e) => {
      const menu = new Menu();
      if (!this.placeItem(menu, key)) return;
      e.preventDefault();
      menu.showAtMouseEvent(e);
    });
    return piece;
  }

  private placeItem(menu: Menu, key?: string): boolean {
    if (!key || !this.canEdit || !(key in this.positions)) return false;
    menu.addItem((i) => i.setTitle(key.split("|").length > 2 ? "Return to group" : "Reset position").setIcon("undo-dot").onClick(() => this.resetPositions([key])));
    return true;
  }

  selectedPieces() { return [...this.pieces.values()].filter((p) => p.el.hasClass("is-selected")); }

  private startMove(e: PointerEvent, piece: Piece) {
    if (piece.el.hasClass("is-selected")) this.carry(e, piece.rect, this.selectedPieces(), this.stickies.picked());
    else this.carry(e, piece.rect, [piece], []);
  }

  // Moves cards and sticky notes together. `grip` is the box of the one that is held; `group` a sticky group moved as a whole.
  carry(e: PointerEvent, grip: Rect, picked: Piece[], papers: Sticky[], group?: string) {
    const all: Piece[] = [];
    const gather = (p: Piece) => { all.push(p); p.parts.forEach(gather); };
    picked.forEach(gather);
    const held = this.stickies.hold(papers, new Set(all.map((p) => p.key)), group);
    const rects = new Map([...new Set([...all.flatMap((p) => p.rects), ...held.map((h) => h.rect)])].map((r) => [r, { x: r.x, y: r.y }]));
    const els = new Map([...new Set([...all.flatMap((p) => p.els), ...held.flatMap((h) => h.el ?? [])])].map((el) => [el, { x: parseFloat(el.style.left), y: parseFloat(el.style.top) }]));
    const from = this.toWorld(e.clientX, e.clientY), origin = { x: grip.x, y: grip.y };
    // A group is too large to swing. Sticky notes on a card swing with it.
    const swung = group || picked.some((p) => p.el.hasClass("ct-group")) ? [] : [...els.keys()].filter((el) => el.matches(".ct-card, .ct-sticky"));
    const swing = this.swing(swung, e, els.size === 1 && held.length ? 8 : 3);
    const own: Line[] = []; // links that cards of a group get once they leave it
    let lines: Line[] = [];
    let at = e;
    const put = (dx: number, dy: number) => {
      for (const [r, o] of rects) { r.x = o.x + dx; r.y = o.y + dy; }
      for (const [el, o] of els) this.setAt(el, [o.x + dx, o.y + dy]);
      for (const l of lines) this.repaintLine(l);
      if (held.length) this.stickies.follow(held);
      this.drawings.sync();
    };
    const follow = () => {
      const [x, y] = this.toWorld(at.clientX, at.clientY);
      const to = [origin.x + x - from[0], origin.y + y - from[1]];
      const [tx, ty] = at.shiftKey ? snapPoint(to[0], to[1]) : to;
      put(Math.round(tx) - origin.x, Math.round(ty) - origin.y); // whole pixels, as they are saved
    };
    const back = () => {
      for (const l of own) { l.els.forEach((n) => n.remove()); this.lines.remove(l); lines.remove(l); }
      this.drag!.keys.clear();
      put(0, 0);
    };
    this.late = null;
    const drag = (this.drag = { keys: new Set<string>(), cancel: () => {} });
    drag.cancel = trackDrag(e, {
      start: () => {
        for (const p of picked) { drag.keys.add(p.key); if (p.home?.line) own.push(p.home.line()); }
        lines = this.lines.filter((l) => l.always || l.ends.some((r) => rects.has(r)));
        window.clearTimeout(this.clickTimer);
        this.clearHover();
        this.win.getSelection()?.removeAllRanges();
        this.world.addClass("is-moving");
        for (const el of els.keys()) el.addClass("is-moved");
        swing.start();
      },
      move: (ev) => { at = ev; follow(); },
      frame: () => { if (this.panAtEdge(at)) follow(); swing.frame(at); },
      drop: () => {
        const next = { ...this.positions };
        for (const p of picked) {
          if (p.home && insideFrame(p.rect, p.home.frame)) delete next[p.key];
          else next[p.key] = [Math.round(p.rect.x), Math.round(p.rect.y)];
        }
        const kept = held.length ? this.stickies.dropped(held) : null;
        if (!kept && JSON.stringify(next) === JSON.stringify(this.positions)) { back(); return; }
        // What was moved stays where it is, so the rest of that main note must not go elsewhere when the notes before it change.
        for (const main of picked.map((p) => p.key.split("|")[0])) if (this.mode === "focus" && this.extras.includes(main)) next[`${main}|star`] ??= this.stars.get(main)!;
        this.keep({ positions: next, ...kept });
        if (kept) this.stickies.redraw();
        // Everything is in its place already, unless a group closes up or a second ring has to find room.
        if (all.some((p) => p.ring) || picked.some((p) => p.home)) this.late ??= false;
        else this.drawMap();
      },
      cancel: back,
      end: () => {
        this.drag = null;
        if (held.length) this.stickies.letGo();
        swing.land(swung.map((el) => (el.isConnected ? el : this.stickies.el(el.dataset.sticky!))));
        this.world.removeClass("is-moving");
        for (const el of els.keys()) el.removeClass("is-moved");
        const late = this.late;
        this.late = null;
        if (late !== null) this.glide(() => this.render(late));
      },
    });
  }

  // ---- movement ----

  get still() { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; }

  animate(el: Element | undefined, frames: Keyframe[], duration: number): Animation | null {
    return el && !this.still ? el.animate(frames, { duration, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" }) : null;
  }

  // Lifts what is carried and lets it swing from the point where it is held.
  swing(els: HTMLElement[], e: PointerEvent, max: number) {
    const sway = new Sway(max);
    let x = e.clientX, time = 0;
    const on = !this.still;
    return {
      start: () => {
        if (!on) return;
        const [px, py] = this.toWorld(e.clientX, e.clientY);
        for (const el of els) { el.style.transformOrigin = `${px - parseFloat(el.style.left)}px ${py - parseFloat(el.style.top)}px`; el.style.scale = LIFT; }
        time = performance.now();
      },
      frame: (at: PointerEvent) => {
        if (!on) return;
        const now = performance.now(), angle = sway.step(at.clientX - x, (now - time) / 1000);
        x = at.clientX; time = now;
        for (const el of els) el.style.rotate = `${angle.toFixed(2)}deg`;
      },
      // `next`: the elements that took their place, when the drop drew them again.
      land: (next: (HTMLElement | undefined)[] = els) => {
        for (const el of els) for (const name of ["rotate", "scale"]) el.style.removeProperty(name);
        const a = sway.angle;
        if (time) for (const el of next) this.animate(el, [{ rotate: `${a}deg`, scale: LIFT }, { rotate: `${-a * 0.35}deg`, scale: "0.99", offset: 0.55 }, { rotate: "0deg", scale: "1" }], 320);
      },
    };
  }

  // Lets everything that a redraw puts somewhere else move there.
  glide(redraw: () => void) {
    const places = () => new Map([...[...this.pieces.values()].map((p) => [p.key, p.el] as const), ...[...this.world.querySelectorAll<HTMLElement>(":scope > :is(.ct-sticky, .ct-sgroup)")].map((el) => [`sticky|${el.dataset.sticky ?? el.dataset.stickyGroup}`, el] as const)]
      .map(([key, el]) => [key, { el, x: parseFloat(el.style.left), y: parseFloat(el.style.top) }]));
    if (this.still || this.pieces.size > GLIDE_UP_TO) { redraw(); return; }
    const before = places();
    redraw();
    let any = false;
    for (const [key, { el, x, y }] of places()) {
      const was = before.get(key);
      if (!was || (was.x === x && was.y === y)) continue;
      any = true;
      this.animate(el, [{ translate: `${was.x - x}px ${was.y - y}px` }, { translate: "0 0" }], 260);
    }
    if (any) for (const svg of [this.svg, ...this.drawings.layers]) this.animate(svg, [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], 320); // lines are at their new places at once
  }

  private cardAt(ev: MouseEvent) {
    return (this.doc.elementFromPoint(ev.clientX, ev.clientY)?.closest(".ct-card") as HTMLElement | null) ?? null;
  }

  private typeMenu(at: { x: number; y: number }, title: string, action: string, pick: (type: string) => void, current?: string) {
    const types = this.plugin.types.filter((t) => t !== "link" && t !== current), fresh = () => new TypeModal(this.app, action, pick).open();
    if (types.length > SEARCH_FROM) { new PickTypeModal(this.app, types, title, (t) => this.plugin.color(t), (t) => (t ? pick(t) : fresh())).open(); return; }
    const menu = new Menu();
    menu.addItem((i) => i.setTitle(title).setDisabled(true));
    for (const type of types) {
      menu.addItem((i) => {
        i.setTitle(type).onClick(() => pick(type));
        i.dom?.style.setProperty("--ct-color", this.plugin.color(type));
        i.dom?.addClass("ct-type-item");
      });
    }
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("New type…").setIcon("plus").onClick(fresh));
    menu.showAtPosition({ x: at.x, y: at.y }, this.doc);
  }

  // ---- highlighting what a card is linked to ----

  private bindHover() {
    this.registerDomEvent(this.viewport, "pointerover", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".ct-card, .ct-group, .ct-edge-pill");
      if (el === this.hovered) return;
      this.clearHover();
      if (!el || e.buttons || this.world.hasClass("has-find")) return;
      this.hovered = el;
      this.hoverTimer = window.setTimeout(() => this.highlight(el), HOVER_DELAY);
    });
    this.registerDomEvent(this.viewport, "pointerleave", () => this.clearHover());
    this.registerDomEvent(this.viewport, "pointerdown", () => this.clearHover());
  }

  clearHover() {
    window.clearTimeout(this.hoverTimer);
    this.hovered = null;
    this.world.removeClass("has-hover");
    this.world.querySelectorAll(".is-hi").forEach((n) => n.removeClass("is-hi"));
  }

  private highlight(el: HTMLElement) {
    if (!el.isConnected) return;
    const all = [...this.world.querySelectorAll<HTMLElement | SVGElement>(".ct-card, .ct-deck, .ct-group, .ct-edge-pill, .ct-edge, .ct-arrow")];
    const { path, group, from, to, type } = el.dataset;
    if (path && this.mode === "focus" && this.board().length === 1 && path === this.main) return; // the middle note is linked to everything here
    const hi = new Set<Element>([el]);
    if (path) for (const n of all) if (n.dataset.path === path) hi.add(n);

    if (from && to) {
      for (const n of all) if (n.dataset.path === from || n.dataset.path === to || (n.dataset.from === from && n.dataset.to === to && n.dataset.type === type)) hi.add(n);
    } else {
      const paths = new Set(path ? [path] : []);
      const inside = new Set<string>(); // groups the card sits in: their line, frame and owner
      const owned = new Set<string>(); // groups that hang off the card: their cards as well
      if (path) for (const n of hi) { const g = (n as HTMLElement).dataset.group; if (g) inside.add(g); }
      else if (group) owned.add(group);
      for (const n of all) {
        const d = n.dataset;
        if (!d.from) continue;
        if (d.to) {
          if (d.from !== path && d.to !== path) continue;
          hi.add(n);
          paths.add(d.from).add(d.to);
        } else if (d.group) {
          if (d.from === path) owned.add(d.group);
          if (inside.has(d.group) || owned.has(d.group)) paths.add(d.from);
        }
      }
      for (const n of all) {
        const d = n.dataset;
        const card = !!d.path || n.hasClass("ct-deck");
        if ((d.path && paths.has(d.path)) || (d.group && (owned.has(d.group) || (!card && inside.has(d.group))))) hi.add(n);
      }
    }
    const lit = new Set([...hi].map((n) => (n as HTMLElement).dataset.path));
    for (const b of this.world.querySelectorAll<HTMLElement>(".ct-peek-btn")) if (lit.has(b.dataset.card)) hi.add(b);
    for (const n of hi) n.addClass("is-hi");
    this.world.addClass("has-hover");
  }

  // ---- keyboard and finding a card ----

  private bindKeys() {
    // A view scope only listens while this tab is the active one, so the editor keeps its own Ctrl+F.
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "f", () => { this.openFind(); return false; });
    this.scope.register(["Alt"], "z", () => { this.toggleZen(); return false; });
    const { typing } = this; // Ctrl+Z belongs to what is typed
    // Obsidian's own Ctrl+Enter would never let it reach the text field.
    this.scope.register(["Mod"], "Enter", () => { if (!this.editing) return true; this.editing(); this.contentEl.focus(); return false; });
    for (const [k, by] of [["ArrowLeft", -1], ["ArrowRight", 1]] as const) this.scope.register(["Alt"], k, () => { if (typing()) return true; this.go(by); return false; });
    for (const [mods, k, redo] of [[["Mod"], "z", false], [["Mod", "Shift"], "z", true], [["Mod"], "y", true]] as const) {
      this.scope.register([...mods], k, () => { if (typing()) return true; void this.undo(redo); return false; });
    }
    this.scope.register(["Alt"], "v", () => { this.toggleViewer(); return false; });
    this.scope.register(["Alt"], "d", () => { void this.togglePattern(); return false; });
    const key = (k: string, run: () => void) => this.scope!.register(null, k, (e) => {
      const el = this.doc.activeElement as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || el?.matches("input, textarea, select") || el?.isContentEditable) return;
      run();
      return false;
    });
    key("0", () => this.fit());
    key("+", () => this.zoom(1.2));
    key("=", () => this.zoom(1.2));
    key("-", () => this.zoom(1 / 1.2));
    // Without modifiers only, or Ctrl+P and the like would never reach Obsidian.
    const letter = (k: string, run: () => void) => this.scope!.register([], k, () => { if (typing()) return true; run(); return false; });
    letter("d", () => this.drawings.toggle());
    for (const [tool, , , k] of TOOLS) letter(k, () => this.drawings.use(tool));
    key("Escape", () => { if (!this.closeThemes() && !this.drawings.escape() && !this.toggleLooks(false) && !this.clearSelection() && !this.closeFind() && !this.toggleZen(false) && this.recall && !this.marks.size) this.toggleRecall(); }); // marks are not thrown away by one key
  }

  private typing = () => (this.doc.activeElement as HTMLElement | null)?.matches("input, textarea, [contenteditable]") ?? false;

  // Registered only while sticky notes are selected: a registered key never reaches Obsidian, and Ctrl+G opens its graph.
  private setPaperKeys(on: boolean) {
    if (!this.scope || on === !!this.paperKeys.length) return;
    for (const k of this.paperKeys) this.scope.unregister(k);
    const key = (mods: Modifier[], k: string, run: () => void) => this.scope!.register(mods, k, () => { if (this.typing()) return true; run(); return false; });
    this.paperKeys = on ? [
      key(["Mod"], "g", () => this.stickies.group(this.stickies.picked())),
      key([], "Delete", () => this.stickies.remove([...this.stickies.selected])),
    ] : [];
  }

  private buildFind(root: HTMLElement) {
    this.findBar = root.createDiv("ct-find is-hidden");
    this.findInput = this.findBar.createEl("input", { attr: { type: "text", placeholder: "Find a card", "aria-label": "Find a card" } });
    this.findCount = this.findBar.createSpan({ cls: "ct-find-count", attr: { "aria-live": "polite" } });
    this.button(this.findBar, "chevron-up", "Previous match", () => this.stepFind(-1));
    this.button(this.findBar, "chevron-down", "Next match", () => this.stepFind(1));
    this.button(this.findBar, "x", "Close", () => this.closeFind());
    this.findInput.oninput = () => { this.findIdx = 0; this.updateFind(true); };
    this.findInput.onkeydown = (e) => {
      const step = e.key === "Enter" ? (e.shiftKey ? -1 : 1) : e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) this.stepFind(step);
      else if (e.key === "Escape") this.closeFind();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
  }

  openFind() {
    this.findBar.removeClass("is-hidden");
    this.findInput.focus();
    this.findInput.select();
    this.updateFind(false);
  }

  private closeFind(): boolean {
    if (this.findBar.hasClass("is-hidden")) return false;
    this.findInput.value = "";
    this.updateFind(false);
    this.findBar.addClass("is-hidden");
    this.contentEl.focus();
    return true;
  }

  // A match inside a folded stack is opened on the way; its place among the matches stays the same.
  private stepFind(by: number) {
    const inStack = () => this.world.querySelector<HTMLElement>(":scope > :is(.ct-deck, .ct-fold-btn).ct-find-active");
    if (!inStack()) { this.findIdx += by; this.updateFind(true); }
    for (let stack = inStack(); stack; stack = inStack()) {
      const want = this.foundPath;
      if (stack.dataset.below) this.expanded.delete(stack.dataset.below);
      else this.expanded.add(stack.dataset.group!);
      this.saveState();
      this.render(false);
      this.updateFind(true, stack.dataset.below ? want : undefined); // opening a branch lays the tree out in another order
    }
  }

  // Marks the cards on the board and the stacks that hold a match; typing alone draws nothing again.
  updateFind(pan: boolean, want?: string) {
    const q = this.findInput.value.trim().toLowerCase();
    if (q) this.clearHover();
    this.world.toggleClass("has-find", !!q);
    const cards = [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-card, :scope > .ct-deck, :scope > .ct-fold-btn")].filter((el) => el.dataset.path || this.folded.has(el));
    const spots = cards.flatMap((el) => (this.folded.get(el) ?? [el.dataset.path!]).map((path) => ({ el, path })));
    const having = (text: (path: string) => string) => (q ? spots.filter((s) => text(s.path).toLowerCase().includes(q)) : []);
    // Folder names only count when no note is called that: in a folder "Magic", "ma" would match every card.
    const byName = having(name);
    const notes = byName.length ? byName : having((path) => path);
    const papers = [...this.world.querySelectorAll<HTMLElement>(":scope > :is(.ct-sticky, .ct-sgroup.is-folded)")];
    const text = new Map(this.stickies.list.map((s) => [s.id, s.text.toLowerCase()]));
    const hits = [...notes, ...papers.flatMap((el) => (el.dataset.sticky ? [el.dataset.sticky] : this.stickies.members(el.dataset.stickyGroup!).map((s) => s.id)).filter((id) => q && text.get(id)?.includes(q)).map((id) => ({ el, path: `sticky|${id}` })))];
    for (const el of [...cards, ...papers]) {
      el.toggleClass("ct-find-match", hits.some((h) => h.el === el));
      el.removeClass("ct-find-active");
    }
    if (want) this.findIdx = Math.max(0, hits.findIndex((h) => h.path === want));
    this.findIdx = hits.length ? (this.findIdx + hits.length) % hits.length : 0;
    this.findCount.setText(!q ? "" : hits.length ? `${this.findIdx + 1} / ${hits.length}` : "0");
    const active = hits[this.findIdx]?.el;
    this.foundPath = hits[this.findIdx]?.path;
    active?.addClass("ct-find-active");
    if (active && pan) this.panToEl(active);
  }

  // ---- legend ----

  private renderLegend(counts: Map<string, number>, isOn: (t: string) => boolean = () => true, toggle?: (t: string, on: boolean) => void | Promise<void>) {
    const el = this.legend;
    // The legend is rebuilt on every redraw; give the field being typed in its focus and cursor back.
    const focused = this.doc.activeElement as HTMLInputElement | null;
    const typing = [".ct-search", ".ct-tags"].find((c) => focused && el.contains(focused) && focused.matches(c));
    const cursor = typing ? [focused!.selectionStart, focused!.selectionEnd] : [];
    const focusedTag = focused && el.contains(focused) ? focused.dataset.tag : undefined;
    const tagScroll = el.querySelector(".ct-tag-list")?.scrollTop ?? 0;
    el.empty();
    const head = el.createDiv("ct-legend-head");
    head.createSpan({ text: "Link types" });
    this.button(head, "chevron-left", "Hide link types", () => this.chooseLegend(false));
    const types = [...counts.keys()].sort((a, b) => this.plugin.types.indexOf(a) - this.plugin.types.indexOf(b));

    if (types.length <= SEARCH_FROM) this.legendQuery = "";
    else {
      const search = el.createEl("input", { cls: "ct-search", attr: { type: "search", placeholder: "Find a link type", "aria-label": "Find a link type" } });
      search.value = this.legendQuery;
      search.oninput = () => { this.legendQuery = search.value; this.renderLegend(counts, isOn, toggle); };
    }

    const list = el.createDiv("ct-types");
    for (const t of types.filter((t) => t.toLowerCase().includes(this.legendQuery.toLowerCase()))) {
      const row = list.createEl("label", { cls: "ct-type" });
      row.style.setProperty("--ct-color", this.plugin.color(t));
      const box = row.createEl("input", { attr: { type: "checkbox" } });
      box.checked = isOn(t);
      box.onchange = async () => { await toggle?.(t, box.checked); this.render(false); };
      row.createSpan({ cls: "ct-type-name", text: t });
      row.createSpan({ cls: "ct-count", text: String(counts.get(t)) });
      const pick = row.createEl("input", { cls: "ct-swatch", attr: { type: "color", "aria-label": `Color for ${t}`, title: "Change color" } });
      pick.value = resolveHex(this.plugin.color(t), row);
      pick.onchange = async () => { this.plugin.conf.colors[t] = pick.value; await this.plugin.save(); };
      if (this.plugin.conf.colors[t]) {
        const reset = this.button(row, "rotate-ccw", `Use the automatic color for ${t}`, () => { delete this.plugin.conf.colors[t]; void this.plugin.save(); });
        reset.addClass("ct-color-reset");
      }
    }
    if (!types.length) list.createDiv({ cls: "ct-muted", text: "No link types here" });

    if (this.mode === "path") return; // a path is drawn whole, whatever the tags
    const found = countTags(this.filterable().map((p) => this.plugin.notes.get(p)?.tags ?? []));
    const section = el.createDiv("ct-tags-section");
    const label = section.createDiv("ct-tags-label");
    setIcon(label.createSpan(), "hash");
    label.createSpan({ text: "Filter by tags" });
    const wrap = section.createDiv("ct-input-wrap");
    const tags = wrap.createEl("input", { cls: "ct-tags", attr: { type: "text", placeholder: found.slice(0, 2).map(([t], i) => (i ? `-${t}` : t)).join(", ") || "No tags on these notes", "aria-label": "Only show cards with these tags; a minus hides a tag" } });
    tags.value = this.tagFilterRaw;
    const apply = () => { window.clearTimeout(this.tagTimer); this.saveState(); this.render(true); };
    const clear = this.button(wrap, "x", "Clear the tag filter", () => { this.tagFilterRaw = ""; tags.value = ""; tags.focus(); apply(); });
    clear.addClass("ct-clear-btn");
    clear.toggleClass("is-hidden", !tags.value);
    tags.oninput = () => {
      this.tagFilterRaw = tags.value;
      this.saveState();
      clear.toggleClass("is-hidden", !tags.value);
      window.clearTimeout(this.tagTimer);
      this.tagTimer = window.setTimeout(apply, 180);
    };
    const filter = parseTagFilter(this.tagFilterRaw);
    const tagList = section.createDiv("ct-tag-list");
    for (const [tag, n] of found) {
      const state = filter.exclude.includes(tag) ? "hidden" : filter.include.includes(tag) ? "only" : "off";
      const next = { off: "Show only", only: "Hide", hidden: "Stop hiding" }[state];
      const b = tagList.createEl("button", { cls: `ct-tag is-tag-${state}`, attr: { "aria-label": `${next} #${tag}` } });
      b.dataset.tag = tag;
      b.createSpan({ text: state === "hidden" ? `-${tag}` : tag });
      b.createSpan({ cls: "ct-count", text: String(n) });
      b.onclick = () => { this.tagFilterRaw = cycleTag(this.tagFilterRaw, tag); apply(); };
    }
    tagList.scrollTop = tagScroll;
    if (focusedTag) [...tagList.querySelectorAll<HTMLElement>(".ct-tag")].find((b) => b.dataset.tag === focusedTag)?.focus({ preventScroll: true });
    if (typing) {
      const input = el.querySelector<HTMLInputElement>(typing)!;
      input.focus();
      input.setSelectionRange(cursor[0] ?? null, cursor[1] ?? null);
    }
  }

  // ---- drawing helpers ----

  node(cls: string, r: Rect, tag: "div" | "button" = "div") {
    const el: HTMLElement = this.world.createEl(tag, { cls: `ct-node ${cls}` });
    Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    return el;
  }

  // Draws a link that can be drawn again when one of its ends moves. `after` moves what sits on it.
  private line<C extends Curve>(ends: Rect[], curve: () => C, type: string, arrowAt: ArrowAt, data: Record<string, string>, after?: (c: C) => void): Line {
    const paint = () => { const c = curve(); after?.(c); return this.edge(c, type, arrowAt, data); };
    const line: Line = { ends, paint, els: paint() };
    this.lines.push(line);
    return line;
  }

  private repaintLine(l: Line) { l.els.forEach((n) => n.remove()); l.els = l.paint(); }

  private edge(c: Curve, type: string, arrowAt: ArrowAt, data: Record<string, string> = {}): Element[] {
    const els: Element[] = [];
    const color = this.plugin.color(type);
    if (this.theme === "corkboard" && !data.type) c = sagged(c, 22); // labelled arcs keep their shape, their label sits on it
    const atStart = arrowAt === "start" || arrowAt === "both", atEnd = arrowAt === "end" || arrowAt === "both";
    const d = arrowAt ? trimmedPath(c, atStart, atEnd, ARROW - 1) : c.d;
    // A second, wider line below does what an SVG filter would, without slowing down large boards.
    for (const cls of UNDERLAID.includes(this.theme) ? [["ct-edge", "ct-under"], ["ct-edge"]] : [["ct-edge"]]) {
      const p = this.svg.createSvg("path", { cls, attr: { d } });
      els.push(p);
      p.style.setProperty("--ct-color", color);
      Object.assign(p.dataset, data);
      if (this.plugin.dashed(type)) p.addClass("ct-dashed");
    }
    if (this.theme === "astral") for (const at of [!atStart && c.start, !atEnd && c.end]) {
      if (!at) continue;
      const star = this.svg.createSvg("circle", { cls: ["ct-arrow", "ct-star"], attr: { cx: at[0], cy: at[1], r: 4 } });
      els.push(star);
      star.style.setProperty("--ct-color", color);
      Object.assign(star.dataset, data);
    }
    if (atStart) els.push(this.arrow(c.start, arrowBase(c, "start", ARROW), color, data));
    if (atEnd) els.push(this.arrow(c.end, arrowBase(c, "end", ARROW), color, data));
    return els;
  }

  private arrow(tip: number[], from: number[], color: string, data: Record<string, string>) {
    const dx = tip[0] - from[0], dy = tip[1] - from[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const bx = tip[0] - ux * ARROW, by = tip[1] - uy * ARROW;
    const head = this.svg.createSvg("path", { cls: "ct-arrow", attr: { d: `M${tip[0]},${tip[1]} L${bx - uy * 5},${by + ux * 5} L${bx + uy * 5},${by - ux * 5} Z` } });
    head.style.setProperty("--ct-color", color);
    Object.assign(head.dataset, data);
    return head;
  }

  button(parent: HTMLElement, icon: string, label: string, onClick: () => void) {
    const b = parent.createEl("button", { cls: "ct-tool clickable-icon", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.onclick = onClick;
    return b;
  }

  // Returns whether it was on.
  toggleZen(on = !this.zen): boolean {
    const was = this.zen;
    if (on === was) return was;
    if (on) for (const b of this.plugin.boards) b.toggleZen(false); // one at a time, they share the class on the body
    this.toggleLooks(false);
    this.zen = on;
    this.contentEl.toggleClass("is-zen", on);
    this.markZen();
    if (on) new Notice("Zen mode. Press Esc to leave.");
    return was;
  }

  private zenFrame: HTMLElement[] = [];

  // Marks everything the board stands in, up to the body of its window. Whatever else is there gets hidden.
  private markZen() {
    for (const el of this.zenFrame) el.removeClass("cardgrove-zen");
    this.zenFrame = [];
    if (!this.zen) return;
    for (let el = this.contentEl.parentElement; el && el !== this.doc.documentElement; el = el.parentElement) this.zenFrame.push(el);
    for (const el of this.zenFrame) el.addClass("cardgrove-zen");
  }

  // Undo or redo what a board wrote to notes. Locked like every other write.
  private async undo(redo: boolean) {
    if (!this.canEdit) { new Notice("Viewer mode: notes cannot be changed from this board."); return; }
    this.leave();
    const got = redo ? await this.plugin.history.redo() : await this.plugin.history.undo();
    if (!got) new Notice(redo ? "Nothing to redo." : "Nothing to undo.");
    else if (got.ok) new Notice(`${redo ? "Redone" : "Undone"}: ${got.entry.label}`);
  }

  toggleViewer() {
    this.settle();
    this.drawings.toggle(false);
    this.viewer = !this.viewer;
    this.clearSelection();
    this.saveState();
    this.render(false);
    new Notice(this.viewer ? "Viewer mode: notes cannot be changed from this board." : "Viewer mode is off.");
  }

  async togglePattern() {
    await this.setLook("background", toggledPattern(this.background, this.plugin.conf.pattern));
    if (!this.looks.hasClass("is-hidden")) this.renderLooks();
  }

  togglePin() {
    this.pinned = !this.pinned;
    this.saveState();
    this.syncToolbar();
    new Notice(this.pinned ? "Cardgrove pinned: it stays on this note." : "Cardgrove follows the open note again.");
  }

  private chooseLegend(open: boolean) { this.legendChosen = true; this.setLegend(open); }

  private wear(theme: Settings["theme"]) {
    this.contentEl.dataset.ctTheme = theme;
    this.contentEl.toggleAttribute("data-ct-own", theme !== "glass" && theme !== "native"); // brings its own ground and text
  }

  // Returns whether anything was open to close.
  private toggleLooks(open = this.looks.hasClass("is-hidden")): boolean {
    const was = !this.looks.hasClass("is-hidden");
    this.closeThemes();
    this.looks.toggleClass("is-hidden", !open);
    this.looksBtn.setAttr("aria-expanded", String(open));
    if (open) this.renderLooks();
    return was;
  }

  private async setLook<K extends keyof OwnLook | "minimap">(key: K, value: Settings[K]) {
    if (key === "background" && this.background !== "none") this.plugin.conf.pattern = this.background;
    if ((this.look as Partial<Settings> | null)?.[key]) { Object.assign(this.look!, { [key]: value }); this.saveState(); this.render(false); } // the open board has its own
    else { this.plugin.conf[key] = value; await this.plugin.save(); }
    if (key === "density" && !this.userMoved) this.fit(); // the cards changed size
  }

  private renderLooks() {
    this.looks.empty();
    const row = (label: string, key: keyof OwnLook | "minimap") => {
      const el = this.looks.createDiv({ cls: "ct-looks-row", attr: { role: "group", "aria-label": label } });
      el.createDiv({ cls: "ct-looks-label", text: (this.look as Partial<Settings> | null)?.[key] ? `${label} of this board` : label });
      return el;
    };
    const strip = <K extends "background" | "density" | "papers" | "minimap">(label: string, key: K, options: readonly Settings[K][], names: Record<string, string> = {}) => {
      const buttons = row(label, key).createDiv("ct-strip");
      const now = (this.look as Partial<Settings> | null)?.[key] ?? this.plugin.conf[key];
      for (const o of options) {
        const b = buttons.createEl("button", { text: names[o] ?? capital(o), attr: { "aria-pressed": String(now === o) } });
        b.onclick = () => {
          for (const x of buttons.children) x.setAttribute("aria-pressed", String(x === b));
          void this.setLook(key, o);
        };
      }
    };

    const head = row("Theme", "theme").createEl("button", { cls: "ct-theme-now", attr: { "aria-expanded": "false" } });
    this.themeName(head, this.theme);
    setIcon(head.createSpan("ct-theme-arrow"), "chevron-down");
    const list = this.looks.createDiv({ cls: "ct-themes is-hidden", attr: { role: "group", "aria-label": "Themes" } });
    for (const t of THEMES) {
      const b = list.createEl("button", { attr: { "aria-pressed": String(t === this.theme) } });
      this.themeName(b, t);
      b.onpointerenter = b.onfocus = () => this.wear(t); // only tried on until it is clicked
      b.onclick = () => { void this.setLook("theme", t); this.renderLooks(); this.looks.querySelector<HTMLElement>(".ct-theme-now")?.focus(); };
    }
    list.onpointerleave = () => this.wear(this.theme);
    list.addEventListener("focusout", (e) => { if (!list.contains(e.relatedTarget as Node | null)) this.wear(this.theme); });
    list.onkeydown = (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[e.key]; // two columns
      if (!step) return;
      e.preventDefault();
      const all = [...list.children] as HTMLElement[];
      all[(all.indexOf(this.doc.activeElement as HTMLElement) + step + all.length) % all.length].focus();
    };
    head.onclick = () => {
      if (this.closeThemes()) return;
      list.removeClass("is-hidden");
      head.setAttr("aria-expanded", "true");
      list.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    };
    strip("Background", "background", BACKGROUNDS);
    strip("Card size", "density", DENSITIES);
    strip("Sticky notes", "papers", ["theme", "paper"], PAPER_LOOKS);
    strip("Minimap", "minimap", MINIMAPS);
  }

  // Closes the list of themes and takes off one that was only tried on. Returns whether it was open.
  private closeThemes(): boolean {
    const list = this.looks.querySelector<HTMLElement>(".ct-themes:not(.is-hidden)");
    if (!list) return false;
    const head = this.looks.querySelector<HTMLElement>(".ct-theme-now")!;
    if (list.contains(this.doc.activeElement)) head.focus();
    list.addClass("is-hidden");
    head.setAttr("aria-expanded", "false");
    this.wear(this.theme);
    return true;
  }

  // A name with a small sample, which is colored by the theme's own rules.
  private themeName(el: HTMLElement, theme: Settings["theme"]) {
    const holder = el.createSpan("ct-sample-holder");
    // The theme the board wears must not leak into samples that use Obsidian's colors.
    const outer = getComputedStyle(this.doc.body);
    for (const v of ["--interactive-accent", "--text-normal", "--background-primary", "--background-secondary", "--background-modifier-border"]) holder.style.setProperty(v, outer.getPropertyValue(v));
    holder.createSpan({ cls: "cardgrove-view ct-sample" }).dataset.ctTheme = theme;
    el.createSpan({ text: capital(theme) });
  }

  // ---- the board as a picture ----

  private drawing = false;

  async picture(to: "clipboard" | "file") {
    if (this.drawing) return;
    this.settle();
    if (!this.shown.size) { new Notice("There is nothing on the board to make a picture of."); return; }
    this.drawing = true;
    const busy = new Notice("Making the picture…", 0);
    try {
      // Cards that were never scrolled into view are still empty.
      const late = [...this.world.querySelectorAll(":scope > .ct-card")].filter((c) => this.waiting.has(c));
      await Promise.all(late.map((c) => { const fill = this.waiting.get(c)!; this.waiting.delete(c); this.lazy?.unobserve(c); return fill(); }));
      if (late.length) await new Promise((r) => window.setTimeout(r, 800)); // statblocks and drawings follow a moment later
      this.clearHover();
      const blob = await drawBoard(this.viewport, this.world, this.scale, load);
      if (to === "clipboard") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        new Notice("Copied the board as a picture.");
      } else {
        const file = imageName(this.getDisplayText().replace(/^Cardgrove: /, ""));
        const path = await this.app.fileManager.getAvailablePathForAttachment(file, this.mode === "folder" ? undefined : this.main ?? undefined);
        await this.app.vault.createBinary(path, await blob.arrayBuffer());
        new Notice(`Saved ${path}`);
      }
    } catch (e) {
      console.error("Cardgrove:", e);
      new Notice(to === "clipboard" ? "Could not copy the picture. Try saving it instead." : "Could not make the picture.");
    } finally {
      busy.hide();
      this.drawing = false;
    }
  }

  private setLegend(open: boolean) {
    this.legend.toggleClass("is-hidden", !open);
    this.legendToggle.toggleClass("is-hidden", open);
    this.fitToolbar();
    if (!this.userMoved && !this.needsFit) this.fit(); // the free space changed
  }

  // What has no room beside the link types moves into the menu behind the three dots.
  private fitToolbar() {
    for (const el of this.spare) el.removeClass("is-spare");
    const end = (el: HTMLElement) => el.offsetLeft + el.offsetWidth;
    const room = this.contentEl.clientWidth - Math.max(end(this.legend), end(this.legendToggle)) - 18;
    for (const el of this.spare) if (el.offsetWidth && this.bar.offsetWidth > room) el.addClass("is-spare");
  }

  private syncToolbar() {
    if (this.backBtn) this.backBtn.disabled = !this.canGo(-1);
    if (this.forwardBtn) this.forwardBtn.disabled = !this.canGo(1);
    this.boardsBtn?.toggleClass("is-active", !!this.look);
    this.pinBtn?.toggleClass("is-active", this.pinned);
    this.viewerBtn?.toggle(this.viewer);
    this.sharedBtn?.toggle(this.mode === "focus" && this.board().length > 1);
    this.viewerBtn?.addClass("is-active");
    this.contentEl.toggleClass("is-viewer", this.viewer);
    this.pinBtn?.setAttr("aria-label", this.pinned ? "Unpin: follow the open note" : "Pin: stop following the open note");
    if (this.modeBtn) {
      setIcon(this.modeBtn, this.mode === "focus" ? "git-fork" : "network");
      this.modeBtn.setAttr("aria-label", this.mode === "focus" ? "Show the branch below this note (right-click to choose a link type)" : "Back to the links around this note");
    }
  }

  // ---- pan and zoom ----

  private bindPanZoom() {
    let drag: { x: number; y: number } | null = null;
    let moved = 0;
    // Shift would stretch a text selection to where the mouse is.
    this.registerDomEvent(this.viewport, "mousedown", (e) => {
      if (!e.shiftKey || !this.canEdit || (e.target as HTMLElement).closest(".ct-card, textarea, input")) return;
      e.preventDefault();
      this.contentEl.focus();
    });
    this.registerDomEvent(this.viewport, "pointerdown", (e) => {
      if (e.button !== 0 || this.drag || (e.target as HTMLElement).closest(".ct-card, .ct-sticky, .ct-deck, .ct-tab, .ct-edge-pill, button")) return;
      if (e.shiftKey && this.canEdit) { this.selectBox(e); return; }
      drag = { x: e.clientX, y: e.clientY };
      moved = 0;
      this.viewport.setPointerCapture(e.pointerId);
      this.viewport.addClass("is-panning");
    });
    this.registerDomEvent(this.viewport, "pointermove", (e) => {
      if (!drag) return;
      moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
      this.panBy(e.clientX - drag.x, e.clientY - drag.y);
      drag = { x: e.clientX, y: e.clientY };
    });
    const end = () => { drag = null; this.viewport.removeClass("is-panning"); };
    this.registerDomEvent(this.viewport, "pointerup", () => {
      if (drag && moved < 4) this.clearSelection(); // a click on the empty board, not a pan
      end();
    });
    this.registerDomEvent(this.viewport, "pointercancel", end);
    this.registerDomEvent(this.viewport, "wheel", (e) => {
      if (!this.host && !e.ctrlKey && !e.metaKey) return; // the note scrolls
      // Plain scrolling inside the middle card or a long sticky note reads it; Ctrl+wheel always zooms.
      const scroller = (e.target as HTMLElement).closest(".ct-center .ct-body, .ct-sticky-text, .ct-sticky textarea");
      if (scroller && !e.ctrlKey && scroller.scrollHeight > scroller.clientHeight) return;
      this.wheel(e);
    }, { passive: false });
    // The mouse's side buttons, before Obsidian uses them to step through opened notes.
    this.registerDomEvent(this.viewport, "mouseup", (e) => {
      if (!this.host || (e.button !== 3 && e.button !== 4)) return;
      e.preventDefault();
      e.stopPropagation();
      this.go(e.button === 3 ? -1 : 1);
    });
  }

  panBy(x: number, y: number) {
    this.tx += x; this.ty += y;
    this.userMoved = true;
    this.apply();
  }

  wheel(e: WheelEvent) {
    e.preventDefault();
    const r = this.viewport.getBoundingClientRect();
    this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
  }

  zoom(factor: number) { this.zoomAt(this.viewport.clientWidth / 2, this.viewport.clientHeight / 2, factor); }

  // Zooms around a point of the viewport, which stays where it is.
  private zoomAt(mx: number, my: number, factor: number) {
    const next = Math.min(2, Math.max(0.2, this.scale * factor));
    this.tx = mx - ((mx - this.tx) / this.scale) * next;
    this.ty = my - ((my - this.ty) / this.scale) * next;
    this.scale = next;
    this.userMoved = true;
    this.apply();
  }

  toWorld(cx: number, cy: number) {
    const r = this.viewport.getBoundingClientRect();
    return [(cx - r.left - this.tx) / this.scale, (cy - r.top - this.ty) / this.scale];
  }

  private apply() {
    const zoom = String(this.scale);
    if (this.world.style.getPropertyValue("--ct-zoom") !== zoom) this.world.style.setProperty("--ct-zoom", zoom);
    this.world.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    this.map?.sync({ x: -this.tx / this.scale, y: -this.ty / this.scale, w: this.viewport.clientWidth / this.scale, h: this.viewport.clientHeight / this.scale }, this.plugin.conf.minimap);
  }

  fit(rects?: Rect[]) {
    this.userMoved = false;
    const nodes = rects?.length ? rects : [...this.world.querySelectorAll<HTMLElement>(":scope > .ct-node")]
      .map((n) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight })).concat(this.drawings.rects());
    if (!nodes.length) return;
    const b = bounds(nodes);
    const vw = this.viewport.clientWidth || 800, vh = (this.viewport.clientHeight || 600) - (this.recall ? this.recallBar.offsetHeight + 36 : 0); // not under the bar at the bottom
    // An open legend covers the left side, unless the pane is too narrow to give that up.
    const legend = this.legend.hasClass("is-hidden") ? 0 : this.legend.offsetWidth;
    const leftPad = vw - legend - 48 >= 240 ? legend + 24 : 24;
    const free = vw - leftPad - 24;
    const cx = leftPad + free / 2;
    const fitScale = Math.min(1, free / b.w, (vh - 48) / b.h);
    // Below about half size the cards stop being readable: zoom to the note instead and let the rest run off screen.
    // Several notes on one board are there to be linked, so showing them all matters more than reading them.
    const min = !this.host || (this.mode === "focus" && this.extras.length) ? 0.2 : 0.45;
    if (fitScale < min && this.mode === "focus") {
      this.scale = 0.75;
      const mid = this.world.querySelector<HTMLElement>(":scope > .ct-center"); // not always where the layout has it
      this.tx = cx - (mid ? mid.offsetLeft + mid.offsetWidth / 2 : 0) * this.scale;
      this.ty = vh / 2 - (mid ? mid.offsetTop + mid.offsetHeight / 2 : 0) * this.scale;
    } else if (fitScale < min) {
      const root = this.world.querySelector<HTMLElement>(":scope > .ct-root");
      this.scale = 0.75;
      const rx = root ? root.offsetLeft + root.offsetWidth / 2 : b.x + b.w / 2;
      this.tx = cx - rx * this.scale; this.ty = 40 - (root ? root.offsetTop : b.y) * this.scale;
    } else {
      this.scale = fitScale;
      this.tx = cx - (b.x + b.w / 2) * fitScale;
      this.ty = vh / 2 - (b.y + b.h / 2) * fitScale;
    }
    this.apply();
  }
}
