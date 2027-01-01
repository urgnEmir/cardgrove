// The sticky notes of a board: drawing, writing and moving them. What is stored about them is in sticky.ts.
import { Component, Keymap, MarkdownRenderer, Menu, Notice, setIcon } from "obsidian";
import type { Board, Piece } from "./board";
import { capital } from "./main";
import { CreateNoteModal, NoteModal, TagModal } from "./modals";
import { COMPACT, FOLDED, PAPERS, SIZES, STICKY, cardUnder, frameOf, freeSpot, groupName, newId, newSticky, putSticky, soundPapers, stickyLine, stickySize, stickyTime, stickyTitle, taskLines, ticked, tidied, withTag, type Paper, type Papers, type Size, type Sticky, type StickyGroup } from "./sticky";
import { snapPoint, trackDrag } from "./drag";
import { bounds, type Rect } from "./layout";

const POP: Keyframe[] = [{ scale: "0.8", opacity: 0 }, { scale: "1.03", opacity: 1, offset: 0.7 }, { scale: "1" }];

const SHORT = 60; // characters: such a text is written larger

// A note while it is carried. One in a folded group has no element.
export interface Held { s: Sticky; el?: HTMLElement; rect: Rect }

// A group during a drag: `box` is where it was, `rest` are its notes that stay, `whole` when none does and it moves as one.
interface Target { g: StickyGroup; el: HTMLElement; id: string; rect: Rect; rest: Rect[]; whole: boolean }

const place = (el: HTMLElement, r: Rect) => Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
const boxOf = (g: StickyGroup, frame: Rect): Rect => (g.folded ? { x: frame.x, y: frame.y, ...FOLDED } : frame);

export class Stickies {
  readonly selected = new Set<string>();
  private targets: Target[] = []; // while something is carried
  private made = new Map<string, { look: string; el: HTMLElement; part: Component }>(); // by id; `part` is what the text has to unload
  private paper: Paper = "yellow"; // for the next one

  private tall = new Map<string, number>(); // how high the text makes those that fit it, by id
  // Tells when a text got another height, whatever the reason: its width, a font, a picture that loaded.
  private watch = new ResizeObserver((entries) => {
    let any = false;
    for (const { target } of entries) {
      const el = target.closest<HTMLElement>(".ct-sticky"), had = this.tall.get(el?.dataset.sticky ?? "");
      if (el && (target as HTMLElement).offsetHeight && this.measure(el) !== had) any = true; // no height: in a tab behind
    }
    if (!any) return;
    if (this.board.drag || this.board.editing) this.board.late ??= false;
    else { this.draw(); this.board.drawings.sync(); this.board.drawMap(); }
  });

  constructor(private board: Board) { board.register(() => this.watch.disconnect()); }

  private measure(el: HTMLElement): number {
    const text = el.querySelector<HTMLElement>(".ct-sticky-text")!, body = text.firstElementChild as HTMLElement;
    const { h } = stickySize(0, Math.ceil(el.offsetHeight - text.clientHeight + body.offsetHeight));
    this.tall.set(el.dataset.sticky!, h);
    return h;
  }

  get list(): Sticky[] { return this.board.look?.stickies ?? []; }
  get groups(): StickyGroup[] { return this.board.look?.stickyGroups ?? []; }
  members(group: string) { return this.list.filter((s) => s.group === group); }

  store(stickies: Sticky[], groups = this.groups) {
    this.board.keep(this.fresh(stickies, groups));
    this.redraw();
  }

  // A group on a card can lose that card, and then its notes must still stand as they do now.
  private fresh(stickies: Sticky[], groups = this.groups): Papers {
    return soundPapers(stickies.map((s) => {
      const r = s.group && s.on ? this.rect(s) : null;
      return r && (r.x !== s.x || r.y !== s.y) ? { ...s, x: r.x, y: r.y } : s;
    }), groups);
  }

  redraw() {
    this.draw();
    this.board.drawings.sync();
    this.board.updateFind(false);
    this.board.syncSelection();
    this.board.drawMap();
  }

  // Changes only these notes.
  private alter(ids: string[], to: (s: Sticky) => Sticky, groups?: StickyGroup[]) { this.store(this.list.map((s) => (ids.includes(s.id) ? to(s) : s)), groups); }
  private change(s: Sticky) { this.alter([s.id], () => s); }

  remove(ids: string[]) {
    const gone = this.board.still ? [] : ids.flatMap((id) => (this.el(id)?.cloneNode(true) as HTMLElement | undefined) ?? []);
    this.store(this.list.filter((s) => !ids.includes(s.id)));
    for (const el of gone) {
      el.addClass("is-leaving");
      this.board.world.append(el);
      this.board.animate(el, [{}, { scale: "0.8", rotate: "4deg", translate: "0 24px", opacity: 0 }], 180)!.onfinish = () => el.remove();
    }
  }
  drop(s: Sticky) { this.remove([s.id]); }

  private cards() { return [...this.board.pieces.values()].filter((p) => p.el.hasClass("ct-card")); }

  // On its card, wherever that is now. Null while the card is folded away; without its card it stands where it was put last.
  private rect({ id, x, y, w, h: own, size, on }: Sticky): Rect | null {
    const h = size === "compact" ? COMPACT : size === "fit" ? this.tall.get(id) ?? own : own;
    if (!on) return { x, y, w, h };
    const card = this.cards().find((p) => p.key === on.key);
    if (card) return { x: card.rect.x + on.x, y: card.rect.y + on.y, w, h };
    const [main, , inGroup] = on.key.split("|");
    const folded = [...this.board.world.querySelectorAll(":scope > :is(.ct-deck, .ct-fold-btn)")].some((el) => this.board.folded.get(el)?.includes(inGroup ?? main));
    return folded ? null : { x, y, w, h };
  }

  // The same, also for one that is folded away.
  private at(s: Sticky): Rect { return this.rect(s) ?? this.rect({ ...s, on: undefined })!; }

  // Draws only these, so writing one does not read every card again. A note that looks as it did keeps its element.
  draw(rects?: Rect[]) {
    const { world, pieces } = this.board;
    world.querySelectorAll(":scope > .ct-sgroup").forEach((n) => n.remove());
    for (const p of pieces.values()) p.els = p.els.filter((el) => !el.matches(".ct-sticky, .ct-sgroup"));
    const at = new Map(this.list.map((s) => [s, this.rect(s)]));
    const folded = new Set<string>();
    for (const g of this.groups) {
      const inside = this.members(g.id).flatMap((s) => at.get(s) ?? []);
      if (g.folded) folded.add(g.id);
      if (!inside.length) continue; // folded away with its card
      const box = boxOf(g, frameOf(inside));
      this.makeGroup(g, box);
      rects?.push(box);
    }
    const old = this.made;
    this.made = new Map();
    let last: HTMLElement | null = null; // they stay in the order of the list, which decides which one lies on top
    for (const [s, r] of at) {
      if (!r || folded.has(s.group!)) continue;
      const look = this.lookOf(s), had = old.get(s.id);
      const first: Element | null = last ? null : world.querySelector(":scope > .ct-sticky");
      if (had?.look === look) {
        old.delete(s.id);
        this.made.set(s.id, had);
        place(had.el, r);
        this.carried(had.el, s.on);
      } else {
        const part = this.board.addChild(new Component());
        this.made.set(s.id, { look, part, el: this.make(s, r, part) });
      }
      const { el } = this.made.get(s.id)!;
      if (!had || had.el !== el || !el.isConnected) { if (last) last.after(el); else world.insertBefore(el, first); }
      last = el;
      rects?.push(r);
    }
    for (const { part, el } of old.values()) {
      this.board.removeChild(part);
      for (const body of el.querySelectorAll(".ct-sticky-body")) this.watch.unobserve(body);
    }
    const keep = new Set([...this.made.values()].map((m) => m.el));
    world.querySelectorAll<HTMLElement>(":scope > .ct-sticky").forEach((el) => { if (!keep.has(el)) el.remove(); });
  }

  // Everything an element shows, apart from where it is. A link looks different once its note exists.
  private lookOf({ text, color, pinned, edited, size }: Sticky): string {
    const { center, canEdit, app } = this.board;
    const links = [...text.matchAll(/\[\[([^\]|#]+)/g)].map((m) => !!app.metadataCache.getFirstLinkpathDest(m[1], center ?? ""));
    return JSON.stringify([text, color, size, pinned, edited && stickyTime(edited), center, canEdit, links]);
  }

  private carried(el: HTMLElement, on: Sticky["on"]) { if (on) this.cards().find((p) => p.key === on.key)?.els.push(el); }

  private make(s: Sticky, at: Rect, part: Component): HTMLElement {
    const now = () => this.list.find((x) => x.id === s.id) ?? s; // it can be moved without being made again
    const el = this.board.node("ct-sticky", at);
    Object.assign(el.dataset, { sticky: s.id, ctPaper: s.color });
    el.toggleClass("is-pinned", !!s.pinned);
    el.toggleClass("is-selected", this.selected.has(s.id));
    this.carried(el, s.on);
    const text = el.createDiv("ct-sticky-text markdown-rendered");
    const small = s.size === "compact", body = text.createDiv("ct-sticky-body");
    if (s.size) el.addClass(`is-${s.size}`);
    if (small) body.setText(stickyLine(s.text));
    else if (s.text.length <= SHORT && !/^\s*#+\s|\n[\s\S]*\n/.test(s.text)) el.addClass("is-short");
    if (s.text && !small) void MarkdownRenderer.render(this.board.app, s.text, body, this.board.center ?? "", part);
    if (s.size === "fit") this.watch.observe(body);
    if (s.edited && !small) el.createDiv({ cls: "ct-sticky-time", text: stickyTime(s.edited) });
    text.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).closest("a");
      if (!a?.hasClass("internal-link")) return;
      e.preventDefault();
      e.stopPropagation();
      void this.board.app.workspace.openLinkText(a.dataset.href ?? a.getText(), this.board.center ?? "", Keymap.isModEvent(e));
    });
    if (!this.board.canEdit) return el;

    text.addEventListener("click", (e) => {
      const box = e.target as HTMLElement, boxes = [...body.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox")].filter((b) => !b.closest(".internal-embed"));
      const n = boxes.indexOf(box as HTMLInputElement);
      if (n < 0 || e.shiftKey) return;
      e.preventDefault(); // it is drawn again from the text
      const { text } = now();
      if (taskLines(text).length !== boxes.length) { this.edit(now(), el); return; } // not sure which line it is
      this.change({ ...now(), text: ticked(text, n), edited: Date.now() });
      this.el(s.id)?.querySelectorAll<HTMLElement>("input.task-list-item-checkbox")[n]?.focus({ preventScroll: true });
    });
    for (const side of ["left", "right"]) {
      const dot = el.createDiv({ cls: `ct-sticky-dot is-${side}`, attr: { title: "Drag onto a card or another sticky note to draw an arrow" } });
      dot.addEventListener("pointerdown", (e) => { if (e.button === 0) { e.stopPropagation(); this.board.drawings.arrowFrom(e, `sticky|${s.id}`); } });
    }
    el.tabIndex = 0;
    el.setAttr("role", "group");
    el.setAttr("aria-description", "Sticky note. Enter edits it, Delete removes it."); // Obsidian would show a label as a tooltip over the text
    this.bar(s, el, now);
    const size = s.pinned || small ? null : el.createDiv({ cls: "ct-sticky-size", attr: { "aria-hidden": "true" } });
    if (size) { setIcon(size, "maximize-2"); el.addClass("can-size"); }
    // Near the top of the board the bar would be cut off, so it goes below.
    const aim = () => {
      const r = el.getBoundingClientRect(), v = this.board.viewport.getBoundingClientRect(), bar = el.querySelector<HTMLElement>(".ct-sticky-bar")!;
      el.toggleClass("is-low", r.top - v.top < 64);
      const half = (bar.offsetWidth * Math.max(1, this.board.scale)) / 2 + 8, mid = r.left + r.width / 2;
      const to = Math.max(v.left + half, Math.min(v.right - half, mid)); // and not past the sides
      bar.style.left = `calc(50% + ${(to - mid) / this.board.scale}px)`;
    };
    el.addEventListener("pointerenter", aim);
    el.addEventListener("focusin", aim);

    const free = (t: HTMLElement) => !t.closest("a, button, textarea, input") && (!t.closest(".ct-sticky-bar") || !!t.closest(".ct-sticky-grip"));
    el.addEventListener("pointerdown", (e) => {
      const t = e.target as HTMLElement;
      if (e.button !== 0 || this.board.drag || s.pinned || !free(t)) return;
      this.board.settle();
      if (!el.isConnected) return;
      const at = this.rect(now())!;
      if (size?.contains(t)) this.resize(e, now(), el, at);
      else if (this.selected.has(s.id)) this.board.carry(e, at, this.board.selectedPieces(), this.picked());
      else this.board.carry(e, at, [], [now()]);
    });
    el.addEventListener("click", (e) => {
      if (!e.shiftKey || !free(e.target as HTMLElement) && !(e.target as HTMLElement).closest(".ct-sticky-text a")) return;
      e.preventDefault();
      e.stopPropagation(); // a link in the text is not opened
      this.toggle([s.id]);
    }, { capture: true });
    el.addEventListener("dblclick", (e) => { if (!e.shiftKey && free(e.target as HTMLElement)) this.edit(now(), el); });
    el.addEventListener("keydown", (e) => {
      if (e.target !== el || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Enter") this.edit(now(), el);
      else if (e.key === "Delete") { this.remove(this.selected.has(s.id) ? [...this.selected] : [s.id]); this.board.contentEl.focus(); }
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    el.addEventListener("contextmenu", (e) => {
      if ((e.target as HTMLElement).closest("textarea")) return;
      e.preventDefault();
      this.menu(now()).showAtMouseEvent(e);
    });
    return el;
  }

  // Floats over the note while the mouse is on it. It keeps its size when the board is zoomed out.
  private bar(s: Sticky, el: HTMLElement, now: () => Sticky) {
    const bar = el.createDiv("ct-sticky-bar").createDiv({ cls: "ct-sticky-tools", attr: { role: "toolbar", "aria-label": "Sticky note" } });
    bar.addEventListener("mousedown", (e) => e.preventDefault()); // a text being typed keeps the cursor
    setIcon(bar.createSpan("ct-sticky-grip"), "grip-vertical");
    for (const color of PAPERS) {
      const b = bar.createEl("button", { cls: "ct-paper", attr: { "aria-label": capital(color), "aria-pressed": String(color === s.color) } });
      b.dataset.ctPaper = color;
      b.onclick = () => {
        if (!el.hasClass("is-editing")) { this.color(now(), color); return; }
        this.paper = color; // saved together with the text
        el.dataset.ctPaper = color;
        for (const x of bar.querySelectorAll(".ct-paper")) x.setAttribute("aria-pressed", String(x === b));
      };
    }
    bar.createSpan("ct-sticky-line");
    // What was being typed is saved first, so each of these works on the note as it is then.
    const act = (run: (now: Sticky) => void) => () => {
      this.board.settle();
      const now = this.list.find((x) => x.id === s.id);
      if (now) run(now);
    };
    this.board.button(bar, "pin", s.pinned ? "Unpin" : "Pin in place", act(({ pinned, ...now }) => this.change(pinned ? now : { ...now, pinned: true }))).toggleClass("is-active", !!s.pinned);
    this.board.button(bar, "tag", "Add a tag", () => {
      const area = el.querySelector("textarea");
      if (area) { area.setRangeText("#", area.selectionStart, area.selectionEnd, "end"); return; }
      new TagModal(this.board.app, "Tag this sticky note", this.board.plugin.allTags(), (tag) => act((now) => this.change({ ...now, text: withTag(now.text, tag), edited: Date.now() }))(), "Written at the end of the sticky note.").open();
    });
    this.board.button(bar, "file-code", "Switch between Markdown and the finished text", () => { if (this.board.editing) this.board.editing(); else this.edit(now(), el); }).addClass("ct-sticky-md");
    const more = this.board.button(bar, "more-horizontal", "More", () => {
      const { left, bottom } = more.getBoundingClientRect();
      act((now) => this.menu(now).showAtPosition({ x: left, y: bottom + 6 }, el.doc))();
    });
  }

  el(id: string) { return [...this.board.world.querySelectorAll<HTMLElement>(":scope > .ct-sticky")].find((n) => n.dataset.sticky === id); }

  private menu(s: Sticky): Menu {
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Edit").setIcon("pencil").onClick(() => window.setTimeout(() => { const el = this.el(s.id); if (el) this.edit(s, el); })));
    menu.addItem((i) => i.setTitle("Duplicate").setIcon("copy").onClick(() => this.duplicate([s])));
    menu.addSeparator();
    this.sizeItems(menu, [s]);
    menu.addSeparator();
    if (s.group) menu.addItem((i) => i.setTitle("Take out of the group").setIcon("ungroup").onClick(() => this.alter([s.id], ({ group: _, ...free }) => free)));
    else menu.addItem((i) => i.setTitle("Put in a new group").setIcon("group").onClick(() => this.group([s])));
    menu.addItem((i) => i.setTitle("Convert to note…").setIcon("file-plus").onClick(() => this.toNote(s)));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Delete").setIcon("trash-2").onClick(() => this.drop(s)));
    return menu;
  }

  private sizeItems(menu: Menu, notes: Sticky[]) {
    const add = (title: string, icon: string, size?: Size) => menu.addItem((i) => i.setTitle(title).setIcon(icon).setChecked(notes.every((s) => s.size === size)).onClick(() => this.setSize(notes.map((s) => s.id), size)));
    add("Standard", "square");
    add(SIZES.compact, "minus", "compact");
    add(SIZES.fit, "move-vertical", "fit");
  }

  private setSize(ids: string[], size?: Size) {
    const was = new Map(ids.map((id) => [id, this.el(id)?.offsetHeight]));
    this.alter(ids, ({ size: _, ...s }) => (size ? { ...s, size } : s));
    for (const [id, h] of was) if (h) this.board.animate(this.el(id), [{ height: `${h}px` }, {}], 180);
  }

  private color(s: Sticky, color: Paper) {
    this.paper = color;
    if (s.color === color) return;
    const old = this.el(s.id);
    const from = old ? getComputedStyle(old).backgroundColor : "";
    this.change({ ...s, color });
    if (from) this.board.animate(this.el(s.id), [{ backgroundColor: from }, {}], 220);
  }

  // On a card's corner, around a point, or where there is room on screen.
  add({ on, at }: { on?: Piece; at?: number[] } = {}) {
    if (!this.board.canEdit) return;
    if (!this.board.shown.size) { new Notice("Open a note or a folder first."); return; }
    this.board.settle();
    const { w, h } = STICKY;
    let r: Rect;
    if (on) r = { x: on.rect.x + on.rect.w - 24, y: on.rect.y + 14 - h, w, h };
    else if (at) r = { x: Math.round(at[0] - w / 2), y: Math.round(at[1] - h / 2), w, h };
    else {
      const v = this.board.viewport, taken = [...this.board.world.querySelectorAll<HTMLElement>(":scope > .ct-node")].map((n) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }));
      r = freeSpot({ x: -this.board.tx / this.board.scale, y: -this.board.ty / this.board.scale, w: v.clientWidth / this.board.scale, h: v.clientHeight / this.board.scale }, taken);
    }
    const s = on ? putSticky(newSticky(this.paper), r, on) : this.settled(newSticky(this.paper), r);
    const el = this.make(s, { ...r, x: s.x, y: s.y }, new Component()); // made again once it is saved
    this.board.animate(el, POP, 220);
    window.setTimeout(() => { if (el.isConnected) this.edit(s, el, true); }); // a menu that closes takes the cursor with it
  }

  // Saved when the field is left. One without text is taken off the board.
  private edit(s: Sticky, el: HTMLElement, fresh = false) {
    if (!this.board.canEdit) return;
    this.board.settle();
    if (!el.isConnected) return;
    const area = el.createEl("textarea", { attr: { "aria-label": "Text of the sticky note", placeholder: "Write here. Markdown works." } });
    area.value = s.text;
    el.addClass("is-editing");
    // Written at the size that was set by hand; one that fits its text grows along.
    const own = parseFloat(el.style.height), room = () => {
      if (s.size === "compact") el.style.height = `${s.h}px`;
      if (s.size !== "fit") return;
      Object.assign(area.style, { flex: "none", height: "0" }); // or it would never get lower
      const need = area.scrollHeight;
      Object.assign(area.style, { flex: "", height: "" });
      el.style.height = `${stickySize(0, Math.max(own, need + 34)).h}px`; // 34: the padding and edge of the paper
    };
    room();
    area.addEventListener("input", room);
    this.board.late = null;
    const done = () => {
      if (this.board.editing !== done) return;
      this.board.editing = null;
      const late = this.board.late, text = area.value.trimEnd(), color = el.dataset.ctPaper as Paper;
      this.board.late = null;
      area.remove();
      if (fresh && !text.trim()) el.remove();
      else if (fresh) this.store([...this.list, { ...s, text, color, edited: Date.now() }]);
      else if (!text.trim()) this.drop(s);
      else if (text !== s.text || color !== s.color) this.change({ ...s, text, color, ...(text !== s.text && { edited: Date.now() }) });
      else { el.removeClass("is-editing"); el.style.height = `${own}px`; }
      if (late !== null) this.board.render(late);
    };
    this.board.editing = done;
    area.addEventListener("blur", done);
    area.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return; // Ctrl+Enter is in Board.bindKeys
      e.preventDefault();
      e.stopPropagation();
      done();
      this.board.contentEl.focus();
    });
    area.focus();
  }

  private resize(e: PointerEvent, s: Sticky, el: HTMLElement, at: Rect) {
    const { board } = this, from = board.toWorld(e.clientX, e.clientY);
    const g = this.groups.find((x) => x.id === s.group), frame = g && this.groupEl(g.id);
    const others = g ? this.members(g.id).filter((x) => x.id !== s.id).flatMap((x) => this.rect(x) ?? []) : [];
    let now = at, last = e;
    const put = (r: Rect) => {
      place(el, r);
      now = s.size === "fit" ? { ...r, h: this.measure(el) } : r;
      place(el, now); if (frame) place(frame, frameOf([...others, now]));
      board.drawings.sync();
    };
    const follow = () => {
      const [x, y] = board.toWorld(last.clientX, last.clientY), w = at.w + x - from[0], h = at.h + y - from[1];
      const [sw, sh] = last.shiftKey ? snapPoint(w, h) : [w, h];
      put({ ...at, ...stickySize(sw, sh) });
    };
    board.late = null;
    const drag = (board.drag = { keys: new Set<string>(), cancel: () => {} });
    drag.cancel = trackDrag(e, {
      start: () => { board.clearHover(); board.world.addClass("is-moving"); el.addClass("is-moved"); },
      move: (ev) => { last = ev; follow(); },
      frame: () => { if (board.panAtEdge(last)) follow(); },
      drop: () => this.change({ ...s, w: now.w, ...(s.size !== "fit" && { h: now.h }) }),
      cancel: () => put(at),
      end: () => {
        board.drag = null;
        board.world.removeClass("is-moving");
        el.removeClass("is-moved");
        const late = board.late;
        board.late = null;
        if (late !== null) board.render(late);
      },
    });
  }

  // ---- being carried: Board.carry moves the elements, this decides where they belong ----

  // Those of `notes` that move by themselves: not a pinned one, and not one on a card that is carried as well.
  hold(notes: Sticky[], cards: Set<string>, group?: string): Held[] {
    const held = notes.filter((s) => (group || !s.pinned) && !(s.on && cards.has(s.on.key))).flatMap((s) => { const rect = this.rect(s); return rect ? [{ s, rect, el: this.el(s.id) }] : []; });
    const ids = new Set(held.map((h) => h.s.id));
    this.targets = held.length ? this.groups.flatMap((g) => {
      const el = this.groupEl(g.id), notes = this.members(g.id), rest = notes.filter((s) => !ids.has(s.id)).flatMap((s) => this.rect(s) ?? []);
      return el ? [{ g, el, id: g.id, rect: this.box(g), rest, whole: g.id === group || (!rest.length && notes.length > 1) }] : [];
    }) : [];
    return held;
  }

  private box(g: StickyGroup): Rect { return boxOf(g, frameOf(this.members(g.id).map((s) => this.at(s)))); }

  // Leaving takes being dropped clear of the frame as it was, so a note at its edge can be nudged.
  private target(h: Held) { return this.targets.find((t) => t.whole && t.id === h.s.group) ?? cardUnder(h.rect, this.targets.filter((t) => !t.whole)); }

  // A group sticks to the card its tab is dropped on; its frame is too large to tell.
  private under(t: Target) {
    const x = parseFloat(t.el.style.left), y = parseFloat(t.el.style.top), tab = t.el.querySelector<HTMLElement>(":scope > .ct-tab")!;
    return cardUnder({ x: x + tab.offsetLeft, y: y + tab.offsetTop, w: tab.offsetWidth, h: tab.offsetHeight }, this.cards());
  }

  private unmark() { this.board.world.querySelectorAll(":scope > .ct-drop").forEach((n) => n.removeClass("ct-drop")); }

  follow(held: Held[]) {
    this.unmark();
    const to = held.map((h) => this.target(h));
    for (const t of this.targets) {
      const inside = held.filter((_, i) => to[i] === t).map((h) => h.rect);
      if (t.whole || !t.g.folded) place(t.el, t.rest.length + inside.length ? boxOf(t.g, frameOf([...t.rest, ...inside])) : t.rect);
      if (t.whole) this.under(t)?.el.addClass("ct-drop");
      else if (inside.length) t.el.addClass("ct-drop");
    }
    const cards = this.cards();
    held.forEach((h, i) => { if (!to[i]) cardUnder(h.rect, cards)?.el.addClass("ct-drop"); });
  }

  // What to save after the drop, or null when nothing changed.
  dropped(held: Held[]): Papers | null {
    const next = new Map(held.map((h) => {
      const t = this.target(h);
      return [h.s.id, t?.whole ? { ...putSticky(h.s, h.rect, this.under(t)), group: t.id } : this.settled(h.s, h.rect, t ?? null)];
    }));
    const papers = this.fresh(this.list.map((s) => s)), moved = soundPapers(papers.stickies.map((s) => next.get(s.id) ?? s), papers.stickyGroups);
    return JSON.stringify(moved) === JSON.stringify(papers) ? null : moved;
  }

  letGo() { this.unmark(); this.targets = []; }

  // A note put somewhere: into the group it touches, else onto the card.
  private settled(s: Sticky, r: Rect, to: { id: string } | null = cardUnder(r, this.groups.filter((g) => this.groupEl(g.id)).map((g) => ({ id: g.id, rect: this.box(g) }))) ?? null): Sticky {
    const g = to && this.groups.find((x) => x.id === to.id);
    if (!g) return putSticky(s, r, cardUnder(r, this.cards()));
    const notes = this.members(g.id);
    if (g.folded && s.group !== g.id) { const b = bounds(notes.map((n) => this.at(n))); r = { ...r, x: b.x, y: b.y + b.h + 16 }; } // not where the folded group lies
    const m = notes.find((n) => n.on), at = m && this.at(m);
    return { ...putSticky(s, r, m && { key: m.on!.key, rect: { x: at!.x - m.on!.x, y: at!.y - m.on!.y, w: 0, h: 0 } }), group: g.id };
  }

  // ---- several at once ----

  picked() { return this.list.filter((s) => this.selected.has(s.id)); }
  shown(): Held[] { return this.list.flatMap((s) => { const el = this.el(s.id), rect = el && this.rect(s); return rect ? [{ s, el, rect }] : []; }); }

  toggle(ids: string[]) {
    if (!this.board.canEdit) return;
    const off = ids.every((id) => this.selected.has(id));
    for (const id of ids) if (off) this.selected.delete(id); else this.selected.add(id);
    this.board.syncSelection();
  }

  // Marks the selected ones and returns how many there are. One that is out of sight must not be changed unseen.
  syncSelected(): number {
    const els = [...this.board.world.querySelectorAll<HTMLElement>(":scope > .ct-sticky:not(.is-leaving)")], ids = new Set(els.map((el) => el.dataset.sticky!));
    for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);
    for (const el of els) el.toggleClass("is-selected", this.selected.has(el.dataset.sticky!));
    return this.selected.size;
  }

  // The part of the selection bar that is about sticky notes.
  tools(bar: HTMLElement, action: (text: string, run: (b: HTMLElement) => void) => void) {
    for (const color of PAPERS) {
      const b = bar.createEl("button", { cls: "ct-paper", attr: { "aria-label": `${capital(color)} paper` } });
      b.dataset.ctPaper = color;
      b.onclick = () => { this.paper = color; this.alter([...this.selected], (s) => ({ ...s, color })); };
    }
    action("Group", () => this.group(this.picked()));
    if (this.selected.size > 1) action("Tidy up", () => this.tidy(this.picked()));
    action("Size", (b) => {
      const menu = new Menu(), r = b.getBoundingClientRect();
      this.sizeItems(menu, this.picked());
      menu.showAtPosition({ x: r.left, y: r.top }, b.doc);
    });
    action("Duplicate", () => this.duplicate(this.picked()));
    action("Delete", () => this.remove([...this.selected]));
  }

  private duplicate(notes: Sticky[]) {
    const copies = notes.map((s) => {
      const at = this.at(s), r = { x: at.x + 24, y: at.y + 24, w: s.w, h: s.h };
      const { pinned: _, ...copy } = s, id = newId();
      return this.settled({ ...copy, id }, r, s.group ? { id: s.group } : null);
    });
    if (notes.some((s) => this.selected.has(s.id))) { this.selected.clear(); for (const c of copies) this.selected.add(c.id); }
    this.store([...this.list, ...copies]);
    for (const c of copies) this.board.animate(this.el(c.id), POP, 220);
  }

  private tidy(notes: Sticky[]) {
    const free = notes.filter((s) => !s.pinned), at = (s: Sticky) => this.at(s);
    const cells = tidied(free.map(at), notes.filter((s) => s.pinned).map(at));
    const to = new Map(free.map((s, i) => [s.id, { x: cells[i].x - at(s).x, y: cells[i].y - at(s).y }]));
    this.board.glide(() => this.alter([...to.keys()], (s) => {
      const by = to.get(s.id)!, { x, y } = at(s);
      return { ...s, x: x + by.x, y: y + by.y, ...(s.on && { on: { key: s.on.key, x: s.on.x + by.x, y: s.on.y + by.y } }) };
    }));
  }

  // ---- groups ----

  private groupEl(id: string) { return [...this.board.world.querySelectorAll<HTMLElement>(":scope > .ct-sgroup")].find((n) => n.dataset.stickyGroup === id); }

  group(notes: Sticky[]) {
    if (!notes.length) return;
    const g: StickyGroup = { id: newId(), name: groupName(this.groups), color: notes[0].color };
    this.selected.clear();
    this.alter(notes.map((s) => s.id), (s) => ({ ...s, group: g.id }), [...this.groups, g]);
    this.board.animate(this.groupEl(g.id), [{ opacity: 0, scale: "0.97" }, { opacity: 1, scale: "1" }], 200);
    window.setTimeout(() => this.rename(g.id)); // a menu that closes takes the cursor with it
  }

  private changeGroup(id: string, to: Partial<StickyGroup>) { this.store(this.list, this.groups.map((g) => (g.id === id ? { ...g, ...to } : g))); }

  private fold(g: StickyGroup) {
    const { folded, ...open } = g;
    this.store(this.list, this.groups.map((x) => (x.id !== g.id ? x : folded ? open : { ...open, folded: true })));
    this.board.animate(this.groupEl(g.id), [{ opacity: 0.4, scale: "0.97" }, { opacity: 1, scale: "1" }], 200);
    if (folded) for (const s of this.members(g.id)) this.board.animate(this.el(s.id), [{ opacity: 0, scale: "0.85", translate: "0 -16px" }, { opacity: 1, scale: "1", translate: "0 0" }], 220);
    this.groupEl(g.id)?.querySelector<HTMLElement>(".ct-sgroup-fold")?.focus({ preventScroll: true });
  }

  private makeGroup(g: StickyGroup, box: Rect) {
    const { board } = this, el = board.node("ct-sgroup", box), notes = this.members(g.id);
    Object.assign(el.dataset, { stickyGroup: g.id, ctPaper: g.color });
    el.toggleClass("is-folded", !!g.folded);
    this.carried(el, notes[0].on);
    const tab = el.createDiv("ct-tab");
    if (board.canEdit) board.button(tab, g.folded ? "chevron-right" : "chevron-down", g.folded ? "Unfold the group" : "Fold the group", () => { board.settle(); this.fold(g); }).addClass("ct-sgroup-fold");
    tab.createSpan({ cls: "ct-sgroup-name", text: g.name });
    tab.createSpan({ cls: "ct-count", text: String(notes.length) });
    if (!board.canEdit) return;
    const more = board.button(tab, "more-horizontal", "More", () => {
      const { left, bottom } = more.getBoundingClientRect();
      board.settle();
      this.groupMenu(g).showAtPosition({ x: left, y: bottom + 6 }, el.doc);
    });
    const free = (e: Event) => !(e.target as HTMLElement).closest("button, input");
    const grip = g.folded ? el : tab;
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || board.drag || !free(e)) return;
      board.settle();
      if (el.isConnected) board.carry(e, box, [], this.members(g.id), g.id);
    });
    grip.addEventListener("click", (e) => { if (e.shiftKey && free(e) && !g.folded) this.toggle(notes.map((s) => s.id)); });
    grip.addEventListener("dblclick", (e) => { if (!e.shiftKey && free(e)) this.rename(g.id); });
    grip.addEventListener("contextmenu", (e) => {
      if (!free(e)) return;
      e.preventDefault();
      this.groupMenu(g).showAtMouseEvent(e);
    });
  }

  private groupMenu(g: StickyGroup): Menu {
    const menu = new Menu(), ids = this.members(g.id).map((s) => s.id);
    menu.addItem((i) => i.setTitle("Rename").setIcon("pencil").onClick(() => window.setTimeout(() => this.rename(g.id))));
    menu.addItem((i) => i.setTitle(g.folded ? "Unfold" : "Fold").setIcon(g.folded ? "chevrons-up-down" : "chevrons-down-up").onClick(() => this.fold(g)));
    if (!g.folded) {
      menu.addItem((i) => i.setTitle("Tidy up").setIcon("layout-grid").onClick(() => this.tidy(this.members(g.id))));
      menu.addItem((i) => i.setTitle("Select its stickies").setIcon("box-select").onClick(() => { this.selected.clear(); this.toggle(ids); }));
      menu.addSeparator();
      this.sizeItems(menu, this.members(g.id));
    }
    menu.addSeparator();
    for (const color of PAPERS) menu.addItem((i) => {
      i.setTitle(capital(color)).setChecked(color === g.color).onClick(() => this.changeGroup(g.id, { color }));
      const { dom } = i;
      if (!dom) return;
      dom.addClass("ct-type-item");
      dom.dataset.ctPaper = color;
      dom.style.setProperty("--ct-color", "var(--ct-paper)");
    });
    menu.addSeparator();
    menu.addItem((i) => i.setTitle("Ungroup").setIcon("ungroup").onClick(() => this.alter(ids, ({ group: _, ...free }) => free)));
    menu.addItem((i) => i.setTitle("Delete group and stickies").setIcon("trash-2").onClick(() => this.remove(ids)));
    return menu;
  }

  // Enter or leaving the field keeps the name, Escape does not.
  private rename(id: string) {
    const { board } = this;
    if (!board.canEdit) return;
    board.settle();
    const g = this.groups.find((x) => x.id === id), label = this.groupEl(id)?.querySelector<HTMLElement>(".ct-sgroup-name");
    if (!g || !label) return;
    const input = createEl("input", { cls: "ct-sgroup-input", attr: { type: "text", "aria-label": "Name of the group", maxlength: "60" } });
    input.value = g.name;
    label.replaceWith(input);
    board.late = null;
    const done = (keep = true) => {
      if (board.editing !== save) return;
      board.editing = null;
      const late = board.late, title = input.value.trim();
      board.late = null;
      if (keep && title && title !== g.name) this.changeGroup(id, { name: title });
      else input.replaceWith(label);
      if (late !== null) board.render(late);
    };
    const save = () => done();
    board.editing = save;
    input.addEventListener("blur", save);
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      done(e.key === "Enter");
      board.contentEl.focus();
    });
    input.focus();
    input.select();
  }

  // The new note is linked to the card the sticky is on, else to the main note; a folder has none, so it is asked for.
  private toNote(s: Sticky) {
    const [main, , inGroup] = s.on?.key.split("|") ?? [];
    const from = [inGroup ?? main, this.board.mode === "folder" ? null : this.board.center].find((p) => p && this.board.plugin.notes.has(p));
    const make = (path: string) => new CreateNoteModal(this.board.plugin, path, () => this.drop(s), { name: stickyTitle(s.text), text: s.text }).open();
    if (from) make(from);
    else new NoteModal(this.board.app, (f) => make(f.path), "Link the new note to…").open();
  }
}
