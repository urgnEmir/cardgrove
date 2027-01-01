// Drawing on a board: the layer, the bar with the tools, and the mouse. What is stored about it is in draw.ts.
import { Notice, setIcon } from "obsidian";
import type { Board } from "./board";
import { capital } from "./main";
import { INKS, WIDTHS, around, headPath, hits, placed, reach, strokePath, surviving, thinned, type Arrow, type At, type Drawing, type End, type Ink, type Pt } from "./draw";
import { newId, type Papers } from "./sticky";
import type { Rect } from "./layout";

// With the key that picks each one while drawing.
export const TOOLS = [["pen", "pencil", "Pen", "p"], ["marker", "highlighter", "Highlighter", "h"], ["arrow", "move-up-right", "Arrow: ends on a card or sticky note stay attached", "a"], ["eraser", "eraser", "Eraser", "e"]] as const;
type Tool = (typeof TOOLS)[number][0];
const RUBBER = 8; // px on screen around the mouse
const SHORT = 12; // an arrow shorter than this was a click

interface Box { rect: Rect; el: HTMLElement }

export class Drawings {
  on = false;
  private tool: Tool = "pen";
  private color: Ink = "ink";
  private width: number = WIDTHS[1];
  private space = false;
  private busy = false; // something is being drawn, also outside of the mode
  layers: SVGSVGElement[] = []; // highlighter, and over it the rest: on light boards the first blends with what is under it
  private pad: HTMLElement | null = null; // over the board while drawing, so that nothing under it reacts
  private bar: HTMLElement | null = null;
  private button: HTMLElement | null = null;
  private made = new WeakMap<Drawing, SVGGElement>();

  constructor(private board: Board) {}

  get list(): Drawing[] { return this.board.look?.drawings ?? []; }

  // The layer lies over everything on the board.
  build(root: HTMLElement, editable: boolean) {
    const { board } = this;
    this.layers = [board.world.createSvg("svg", { cls: ["ct-ink", "ct-ink-markers"] }), board.world.createSvg("svg", { cls: "ct-ink" })];
    if (!editable) return;
    this.pad = createDiv("ct-ink-pad");
    board.viewport.after(this.pad);
    board.registerDomEvent(this.pad, "pointerdown", (e) => this.press(e));
    board.registerDomEvent(this.pad, "wheel", (e) => board.wheel(e), { passive: false });
    board.registerDomEvent(this.pad, "contextmenu", (e) => e.preventDefault());
    board.registerDomEvent(this.pad, "mousedown", (e) => e.preventDefault()); // the middle button would start scrolling
    // Space is also how a focused button is pressed.
    const holds = (e: KeyboardEvent, down: boolean) => {
      if (e.key !== " " || !this.on || (e.target as HTMLElement).closest("button, input, textarea, select")) return;
      e.preventDefault();
      this.space = down;
      this.pad!.toggleClass("is-hand", down);
    };
    board.registerDomEvent(root, "keydown", (e) => holds(e, true));
    board.registerDomEvent(root, "keyup", (e) => holds(e, false));
    board.registerDomEvent(root, "focusout", () => { this.space = false; this.pad!.removeClass("is-hand"); });
  }

  buildBar(root: HTMLElement, button: HTMLElement) {
    this.button = button;
    this.bar = root.createDiv({ cls: "ct-bulk ct-ink-bar is-hidden", attr: { role: "toolbar", "aria-label": "Drawing" } });
    this.bar.addEventListener("mousedown", (e) => e.preventDefault()); // the board keeps the keyboard
    this.fillBar();
  }

  private fillBar() {
    const bar = this.bar!, active = bar.doc.activeElement, focus = bar.contains(active) ? active!.getAttribute("aria-label") : null;
    bar.empty();
    const pick = (label: string, on: boolean, run: () => void) => {
      const b = bar.createEl("button", { attr: { "aria-label": label, "aria-pressed": String(on) } });
      b.onclick = () => { run(); this.fillBar(); };
      return b;
    };
    for (const [tool, icon, label, key] of TOOLS) setIcon(pick(`${label} (${key.toUpperCase()})`, tool === this.tool, () => { this.tool = tool; }), icon);
    bar.createSpan("ct-ink-line");
    for (const color of INKS) {
      const b = pick(color === "ink" ? "Color of the text" : capital(color), color === this.color, () => { this.color = color; });
      b.addClass("ct-ink-color");
      b.dataset.ctInk = color;
    }
    bar.createSpan("ct-ink-line");
    WIDTHS.forEach((width, i) => {
      const b = pick(["Thin", "Medium", "Thick"][i], width === this.width, () => { this.width = width; });
      b.addClass("ct-ink-width");
      b.createSpan().style.height = `${width}px`;
    });
    bar.createSpan("ct-ink-line");
    const done = bar.createEl("button", { text: "Done" });
    done.onclick = () => this.toggle(false);
    if (focus) [...bar.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === focus)?.focus();
  }

  toggle(on = !this.on) {
    const { board } = this;
    if (on === this.on || !this.pad || (on && !board.canEdit)) return;
    if (on && !board.shown.size) { new Notice("Open a note or a folder first."); return; }
    board.settle();
    if (on) { board.clearSelection(); board.clearHover(); }
    this.on = on;
    board.contentEl.toggleClass("is-drawing", on);
    this.bar!.toggleClass("is-hidden", !on);
    this.button!.toggleClass("is-active", on);
    this.button!.setAttr("aria-pressed", String(on));
    board.contentEl.focus();
  }

  use(tool: Tool) {
    if (!this.on) return;
    this.tool = tool; // a line that is being drawn keeps the tool it was started with
    this.fillBar();
  }

  // Everything a drawing can stick to, the topmost last, where it is right now, also in the middle of a drag.
  private boxes(): Map<string, Box> {
    const all = new Map<string, Box>(), { pieces, world } = this.board;
    const read = (el: HTMLElement): Box => ({ el, rect: { x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: parseFloat(el.style.width), h: parseFloat(el.style.height) } });
    for (const el of world.querySelectorAll<HTMLElement>(":scope > .ct-sgroup")) all.set(`group|${el.dataset.stickyGroup}`, read(el));
    for (const p of pieces.values()) if (p.el.hasClass("ct-card")) all.set(`card|${p.key}`, { el: p.el, rect: p.rect });
    for (const el of world.querySelectorAll<HTMLElement>(":scope > .ct-sticky:not(.is-leaving)")) all.set(`sticky|${el.dataset.sticky}`, read(el));
    return all;
  }

  private at(boxes = this.boxes()): At { return (on) => boxes.get(on)?.rect ?? null; }

  // Its points on the board, or null when it cannot be seen. A stroke on a sticky note needs the whole paper, not one line of it.
  private line(d: Drawing, at: At): Pt[] | null {
    if (d.tool !== "arrow" && this.board.stickies.list.some((s) => s.size === "compact" && d.on === `sticky|${s.id}`)) return null;
    return placed(d, at);
  }

  // Puts every drawing where the thing it sticks to is now.
  sync() {
    if (!this.layers.length || (!this.list.length && !this.layers.some((l) => l.childElementCount))) return;
    const at = this.at(), shown: Element[] = [];
    for (const d of this.list) {
      const g = this.made.get(d) ?? this.make(d);
      if (!this.place(g, d, at)) continue;
      shown.push(g);
    }
    for (const layer of this.layers) {
      const here = shown.filter((g) => g.hasClass("ct-marker") === (layer === this.layers[0]));
      if (here.length !== layer.childElementCount || here.some((g, i) => layer.children[i] !== g)) layer.replaceChildren(...here);
    }
  }

  private make(d: Drawing): SVGGElement {
    const g = this.layers[0].createSvg("g", { cls: `ct-${d.tool}` });
    g.remove();
    g.dataset.ctInk = d.color;
    // A light text color cannot be read on paper.
    g.toggleClass("is-on-paper", d.tool !== "arrow" && !!d.on?.startsWith("sticky|"));
    const line = g.createSvg("path");
    line.setAttr("stroke-width", reach(d));
    if (d.tool === "arrow") g.createSvg("path", { cls: "ct-ink-head" });
    else line.setAttr("d", strokePath(d.points));
    this.made.set(d, g);
    return g;
  }

  private place(g: SVGGElement, d: Drawing, at: At): boolean {
    if (d.tool !== "arrow") {
      if (d.on && !this.line(d, at)) return false;
      const r = d.on ? at(d.on) : null, to = r ? `translate(${r.x},${r.y})` : "";
      if ((g.getAttribute("transform") ?? "") !== to) g.setAttribute("transform", to);
      return true;
    }
    const ends = JSON.stringify([d.from.on && at(d.from.on), d.to.on && at(d.to.on)]);
    if (g.dataset.ends === ends) return true; // neither end moved
    const line = placed(d, at);
    if (!line) return false;
    g.dataset.ends = ends;
    const [path, head] = g.children;
    path.setAttribute("d", strokePath(line.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10])));
    head.setAttribute("d", headPath(line, d.width));
    return true;
  }

  // The space they take, for fitting the board into view.
  rects(): Rect[] {
    const at = this.at();
    return this.list.flatMap((d) => { const line = this.line(d, at); return line ? [around(line, reach(d))] : []; });
  }

  // What is left of them once the sticky notes are as in `now`.
  after(now: Papers): Drawing[] {
    const { stickies } = this.board;
    return surviving(this.list, now, { stickies: stickies.list, stickyGroups: stickies.groups }, this.at());
  }

  private store(drawings: Drawing[]) { this.board.keep({ drawings }); this.sync(); }
  clear() { this.board.settle(); this.store([]); }

  // ---- the mouse ----

  private press(e: PointerEvent) {
    const { board } = this;
    e.preventDefault();
    if (board.drag) return;
    board.contentEl.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && this.space)) this.pan(e);
    else if (e.button === 0) this[this.tool === "eraser" ? "erase" : this.tool === "arrow" ? "arrow" : "stroke"](e);
  }

  // Follows the pointer from the first pixel on. A redraw of the board waits until it is let go.
  private follow(e: PointerEvent, move: (e: PointerEvent) => void, drop: () => void, back: () => void = () => {}, pad: HTMLElement = this.pad!) {
    const { board } = this;
    this.busy = true;
    board.late = null;
    pad.setPointerCapture(e.pointerId);
    const stop = (end: () => void) => {
      pad.removeEventListener("pointermove", go);
      pad.removeEventListener("pointerup", up);
      pad.removeEventListener("pointercancel", cancel);
      board.world.querySelectorAll(":scope > .ct-drop").forEach((n) => n.removeClass("ct-drop"));
      board.drag = null;
      this.busy = false;
      end();
      const late = board.late;
      board.late = null;
      if (late !== null) board.render(late);
    };
    const go = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) move(ev); };
    const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) stop(drop); };
    const cancel = () => stop(back);
    pad.addEventListener("pointermove", go);
    pad.addEventListener("pointerup", up);
    pad.addEventListener("pointercancel", cancel);
    board.drag = { keys: new Set<string>(), cancel };
  }

  // Returns whether there was something to leave.
  escape(): boolean {
    if (this.busy) this.board.drag?.cancel();
    else if (!this.on) return false;
    else this.toggle(false);
    return true;
  }

  private pan(e: PointerEvent) {
    let { clientX: x, clientY: y } = e;
    this.follow(e, (ev) => { this.board.panBy(ev.clientX - x, ev.clientY - y); x = ev.clientX; y = ev.clientY; }, () => {});
  }

  private world(e: PointerEvent): Pt { const [x, y] = this.board.toWorld(e.clientX, e.clientY); return [x, y]; }

  // What lies under the mouse. A stroke only takes a group by its tab, as there is a lot of empty space in a frame.
  private under(e: PointerEvent, boxes: Map<string, Box>, frames: boolean): string | undefined {
    const [x, y] = this.world(e);
    return [...boxes].reverse().find(([on, { rect: r, el }]) => {
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h && (frames || !on.startsWith("group|") || el.hasClass("is-folded"))) return true;
      const tab = on.startsWith("group|") && el.querySelector(":scope > .ct-tab")!.getBoundingClientRect();
      return !!tab && e.clientX >= tab.left && e.clientX <= tab.right && e.clientY >= tab.top && e.clientY <= tab.bottom;
    })?.[0];
  }

  private stroke(e: PointerEvent) {
    const boxes = this.boxes(), on = this.under(e, boxes, false), corner = on ? boxes.get(on)!.rect : { x: 0, y: 0 };
    const local = (ev: PointerEvent): Pt => { const [x, y] = this.world(ev); return [x - corner.x, y - corner.y]; };
    const d = { id: newId(), tool: this.tool as "pen" | "marker", color: this.color, width: this.width, points: [local(e)], ...(on && { on }) };
    const g = this.make(d), path = g.firstElementChild!;
    this.place(g, d, this.at(boxes));
    this.layers[d.tool === "marker" ? 0 : 1].append(g);
    this.follow(e, (ev) => {
      const all = ev.getCoalescedEvents?.() ?? [];
      d.points.push(...(all.length ? all : [ev]).map(local));
      path.setAttribute("d", strokePath(d.points));
    }, () => { g.remove(); this.store([...this.list, { ...d, points: thinned(d.points, 0.7 / this.board.scale) }]); }, () => g.remove());
  }

  // From the dot at the edge of a sticky note, without the drawing mode.
  arrowFrom(e: PointerEvent, on: string) {
    const { board } = this;
    e.preventDefault();
    if (!board.canEdit || board.drag) return;
    board.settle();
    board.clearHover();
    board.contentEl.focus({ preventScroll: true });
    this.arrow(e, on);
  }

  private arrow(e: PointerEvent, of?: string) {
    const boxes = this.boxes(), at = this.at(boxes);
    const end = (ev: PointerEvent): End => {
      const [x, y] = this.world(ev), on = this.under(ev, boxes, true), r = on ? boxes.get(on)!.rect : { x: 0, y: 0 };
      return { x: Math.round(x - r.x), y: Math.round(y - r.y), ...(on && { on }) };
    };
    const box = of && boxes.get(of)?.rect;
    if (of && !box) return;
    const from: End = box ? { x: Math.round(box.w / 2), y: Math.round(box.h / 2), on: of } : end(e);
    let d: Arrow = { id: newId(), tool: "arrow", color: this.color, width: this.width, from, to: from }, g: SVGGElement | null = null, last = e;
    const draw = (ev: PointerEvent) => {
      last = ev;
      d = { ...d, to: end(ev) };
      g?.remove();
      g = this.make(d);
      this.place(g, d, at);
      this.layers[1].append(g);
      this.board.world.querySelectorAll(":scope > .ct-drop").forEach((n) => n.removeClass("ct-drop"));
      if (d.to.on) boxes.get(d.to.on)!.el.addClass("ct-drop");
    };
    // The mode has its own ways to move the board; without it the edge does.
    let frame = 0;
    const { win } = this.board.contentEl;
    const pan = () => { if (this.board.panAtEdge(last)) draw(last); frame = win.requestAnimationFrame(pan); };
    if (of) frame = win.requestAnimationFrame(pan);
    this.follow(e, draw, () => {
      win.cancelAnimationFrame(frame);
      g?.remove();
      if (of && d.to.on === of) return; // let go where it began
      if (Math.hypot(last.clientX - e.clientX, last.clientY - e.clientY) >= SHORT) this.store([...this.list, d]);
    }, () => { win.cancelAnimationFrame(frame); g?.remove(); }, of ? this.board.viewport : undefined);
  }

  private erase(e: PointerEvent) {
    const at = this.at(), lines = new Map(this.list.flatMap((d) => { const line = this.line(d, at); return line ? [[d, line] as const] : []; }));
    const gone = new Set<Drawing>();
    const rub = (ev: PointerEvent) => {
      const p = this.world(ev);
      for (const [d, line] of lines) if (!gone.has(d) && hits(line, p, RUBBER / this.board.scale + reach(d) / 2)) { gone.add(d); this.made.get(d)?.remove(); }
    };
    rub(e);
    this.follow(e, (ev) => { const all = ev.getCoalescedEvents?.() ?? []; (all.length ? all : [ev]).forEach(rub); },
      () => { if (gone.size) this.store(this.list.filter((d) => !gone.has(d))); }, () => this.sync());
  }
}
