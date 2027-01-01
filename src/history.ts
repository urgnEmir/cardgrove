// Undo and redo, without Obsidian imports so they can be tested with node --test.
import type { SavedBoard } from "./boards";

export interface UndoEntry {
  label: string;
  undo(): Promise<boolean> | boolean; // false: it could not be done, and the step is dropped
  redo(): Promise<boolean> | boolean;
  files?: { path: string }[]; // notes it writes to, kept up to date when they are renamed
  boards?: [before: SavedBoard, after: SavedBoard]; // a saved board it changes, kept up to date in the same way
}

export class UndoStack {
  private done: UndoEntry[] = [];
  private undone: UndoEntry[] = [];
  private busy = false;
  private readonly max: number;

  constructor(max = 40) { this.max = max; }

  push(entry: UndoEntry) {
    this.done.push(entry);
    if (this.done.length > this.max) this.done.shift();
    this.undone = [];
  }

  get nextUndo() { return this.done.at(-1)?.label; }
  get nextRedo() { return this.undone.at(-1)?.label; }
  all() { return [...this.done, ...this.undone]; }
  clear() { this.done = []; this.undone = []; }

  undo() { return this.step(this.done, this.undone, "undo"); }
  redo() { return this.step(this.undone, this.done, "redo"); }

  // A step that fails is dropped, so the one before it can still be reached.
  private async step(from: UndoEntry[], to: UndoEntry[], how: "undo" | "redo"): Promise<{ entry: UndoEntry; ok: boolean } | null> {
    const entry = from.at(-1);
    if (!entry || this.busy) return null;
    this.busy = true;
    try {
      const ok = await entry[how]();
      from.pop();
      if (ok) to.push(entry);
      return { entry, ok };
    } finally { this.busy = false; }
  }
}

// The properties a write changed: their names, and their values before and after. A name missing from a side was not there.
// The order of all properties on each side is kept too, so a property that comes back takes its old place.
export interface FieldChange { keys: string[]; before: Record<string, unknown>; after: Record<string, unknown>; order: { before: string[]; after: string[] } }

const same = (a: Record<string, unknown>, b: Record<string, unknown>, k: string) =>
  Object.hasOwn(a, k) === Object.hasOwn(b, k) && JSON.stringify(a[k]) === JSON.stringify(b[k]);

export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): FieldChange {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !same(before, after, k));
  const pick = (o: Record<string, unknown>) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, structuredClone(o[k])]));
  return { keys, before: pick(before), after: pick(after), order: { before: Object.keys(before), after: Object.keys(after) } };
}

// Whether a note still has these properties as they were on one side, so going to the other loses nothing written since.
export function matchesSide(fm: Record<string, unknown>, c: FieldChange, side: "before" | "after"): boolean {
  return c.keys.every((k) => same(fm, c[side], k));
}

export function applyFields(fm: Record<string, unknown>, c: FieldChange, side: "before" | "after") {
  for (const k of c.keys) {
    if (Object.hasOwn(c[side], k)) fm[k] = structuredClone(c[side][k]);
    else delete fm[k];
  }
  // Properties added by hand since keep their values and go last.
  const rest = Object.keys(fm).filter((k) => !c.order[side].includes(k));
  for (const k of [...c.order[side].filter((k) => Object.hasOwn(fm, k)), ...rest]) { const v = fm[k]; delete fm[k]; fm[k] = v; }
}
