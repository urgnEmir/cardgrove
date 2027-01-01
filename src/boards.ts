// Saved boards, without Obsidian imports so they can be tested with node --test.
import type { Settings } from "./main";
import type { Drawing } from "./draw";
import type { Sticky, StickyGroup } from "./sticky";
import type { At } from "./sync";

export type Mode = "focus" | "branch" | "folder" | "path";

// The links a branch follows; without one it follows parents downwards.
export interface By { type: string; dir: "in" | "out" }

// The appearance settings a board can have for itself; what is missing follows the general one.
export type OwnLook = Partial<Pick<Settings, "theme" | "background" | "density" | "papers">>;
export const ownLook = ({ theme, background, density, papers }: OwnLook): OwnLook => ({ theme, background, density, ...(papers && { papers }) });

// The background after a press of the toggle; `last` is the pattern to come back to.
export const toggledPattern = (now: Settings["background"], last: Settings["pattern"]): Settings["background"] => (now === "none" ? last : "none");

export type Point = [number, number];

// What was moved by hand, by what it is: "<note>" in a tree or path, and in the focus view "<note>|center" for a main note,
// "<note>|<group>" for a group and "<note>|<group>|<card>" for a card taken out of its group. "<note>|frame" is a packed grid of a tree. "<note>|star" is how far a main note is from the middle, with all that was not moved around it.
export type Positions = Record<string, Point>;

export function cleanPositions(v: unknown): Positions {
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(Object.entries(v as Positions).filter(([, p]) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)).map(([k, p]) => [k, [p[0], p[1]]]));
}

// What a saved board brings along. While it is open this replaces the general filters and theme, which stay as they were.
export interface Look extends OwnLook { name: string; hidden: string[]; tags: string; extra: string[]; positions?: Positions; stickies?: Sticky[]; stickyGroups?: StickyGroup[]; drawings?: Drawing[] }

export interface Place { mode: Mode; center: string | null; extras: string[]; folder: string; look: Look | null; by: By | null; avoid: string[] } // avoid: link types a path may not use

// `id` stays when the board is renamed, `at` is the save that changed it last. A board from before there were ids goes by the name it had then.
export interface SavedBoard extends Look { id?: string; at?: At; mode: Mode; notes: string[]; folder: string; expanded: string[]; by?: By | null }

// Where a path ends up after a file or a whole folder was renamed.
export function movedPath(path: string, from: string, to: string, isFolder: boolean): string {
  if (path === from) return to;
  return isFolder && path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
}

// "Folder/Note.md|out:parent": an opened group of a main note. Any part of a key can be a note.
export function movedGroup(key: string, from: string, to: string, isFolder: boolean): string {
  return key.split("|").map((p) => movedPath(p, from, to, isFolder)).join("|");
}

export function movedPositions(positions: Positions, from: string, to: string, isFolder: boolean): Positions {
  return Object.fromEntries(Object.entries(positions).map(([k, p]) => [movedGroup(k, from, to, isFolder), p]));
}

export function movedStickies(stickies: Sticky[], from: string, to: string, isFolder: boolean): Sticky[] {
  return stickies.map((s) => (s.on ? { ...s, on: { ...s.on, key: movedGroup(s.on.key, from, to, isFolder) } } : s));
}

export function movedDrawings(drawings: Drawing[], from: string, to: string, isFolder: boolean): Drawing[] {
  const moved = <T extends { on?: string }>(e: T): T => (e.on ? { ...e, on: movedGroup(e.on, from, to, isFolder) } : e);
  return drawings.map((d) => (d.tool === "arrow" ? { ...d, from: moved(d.from), to: moved(d.to) } : moved(d)));
}

export function renameInBoards(boards: SavedBoard[], from: string, to: string, isFolder: boolean): SavedBoard[] {
  return boards.map((b) => ({
    ...b,
    notes: b.notes.map((p) => movedPath(p, from, to, isFolder)),
    folder: isFolder ? movedPath(b.folder, from, to, true) : b.folder,
    expanded: b.expanded.map((k) => movedGroup(k, from, to, isFolder)),
    ...(b.positions && { positions: movedPositions(b.positions, from, to, isFolder) }),
    ...(b.stickies && { stickies: movedStickies(b.stickies, from, to, isFolder) }),
    ...(b.drawings && { drawings: movedDrawings(b.drawings, from, to, isFolder) }),
  }));
}

const FIELDS = ["mode", "notes", "folder", "by", "hidden", "tags", "extra", "theme", "background", "density", "papers", "expanded", "positions", "stickies", "stickyGroups", "drawings"] as const;
export type BoardField = (typeof FIELDS)[number];

// Whether two values hold the same, whatever order their keys are in.
export function same(a: unknown, b: unknown): boolean {
  const text = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x));
  return text(a) === text(b);
}

// The fields in which two versions of a board differ. One saved before a field existed counts as having it empty.
export function boardChanges(a: SavedBoard, b: SavedBoard): BoardField[] {
  const of = (x: SavedBoard, k: BoardField) => (k === "by" ? x.by ?? null : k === "positions" ? x.positions ?? {} : k === "stickies" || k === "stickyGroups" || k === "drawings" ? x[k] ?? [] : x[k]);
  return FIELDS.filter((k) => !same(of(a, k), of(b, k)));
}

// What such a change is called in the undo list, or null when it is not worth a step: opening a stack only shows more.
export function changeLabel(fields: BoardField[], name: string): string | null {
  const has = (...some: BoardField[]) => some.some((k) => fields.includes(k));
  if (has("mode", "notes", "folder", "by")) return `Change the notes on ${name}`;
  if (has("positions")) return `Move cards on ${name}`;
  if (has("stickies", "stickyGroups")) return `Change the sticky notes on ${name}`;
  if (has("drawings")) return `Change the drawings on ${name}`;
  if (has("hidden", "tags", "extra")) return `Change the filters of ${name}`;
  return has("theme", "background", "density", "papers") ? `Change the look of ${name}` : null;
}

// `to` with only these fields taken from `from`, so what changed elsewhere since stays.
export function withFields(to: SavedBoard, from: SavedBoard, fields: BoardField[]): SavedBoard {
  return { ...to, ...Object.fromEntries(fields.map((k) => [k, structuredClone(from[k])])) };
}

// Two changes of one board, brought together: `theirs` is how it is saved by now, `mine` how it is in this tab, and both came from `base`.
// What only one side changed is taken from there, card by card and sticky note by sticky note. Where both did, `mine` has the last word, but of two texts of a sticky note the later one stays.
export const mergeBoard = (base: SavedBoard, theirs: SavedBoard, mine: SavedBoard) => merge(base, theirs, mine) as SavedBoard;

// Undefined stands for what is not there. Something deleted on one side and changed on the other is kept.
function merge(base: unknown, theirs: unknown, mine: unknown): unknown {
  if (same(theirs, mine) || same(base, theirs)) return mine;
  if (same(base, mine) || mine === undefined) return theirs;
  const written = (v: unknown) => (v as Sticky | undefined)?.edited ?? 0;
  if (written(theirs) > written(mine)) [theirs, mine] = [mine, theirs];
  const [was, a, b] = [base, theirs, mine].map(partsOf);
  if (!a || !b || Array.isArray(theirs) !== Array.isArray(mine)) return mine;
  const all = [...new Set([...b.keys(), ...a.keys()])].map((k) => [k, merge(was?.get(k), a.get(k), b.get(k))] as const).filter(([, v]) => v !== undefined);
  return Array.isArray(mine) ? all.map(([, v]) => v) : Object.fromEntries(all);
}

// What can be merged piece by piece: an object by its keys, a list by the names or ids in it.
function partsOf(v: unknown): Map<string, unknown> | null {
  if (!Array.isArray(v)) return v && typeof v === "object" ? new Map(Object.entries(v)) : null;
  const ids = v.map((x: unknown) => (typeof x === "string" ? x : (x as { id?: unknown } | null)?.id));
  return ids.every((id) => typeof id === "string") ? new Map(v.map((x, i) => [ids[i], x])) : null;
}

export function freeName(boards: SavedBoard[], base: string): string {
  let n = 1;
  while (nameProblem(boards, `${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export function describeBoard(b: SavedBoard): string {
  if (b.mode === "folder") return `${b.folder === "/" ? "Entire vault" : b.folder} · Folder`;
  const first = b.notes[0]?.split("/").pop()!.replace(/\.md$/, "") ?? "";
  if (b.mode === "branch") return `${first} · ${b.by ? `${b.by.type} branch` : "Branch"}`;
  if (b.mode === "path") return `${b.notes.length} notes · Path`;
  return `${b.notes.length > 1 ? `${b.notes.length} notes` : first} · Links`;
}

// Why a name cannot be used, or null. `own` is the name the board already has.
export function nameProblem(boards: SavedBoard[], name: string, own?: string): string | null {
  const key = (s: string) => s.trim().toLowerCase();
  if (!key(name)) return "Give the board a name.";
  return boards.some((b) => b.name !== own && key(b.name) === key(name)) ? `There is already a board called "${name.trim()}".` : null;
}
