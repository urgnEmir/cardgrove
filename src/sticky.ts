// Sticky notes of a saved board. No Obsidian imports, so it can be tested with node --test.
import { bounds, type Rect } from "./layout.ts";

export const PAPERS = ["yellow", "peach", "mint", "sky", "lavender", "coral"] as const;
export type Paper = (typeof PAPERS)[number];

// `on`: the card it sticks to and how far from its corner, by the same keys as moved cards. x and y are where it was put last,
// for when that card is no longer on the board. A pinned one cannot be dragged. `edited` is when its text was last written.
// `size`: one line, or as high as its text; w and h stay what was set by hand. `group`: the sticky group it is in; all of a group stick to the same card, or none does.
export interface Sticky { id: string; x: number; y: number; w: number; h: number; text: string; color: Paper; pinned?: true; edited?: number; size?: Size; group?: string; on?: { key: string; x: number; y: number } }

// Its frame is worked out from its notes and not stored, so the two cannot disagree.
export interface StickyGroup { id: string; name: string; color: Paper; folded?: true }
export interface Papers { stickies: Sticky[]; stickyGroups: StickyGroup[] }

export const SIZES = { compact: "Compact", fit: "Fit to text" } as const;
export type Size = keyof typeof SIZES;
export const COMPACT = 40; // px high

export const STICKY = { w: 260, h: 190 };
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
export const stickySize = (w: number, h: number) => ({ w: Math.round(clamp(w, 140, 600)), h: Math.round(clamp(h, 100, 500)) });

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export function newSticky(color: Paper): Sticky {
  return { id: newId(), x: 0, y: 0, ...STICKY, text: "", color };
}

export function cleanStickies(v: unknown): Sticky[] {
  if (!Array.isArray(v)) return [];
  return (v as (Sticky | null)[]).filter((s): s is Sticky => !!s && typeof s.id === "string" && typeof s.text === "string" && [s.x, s.y, s.w, s.h].every(Number.isFinite)).map(({ id, x, y, w, h, text, color, pinned, edited, size, group, on }) => ({
    id, x, y, ...stickySize(w, h), text, color: PAPERS.find((p) => p === color) ?? "yellow",
    ...(pinned === true && { pinned }), ...(Number.isFinite(edited) && { edited }), ...((size === "compact" || size === "fit") && { size }), ...(typeof group === "string" && { group }),
    ...(on && typeof on.key === "string" && Number.isFinite(on.x) && Number.isFinite(on.y) && { on: { key: on.key, x: on.x, y: on.y } }),
  }));
}

// What is saved about sticky notes and their groups, made to fit together.
export function cleanPapers(stickies: unknown, groups: unknown): Papers {
  const found = ((Array.isArray(groups) ? groups : []) as (StickyGroup | null)[]).filter((g): g is StickyGroup => !!g && typeof g.id === "string" && typeof g.name === "string").map(({ id, name, color, folded }) => ({
    id, name, color: PAPERS.find((p) => p === color) ?? "yellow", ...(folded === true && { folded }),
  }));
  return soundPapers(cleanStickies(stickies), found);
}

// No group without notes, no note in a group that is not there, and no group on two cards.
export function soundPapers(stickies: Sticky[], groups: StickyGroup[]): Papers {
  const stickyGroups = groups.filter((g, i) => groups.findIndex((x) => x.id === g.id) === i && stickies.some((s) => s.group === g.id));
  const torn = new Map(stickyGroups.map((g) => [g.id, new Set(stickies.filter((s) => s.group === g.id).map((s) => s.on?.key)).size > 1]));
  return {
    stickyGroups,
    stickies: stickies.map((s) => {
      if (!s.group) return s;
      if (!torn.has(s.group)) { const { group: _, ...free } = s; return free; }
      if (!s.on || !torn.get(s.group)) return s;
      const { on: _, ...loose } = s;
      return loose;
    }),
  };
}

const GAP = 16;
export const FOLDED = { w: 240, h: 44 };
export function frameOf(notes: Rect[]): Rect {
  const b = bounds(notes);
  return { x: b.x - GAP, y: b.y - GAP - 8, w: b.w + 2 * GAP, h: b.h + 2 * GAP + 8 }; // more at the top, for the tab
}

export function groupName(groups: StickyGroup[]): string {
  let n = 1;
  while (groups.some((g) => g.name === `Group ${n}`)) n++;
  return `Group ${n}`;
}

// The same boxes in columns, in reading order, from where the first of them is: each goes under the shortest column, so
// different heights leave no holes. They go below a `fixed` one they would cover.
export function tidied(rects: Rect[], fixed: Rect[] = []): Rect[] {
  if (!rects.length) return [];
  const all = rects.map((_, i) => i).sort((a, b) => rects[a].y - rects[b].y || rects[a].x - rects[b].x);
  const again = packed(rects, all, fixed);
  if (again.every((r, i) => r.x === rects[i].x && r.y === rects[i].y)) return again; // tidy already
  const order: number[] = [];
  let left = all;
  while (left.length) { // by hand nothing is quite level, so what starts beside the upper half of a note is in its row
    const first = rects[left[0]], row = left.filter((i) => rects[i].y < first.y + first.h / 2);
    order.push(...row.sort((a, b) => rects[a].x - rects[b].x));
    left = left.filter((i) => !row.includes(i));
  }
  return packed(rects, order, fixed);
}

function packed(rects: Rect[], order: number[], fixed: Rect[]): Rect[] {
  const cols = Array.from({ length: Math.ceil(Math.sqrt(order.length)) }, () => ({ w: 0, h: 0, notes: [] as number[] }));
  const { x, y } = bounds(rects), out: Rect[] = [];
  for (const i of order) {
    const col = cols.reduce((a, b) => (b.h < a.h ? b : a));
    out[i] = { ...rects[i], y: y + col.h };
    col.notes.push(i);
    col.h += rects[i].h + GAP;
    col.w = Math.max(col.w, rects[i].w);
  }
  let at = x;
  for (const col of cols) { for (const i of col.notes) out[i].x = at; at += col.w + GAP; }
  for (let hit; (hit = fixed.find((f) => out.some((r) => shared(r, f)))); ) {
    const down = hit.y + hit.h + GAP - Math.min(...out.map((r) => r.y));
    for (const r of out) r.y += down;
  }
  return out;
}

const shared = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// The card a sticky sticks to: the one it covers most, or none when it touches no card.
export function cardUnder<C extends { rect: Rect }>(r: Rect, cards: C[]): C | undefined {
  let best: C | undefined, most = 0;
  for (const c of cards) { const n = shared(r, c.rect); if (n > most) { most = n; best = c; } }
  return best;
}

// Puts a sticky somewhere, on the card if there is one, and out of its group. It keeps its own size: `r` can be a compact one.
export function putSticky(s: Sticky, r: Rect, card?: { key: string; rect: Rect }): Sticky {
  const { on: _, group: __, ...rest } = s;
  return { ...rest, x: r.x, y: r.y, ...(card && { on: { key: card.key, x: r.x - card.rect.x, y: r.y - card.rect.y } }) };
}

// The place nearest to the middle of `view` where a new one covers nothing, or the middle itself.
export function freeSpot(view: Rect, taken: Rect[], { w, h } = STICKY): Rect {
  const mid = { x: Math.round(view.x + (view.w - w) / 2), y: Math.round(view.y + (view.h - h) / 2), w, h };
  let best = mid, near = Infinity;
  for (let x = view.x + 20; x + w <= view.x + view.w; x += 40) for (let y = view.y + 20; y + h <= view.y + view.h; y += 40) {
    const r = { x: Math.round(x), y: Math.round(y), w, h }, away = Math.hypot(x - mid.x, y - mid.y);
    if (away < near && !taken.some((t) => shared(r, t))) { near = away; best = r; }
  }
  return best;
}

// The first line that says something, without markup: what a compact one shows.
export function stickyLine(text: string): string {
  const line = text.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "";
  return line.replace(/^\s*(?:#+|>|[-*+]|\d+\.)\s+(?:\[.\]\s+)?/, "").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/[*`]+|~~|==|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "").trim() || text.trim().split("\n")[0];
}

// A first name for the note a sticky becomes.
export function stickyTitle(text: string): string {
  return stickyLine(text).replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
}

// "Today, 14:22", in the clock time of this computer.
export function stickyTime(edited: number, now = Date.now()): string {
  const at = new Date(edited), days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(edited).setHours(0, 0, 0, 0)) / 864e5);
  const year = at.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric";
  const day = days === 0 ? "Today" : days === 1 ? "Yesterday" : at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year });
  return `${day}, ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

// The lines that are tasks, outside of code blocks.
export function taskLines(text: string): number[] {
  let fence = "";
  return text.split("\n").flatMap((line, i) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) { fence = fence ? "" : mark; return []; }
    return !fence && /^[\s>]*(?:[-*+]|\d+[.)])\s+\[.\]\s/.test(line) ? [i] : [];
  });
}

// The text with its nth task ticked, or open again.
export function ticked(text: string, n: number): string {
  const lines = text.split("\n"), i = taskLines(text)[n];
  if (i !== undefined) lines[i] = lines[i].replace(/\[(.)\]/, (_, now) => (now === " " ? "[x]" : "[ ]"));
  return lines.join("\n");
}

// Tags go on a last line of their own.
export function withTag(text: string, tag: string): string {
  if (new RegExp(`(^|\\s)#${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "iu").test(text)) return text;
  const last = text.trimEnd().split("\n").at(-1)!;
  return `${text.trimEnd()}${/^(#[^\s#]+\s*)+$/.test(last) ? " " : "\n\n"}#${tag}`.trimStart();
}
