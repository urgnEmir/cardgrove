// Drawings of a saved board: strokes and arrows. No Obsidian imports, so it can be tested with node --test.
import { bounds, type Rect } from "./layout.ts";
import type { Papers } from "./sticky.ts";

export const INKS = ["ink", "red", "orange", "green", "blue", "violet"] as const; // "ink" is the text color of the theme
export type Ink = (typeof INKS)[number];
export const WIDTHS = [2, 4, 8] as const;
export const MARKER = 4; // a highlighter is this much wider than a pen

export type Pt = [number, number];
// `on`: what it sticks to, as "card|<key of the card>", "sticky|<id>" or "group|<id>". Its points then count from the corner of that.
export interface Stroke { id: string; tool: "pen" | "marker"; color: Ink; width: number; points: Pt[]; on?: string }
export interface End { x: number; y: number; on?: string }
export interface Arrow { id: string; tool: "arrow"; color: Ink; width: number; from: End; to: End }
export type Drawing = Stroke | Arrow;

const num = Number.isFinite as (v: unknown) => v is number;
const round = (v: number) => Math.round(v * 10) / 10;
export const anchors = (d: Drawing): (string | undefined)[] => (d.tool === "arrow" ? [d.from.on, d.to.on] : [d.on]);

// The corners a drawing counts from are given by `at`; null hides it.
export type At = (on: string) => Rect | null;
export const NOWHERE: Rect = { x: 0, y: 0, w: 0, h: 0 };

// What is in the file as a drawing. Each part is checked before it is used.
type Saved = { id: string; tool: string; color: string; width: number; points: Pt[]; on?: string; from?: End; to?: End } | null;

export function cleanDrawings(v: unknown, { stickies, stickyGroups }: Papers): Drawing[] {
  if (!Array.isArray(v)) return [];
  const known = new Set([...stickies.map((s) => `sticky|${s.id}`), ...stickyGroups.map((g) => `group|${g.id}`)]);
  const fine = (on: unknown) => on === undefined || (typeof on === "string" && (on.startsWith("card|") || known.has(on)));
  const end = (e?: End): End | null => (e && num(e.x) && num(e.y) && fine(e.on) ? { x: e.x, y: e.y, ...(e.on && { on: e.on }) } : null);
  return (v as Saved[]).flatMap((d): Drawing[] => {
    if (!d || typeof d.id !== "string") return [];
    const look = { id: d.id, color: INKS.find((c) => c === d.color) ?? "ink", width: WIDTHS.find((w) => w === d.width) ?? WIDTHS[0] };
    if (d.tool === "arrow") {
      const from = end(d.from), to = end(d.to);
      return from && to ? [{ ...look, tool: "arrow", from, to }] : [];
    }
    if ((d.tool !== "pen" && d.tool !== "marker") || !Array.isArray(d.points) || !d.points.length || !fine(d.on)) return [];
    if (!d.points.every((p: unknown) => Array.isArray(p) && p.length === 2 && p.every(num))) return [];
    return [{ ...look, tool: d.tool, points: d.points, ...(d.on && { on: d.on }) }];
  });
}

const apart = ([x, y]: Pt, [ax, ay]: Pt, [bx, by]: Pt): number => {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};

// Leaves out the points that a line through the others misses by less than `off` px (Ramer, Douglas and Peucker).
export function thinned(points: Pt[], off: number): Pt[] {
  const keep = new Set([0, points.length - 1]), todo = [[0, points.length - 1]];
  for (let part; (part = todo.pop()); ) {
    const [a, b] = part;
    let most = off, at = -1;
    for (let i = a + 1; i < b; i++) { const d = apart(points[i], points[a], points[b]); if (d > most) { most = d; at = i; } }
    if (at > 0) { keep.add(at); todo.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep.has(i)).map(([x, y]) => [round(x), round(y)]);
}

// A smooth line: it bends at the points and passes halfway between them. A single point is a dot.
export function strokePath(points: Pt[]): string {
  const [[x, y], ...rest] = points;
  if (!rest.length) return `M${x},${y}h0.01`;
  let d = `M${x},${y}`;
  rest.slice(0, -1).forEach(([px, py], i) => { const [nx, ny] = rest[i + 1]; d += `Q${px},${py} ${round((px + nx) / 2)},${round((py + ny) / 2)}`; });
  const [lx, ly] = rest.at(-1)!;
  return `${d}L${lx},${ly}`;
}

const inside = ([x, y]: Pt, r: Rect | null) => !!r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

// The points along an arrow, from the edge of one box to the edge of the other. They bow a little, so two arrows between
// the same boxes do not lie on each other.
export function arrowLine(from: Pt, to: Pt, a: Rect | null, b: Rect | null): Pt[] {
  const [x1, y1] = from, [x2, y2] = to, cx = (x1 + x2) / 2 - (y2 - y1) * 0.12, cy = (y1 + y2) / 2 + (x2 - x1) * 0.12;
  const all = Array.from({ length: 41 }, (_, i): Pt => {
    const t = i / 40, u = 1 - t;
    return [u * u * x1 + 2 * u * t * cx + t * t * x2, u * u * y1 + 2 * u * t * cy + t * t * y2];
  });
  // Inside one box, or between boxes that overlap, there is no edge to stop at.
  if (inside(to, a) || inside(from, b)) return all;
  const start = all.findLastIndex((p) => inside(p, a)), end = all.findIndex((p) => inside(p, b));
  const cut = all.slice(Math.max(0, start), end < 0 ? undefined : end + 1);
  if (cut.length < 3) return all;
  if (start >= 0) cut[0] = edge(cut[0], cut[1], a!);
  if (end >= 0) cut[cut.length - 1] = edge(cut.at(-1)!, cut.at(-2)!, b!);
  return cut;
}

// Where the way from a point in a box to one outside crosses its edge.
function edge(from: Pt, out: Pt, r: Rect): Pt {
  let a = from, b = out;
  for (let i = 0; i < 8; i++) { const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (inside(mid, r)) a = mid; else b = mid; }
  return b;
}

// The head: a triangle whose tip is the end of the line.
export function headPath(line: Pt[], width: number): string {
  const size = 8 + width * 2.5, tip = line.at(-1)!;
  const back = [...line].reverse().find((p) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) >= size) ?? line[0];
  const turn = Math.atan2(tip[1] - back[1], tip[0] - back[0]);
  const wing = (by: number) => `${round(tip[0] - size * Math.cos(turn + by))},${round(tip[1] - size * Math.sin(turn + by))}`;
  return `M${round(tip[0])},${round(tip[1])}L${wing(0.45)}L${wing(-0.45)}Z`;
}

// The points of a drawing on the board, or null when something it sticks to is not there.
export function placed(d: Drawing, at: At): Pt[] | null {
  const box = (on?: string) => (on ? at(on) : NOWHERE);
  if (d.tool !== "arrow") { const r = box(d.on); return r && d.points.map(([x, y]) => [x + r.x, y + r.y]); }
  const a = box(d.from.on), b = box(d.to.on);
  return a && b && arrowLine([d.from.x + a.x, d.from.y + a.y], [d.to.x + b.x, d.to.y + b.y], d.from.on ? a : null, d.to.on ? b : null);
}

export const reach = (d: Pick<Drawing, "tool" | "width">) => (d.tool === "marker" ? d.width * MARKER : d.width);

export function hits(line: Pt[], p: Pt, within: number): boolean {
  return line.length === 1 ? Math.hypot(p[0] - line[0][0], p[1] - line[0][1]) <= within : line.some((q, i) => i > 0 && apart(p, line[i - 1], q) <= within);
}

export const around = (line: Pt[], width: number): Rect => bounds(line.map(([x, y]) => ({ x: x - width / 2, y: y - width / 2, w: width, h: width })));

// After sticky notes changed: what stuck to a note or group that was deleted goes with it. When only the group is gone and
// its notes are not, its drawings stay where they are.
export function surviving(drawings: Drawing[], now: Papers, before: Papers, at: At): Drawing[] {
  const ids = new Set(now.stickies.map((s) => s.id)), groups = new Set(now.stickyGroups.map((g) => g.id));
  const fate = (on?: string): "keep" | "free" | "drop" => {
    const [kind, id] = on?.split("|") ?? [];
    if (kind === "sticky") return ids.has(id) ? "keep" : "drop";
    if (kind !== "group" || groups.has(id)) return "keep";
    return at(on!) && before.stickies.some((s) => s.group === id && ids.has(s.id)) ? "free" : "drop";
  };
  const loose = (e: End): End => { const r = fate(e.on) === "free" ? at(e.on!)! : null; return r ? { x: round(e.x + r.x), y: round(e.y + r.y) } : e; };
  return drawings.flatMap((d): Drawing[] => {
    const all = anchors(d).map(fate);
    if (all.includes("drop")) return [];
    if (!all.includes("free")) return [d];
    if (d.tool === "arrow") return [{ ...d, from: loose(d.from), to: loose(d.to) }];
    const r = at(d.on!)!, { on: _, ...rest } = d;
    return [{ ...rest, points: d.points.map(([x, y]) => [round(x + r.x), round(y + r.y)]) }];
  });
}
