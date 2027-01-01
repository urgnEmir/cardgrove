// Pure geometry for both views. All sizes are fixed so layout never waits on the DOM.

export interface Rect { x: number; y: number; w: number; h: number }

export interface Metrics {
  cardW: number;
  cardH: number;
  gap: number; // between cards inside a group
  groupGap: number; // between groups and the center
  pad: number; // inside a group frame
  header: number; // group tab height
}

export const METRICS: Metrics = { cardW: 220, cardH: 104, gap: 10, groupGap: 56, pad: 12, header: 30 };

export type Density = "compact" | "normal" | "rich";

// Sizes for the focus view, and the height of a card in the trees.
export function metricsFor(density: Density): { metrics: Metrics; treeCardH: number } {
  if (density === "compact") return { metrics: { cardW: 200, cardH: 44, gap: 8, groupGap: 48, pad: 10, header: 26 }, treeCardH: 44 };
  if (density === "rich") return { metrics: { cardW: 244, cardH: 132, gap: 10, groupGap: 60, pad: 12, header: 30 }, treeCardH: 110 };
  return { metrics: METRICS, treeCardH: 84 };
}

export interface GroupInput { id: string; count: number; expanded: boolean; role: "parent" | "child" | "other" }

export interface GroupBox {
  id: string;
  rect: Rect;
  cards: Rect[]; // one per visible card
  deck?: Rect; // the folded stack slot, present when cards are hidden
  hidden: number;
}

// How many slots a group shows: past foldAt, the last slot becomes a deck of the rest.
export function slots(count: number, expanded: boolean, foldAt: number): { cards: number; hidden: number } {
  if (expanded || count <= foldAt) return { cards: count, hidden: 0 };
  return { cards: foldAt - 1, hidden: count - (foldAt - 1) };
}

function groupBox(id: string, count: number, expanded: boolean, cols: number, foldAt: number, m: Metrics): GroupBox {
  const s = slots(count, expanded, foldAt);
  const n = s.cards + (s.hidden ? 1 : 0);
  const c = Math.max(1, Math.min(cols, n));
  const rows = Math.ceil(n / c);
  const w = c * m.cardW + (c - 1) * m.gap + 2 * m.pad;
  const h = m.header + rows * m.cardH + (rows - 1) * m.gap + 2 * m.pad;
  const at = (i: number): Rect => ({
    x: m.pad + (i % c) * (m.cardW + m.gap),
    y: m.header + m.pad + Math.floor(i / c) * (m.cardH + m.gap),
    w: m.cardW,
    h: m.cardH,
  });
  const cards = Array.from({ length: s.cards }, (_, i) => at(i));
  return { id, rect: { x: 0, y: 0, w, h }, cards, deck: s.hidden ? at(s.cards) : undefined, hidden: s.hidden };
}

function move(b: GroupBox, x: number, y: number): GroupBox {
  const sh = (r: Rect): Rect => ({ ...r, x: r.x + x, y: r.y + y });
  return { ...b, rect: { ...b.rect, x, y }, cards: b.cards.map(sh), deck: b.deck && sh(b.deck) };
}

export interface FocusLayout { center: Rect; groups: GroupBox[] }

// Layout C: parents above, children below, every other group in a left or right column.
export function focusLayout(centerW: number, centerH: number, groups: GroupInput[], foldAt: number, m = METRICS): FocusLayout {
  const center: Rect = { x: -centerW / 2, y: -centerH / 2, w: centerW, h: centerH };
  const rowCols = 5;
  const side: GroupBox[][] = [[], []]; // left, right
  const heights = [0, 0];
  const top: GroupBox[] = [];
  const bottom: GroupBox[] = [];
  for (const g of groups) {
    if (g.role === "parent") top.push(groupBox(g.id, g.count, g.expanded, rowCols, foldAt, m));
    else if (g.role === "child") bottom.push(groupBox(g.id, g.count, g.expanded, rowCols, foldAt, m));
    else {
      const cols = g.expanded && g.count > 4 ? Math.min(3, Math.ceil(g.count / 4)) : 1;
      const b = groupBox(g.id, g.count, g.expanded, cols, foldAt, m);
      const s = heights[0] <= heights[1] ? 0 : 1;
      side[s].push(b);
      heights[s] += b.rect.h + m.gap * 2;
    }
  }
  const placed: GroupBox[] = [];
  let sideTop = center.y;
  let sideBottom = center.y + center.h;
  side.forEach((col, s) => {
    const total = col.reduce((t, b) => t + b.rect.h, 0) + Math.max(0, col.length - 1) * m.gap * 2;
    let y = -total / 2;
    sideTop = Math.min(sideTop, y);
    sideBottom = Math.max(sideBottom, y + total);
    for (const b of col) {
      const x = s === 0 ? center.x - m.groupGap - b.rect.w : center.x + center.w + m.groupGap;
      placed.push(move(b, x, y));
      y += b.rect.h + m.gap * 2;
    }
  });
  // Rows sit beyond the side columns, so wide rows never overlap them.
  const row = (list: GroupBox[], y: (b: GroupBox) => number) => {
    const total = list.reduce((t, b) => t + b.rect.w, 0) + Math.max(0, list.length - 1) * m.groupGap;
    let x = -total / 2;
    for (const b of list) { placed.push(move(b, x, y(b))); x += b.rect.w + m.groupGap; }
  };
  row(top, (b) => sideTop - m.groupGap - b.rect.h);
  row(bottom, () => sideBottom + m.groupGap);
  return { center, groups: placed };
}

export type Side = "left" | "right" | "top" | "bottom";
export interface PeekInput { id: string; side: Side; anchor: Rect; groups: Omit<GroupInput, "role">[] }

// A second ring: the links of some cards, outside everything in `inner`, which stays as it is.
// Each peek is level with its card unless another one on the same side needs the room.
export function peekLayout(inner: Rect, peeks: PeekInput[], foldAt: number, m = METRICS): Map<string, GroupBox[]> {
  const out = new Map<string, GroupBox[]>();
  const gap = m.gap * 2;
  let area = inner;
  // Above and below come last and go beyond the sides, so the corners stay free.
  for (const pair of [["left", "right"], ["top", "bottom"]] as const) {
    const down = pair[0] === "left"; // peeks at the sides run down, the others run across
    const length = (r: Rect) => (down ? r.h : r.w);
    const placed: Rect[] = [];
    for (const side of pair) {
      const list = peeks.filter((p) => p.side === side).map((p) => {
        const boxes = p.groups.map((g) => groupBox(g.id, g.count, g.expanded, g.expanded && g.count > 4 ? Math.min(3, Math.ceil(g.count / 4)) : 1, foldAt, m));
        const size = boxes.reduce((t, b) => t + length(b.rect) + gap, -gap);
        const mid = down ? p.anchor.y + p.anchor.h / 2 : p.anchor.x + p.anchor.w / 2;
        return { id: p.id, boxes, size, mid };
      }).sort((a, b) => a.mid - b.mid);
      let free = -Infinity;
      const starts = list.map((l) => { const at = Math.max(l.mid - l.size / 2, free); free = at + l.size + gap; return at; });
      const shift = starts.reduce((t, at, i) => t + at - (list[i].mid - list[i].size / 2), 0) / (list.length || 1);
      list.forEach((l, i) => {
        let at = starts[i] - shift;
        out.set(l.id, l.boxes.map((b) => {
          const { w, h } = b.rect;
          const x = side === "left" ? area.x - m.groupGap - w : side === "right" ? area.x + area.w + m.groupGap : at;
          const y = side === "top" ? area.y - m.groupGap - h : side === "bottom" ? area.y + area.h + m.groupGap : at;
          at += length(b.rect) + gap;
          const box = move(b, x, y);
          placed.push(box.rect);
          return box;
        }));
      });
    }
    area = bounds([area, ...placed]);
  }
  return out;
}

export interface BranchLayout {
  nodes: Map<string, Rect>;
  links: [string, string][];
  frames: { parent: string; rect: Rect; members: string[] }[]; // grids of childless notes, linked to the parent as one box
}

const PACK_AFTER = 6; // more childless siblings than this go into a grid instead of one long row
const FRAME_PAD = 12;

function grid(names: string[], w: number, h: number, gap = 12) {
  const cols = Math.max(Math.min(names.length, 5), Math.ceil(Math.sqrt(names.length)));
  const rows = Math.ceil(names.length / cols);
  return {
    w: cols * (w + gap) - gap,
    h: rows * (h + gap) - gap,
    cells: names.map((n, i) => [n, { x: (i % cols) * (w + gap), y: Math.floor(i / cols) * (h + gap), w, h }] as [string, Rect]),
  };
}

// Top-down tree: each node is centered over the total width of its subtree.
export function branchLayout(root: string, children: Map<string, string[]>, w: number, h: number, gapX = 24, gapY = 70): BranchLayout {
  const width = new Map<string, number>();
  const split = (n: string) => {
    const kids = children.get(n) ?? [];
    const leaves = kids.filter((k) => !children.get(k)?.length);
    return leaves.length > PACK_AFTER ? { row: kids.filter((k) => children.get(k)?.length), pack: grid(leaves, w, h) } : { row: kids, pack: null };
  };
  const below = (n: string) => {
    const { row, pack } = split(n);
    const widths = row.map((k) => width.get(k)!);
    if (pack) widths.push(pack.w + 2 * FRAME_PAD);
    return widths.reduce((t, v) => t + v, 0) + Math.max(0, widths.length - 1) * gapX;
  };
  const measure = (n: string) => {
    for (const k of children.get(n) ?? []) measure(k);
    width.set(n, Math.max(w, below(n)));
  };
  measure(root);
  const nodes = new Map<string, Rect>();
  const links: [string, string][] = [];
  const frames: BranchLayout["frames"] = [];
  const place = (n: string, left: number, y: number) => {
    const span = width.get(n)!;
    nodes.set(n, { x: left + (span - w) / 2, y, w, h });
    const { row, pack } = split(n);
    const next = y + h + gapY;
    let x = left + (span - below(n)) / 2;
    for (const k of row) { links.push([n, k]); place(k, x, next); x += width.get(k)! + gapX; }
    if (!pack) return;
    frames.push({ parent: n, rect: { x, y: next, w: pack.w + 2 * FRAME_PAD, h: pack.h + 2 * FRAME_PAD }, members: pack.cells.map(([k]) => k) });
    for (const [k, r] of pack.cells) nodes.set(k, { ...r, x: r.x + x + FRAME_PAD, y: r.y + next + FRAME_PAD });
  };
  place(root, 0, 0);
  return { nodes, links, frames };
}

// Several trees side by side, with the notes that belong to none of them in a grid on top.
export function forestLayout(lone: string[], roots: string[], children: Map<string, string[]>, w: number, h: number): BranchLayout {
  const out: BranchLayout = { nodes: new Map(), links: [], frames: [] };
  const top = grid(lone, w, h);
  const y = lone.length ? top.h + 70 : 0;
  let x = 0;
  for (const root of roots) {
    const tree = branchLayout(root, children, w, h);
    const b = bounds([...tree.nodes.values(), ...tree.frames.map((f) => f.rect)]);
    const shift = (r: Rect): Rect => ({ ...r, x: r.x + x - b.x, y: r.y + y });
    for (const [n, r] of tree.nodes) out.nodes.set(n, shift(r));
    for (const f of tree.frames) out.frames.push({ ...f, rect: shift(f.rect) });
    out.links.push(...tree.links);
    x += b.w + 60;
  }
  const left = roots.length ? (x - 60 - top.w) / 2 : 0;
  for (const [n, r] of top.cells) out.nodes.set(n, { ...r, x: r.x + left });
  return out;
}

// A smooth curve between the facing sides of two boxes. Returns the path and both end points.
// `axis` fixes which sides it uses; "auto" goes by how the boxes lie.
export function connector(a: Rect, b: Rect, axis: "auto" | "horizontal" | "vertical" = "auto"): { d: string; start: number[]; end: number[]; c1: number[]; c2: number[] } {
  const ac = [a.x + a.w / 2, a.y + a.h / 2];
  const bc = [b.x + b.w / 2, b.y + b.h / 2];
  const vertical = axis === "auto" ? b.y + b.h <= a.y || b.y >= a.y + a.h : axis === "vertical";
  let s: [number, number], e: [number, number];
  if (vertical) [s, e] = bc[1] < ac[1] ? [[ac[0], a.y], [bc[0], b.y + b.h]] : [[ac[0], a.y + a.h], [bc[0], b.y]];
  else [s, e] = bc[0] < ac[0] ? [[a.x, ac[1]], [b.x + b.w, bc[1]]] : [[a.x + a.w, ac[1]], [b.x, bc[1]]];
  const k = vertical ? (e[1] - s[1]) / 2 : (e[0] - s[0]) / 2;
  const c1 = vertical ? [s[0], s[1] + k] : [s[0] + k, s[1]];
  const c2 = vertical ? [e[0], e[1] - k] : [e[0] - k, e[1]];
  return { d: `M${s[0]},${s[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${e[0]},${e[1]}`, start: s, end: e, c1, c2 };
}

export interface Curve { start: number[]; c1: number[]; c2: number[]; end: number[] }

// A curve pulled down in the middle, like a loose string.
export function sagged<T extends Curve & { d: string }>(c: T, by: number): T {
  const bent = { ...c, c1: [c.c1[0], c.c1[1] + by], c2: [c.c2[0], c.c2[1] + by] };
  return { ...bent, d: trimmedPath(bent, false, false) };
}

// De Casteljau with its own t per step. With u = v = w it is the point at t; mixed values give the control points of a part.
function blend(c: Curve, u: number, v: number, w: number): [number, number] {
  const mix = (a: number[], b: number[], t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const mid = mix(c.c1, c.c2, u);
  return mix(mix(mix(c.start, c.c1, u), mid, v), mix(mid, mix(c.c2, c.end, u), v), w);
}

export function bezierPoint(p0: number[], p1: number[], p2: number[], p3: number[], t: number): [number, number] {
  return blend({ start: p0, c1: p1, c2: p2, end: p3 }, t, t, t);
}

// Where the curve is `len` away from one of its ends, or null when that half is shorter than `len`.
function arrowT(c: Curve, at: "start" | "end", len: number): number | null {
  const tip = at === "start" ? c.start : c.end;
  const away = (t: number) => { const p = bezierPoint(c.start, c.c1, c.c2, c.end, t); return Math.hypot(p[0] - tip[0], p[1] - tip[1]); };
  if (away(0.5) < len) return null;
  let near = at === "start" ? 0 : 1, far = 0.5;
  for (let i = 0; i < 12; i++) {
    const t = (near + far) / 2;
    if (away(t) < len) near = t;
    else far = t;
  }
  return far;
}

// The middle of an arrowhead's base. It lies on the curve, so the head follows the line even where that bends sharply.
export function arrowBase(c: Curve, at: "start" | "end", len = 10): [number, number] {
  const t = arrowT(c, at, len);
  const p = t === null ? (at === "start" ? c.c1 : c.c2) : bezierPoint(c.start, c.c1, c.c2, c.end, t);
  return [p[0], p[1]];
}

// The curve's path without the parts its arrowheads cover, so the line does not show past the tips.
export function trimmedPath(c: Curve, atStart: boolean, atEnd: boolean, len = 10): string {
  const a = (atStart && arrowT(c, "start", len)) || 0;
  const b = (atEnd && arrowT(c, "end", len)) || 1;
  const [p0, p1, p2, p3] = [blend(c, a, a, a), blend(c, a, a, b), blend(c, a, b, b), blend(c, b, b, b)];
  return `M${p0} C${p1} ${p2} ${p3}`;
}

// Two cards of one row with others between them: a line through the middle would cross those cards.
export function skipsCards(a: Rect, b: Rect): boolean {
  const dx = Math.abs(a.x + a.w / 2 - b.x - b.w / 2), dy = Math.abs(a.y + a.h / 2 - b.y - b.h / 2);
  return dy < Math.min(a.h, b.h) * 0.6 && dx > a.w + 48;
}

// For extra links in a tree: such a pair gets an arc below the row, deeper for each lane. Others get a plain curve.
export function treeCrossConnector(a: Rect, b: Rect, lane: number): ReturnType<typeof connector> {
  if (!skipsCards(a, b)) return connector(a, b);
  const start = [a.x + a.w / 2, a.y + a.h], end = [b.x + b.w / 2, b.y + b.h];
  const y = Math.max(start[1], end[1]) + 26 + lane * 14;
  const c1 = [start[0], y], c2 = [end[0], y];
  return { d: `M${start[0]},${start[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${end[0]},${end[1]}`, start, end, c1, c2 };
}

// An arc over everything between two main notes of a board. Its top, where the label sits, stays above archTopY.
export function boardConnector(a: Rect, b: Rect, archTopY: number, lane: number) {
  const start = [a.x + a.w / 2, a.y];
  const end = [b.x + b.w / 2, b.y];
  const top = archTopY - 42 - lane * 28;
  // A cubic only gets 3/4 of the way to its control points, so they go higher than the top itself.
  const cy = (top - (start[1] + end[1]) / 8) / 0.75;
  const c1 = [start[0], cy];
  const c2 = [end[0], cy];
  const label: [number, number] = [(start[0] + end[0]) / 2, top];
  return { d: `M${start[0]},${start[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${end[0]},${end[1]}`, start, end, c1, c2, label };
}

// How far to the right `r` has to go from `dx` on to stand clear of what is there already.
export function clearOf(r: Rect, dx: number, taken: Rect[], gap: number): number {
  const near = gap / 2;
  for (let hit; (hit = taken.find((t) => t.x < r.x + dx + r.w + near && t.x + t.w > r.x + dx - near && t.y < r.y + r.h + near && t.y + t.h > r.y - near)); ) dx = hit.x + hit.w + gap - r.x;
  return Math.round(dx);
}

// The box to go to with an arrow key, or -1: the nearest on that side, where straight ahead counts as nearer.
export function nextBox(boxes: Rect[], from: Rect, [dx, dy]: [number, number]): number {
  const mid = (r: Rect) => [r.x + r.w / 2, r.y + r.h / 2], [x, y] = mid(from);
  let best = -1, least = Infinity;
  boxes.forEach((r, i) => {
    const [bx, by] = mid(r), ahead = (bx - x) * dx + (by - y) * dy, aside = Math.abs((bx - x) * dy) + Math.abs((by - y) * dx);
    if (ahead > 1 && ahead + 2 * aside < least) { least = ahead + 2 * aside; best = i; }
  });
  return best;
}

export function bounds(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const r = Math.max(...rects.map((r) => r.x + r.w));
  const b = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: r - x, h: b - y };
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// Notes of a path in reading order. Every second row runs back, so the next note is always beside or below.
export function pathLayout(count: number, w: number, h: number, perRow = 5, gapX = 150, gapY = 90): Rect[] {
  return Array.from({ length: count }, (_, i) => {
    const row = Math.floor(i / perRow), at = i % perRow;
    return { x: (row % 2 ? perRow - 1 - at : at) * (w + gapX), y: row * (h + gapY), w, h };
  });
}
