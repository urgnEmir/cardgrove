// One data.json on several computers. A sync puts the whole file of one in place of another's, so every save notes what it
// changed and what it knows, and both sides are brought together here. No Obsidian imports, so it can be tested with node --test.
import { boardChanges, freeName, mergeBoard, nameProblem, type SavedBoard } from "./boards.ts";
import { newId } from "./sticky.ts";

// A save: in which run of Obsidian, from one start to the next, and when by the clock of that computer.
export type At = [run: string, time: number];
// The last save of each run that a file knows. "" stands for all runs no longer listed, up to that time.
export type Seen = Record<string, number>;
export interface Known { boards: SavedBoard[]; seen: Seen }

const RUNS = 100, KEPT = 500; // runs listed in a file, versions held in memory
const sees = (seen: Seen, [run, time]: At) => (seen[run] ?? seen[""] ?? -1) >= time;
const knows = ({ seen }: { seen: Seen }, { at }: SavedBoard) => !!at && sees(seen, at);
const differ = (a: SavedBoard, b: SavedBoard) => a !== b && (a.name !== b.name || boardChanges(a, b).some((k) => k !== "expanded")); // opening a group is only looking

// The boards in a file, and what it knows. When no board says which save it is from, the file is from before that was noted, and knows what every computer had then.
// It can have a `seen` all the same: where two files differ, Obsidian's sync puts the boards of one beside what only the other had.
// A version of Cardgrove that does not note saves drops id and note from a board it changes. Without them nobody can claim to know that board.
export function readBoards({ boards = [], seen = {} }: Partial<Known>): Known {
  const old = boards.length > 0 && !("" in seen) && !boards.some((b) => b.at);
  return { boards: boards.map((b) => ({ id: b.name, ...((old || b.id) && { at: ["", 0] as At }), ...b })), seen: old ? { "": 0 } : seen };
}

// Whether `a` knows a save that `b` does not.
const beyond = (a: Seen, b: Seen) => Object.entries(a).some((at) => !sees(b, at));
// Whether a file is nothing but an earlier version of what is here.
export const isOlder = (theirs: Known, mine: Known) => beyond(mine.seen, theirs.seen) && !beyond(theirs.seen, mine.seen) && theirs.boards.every((b) => b.at);

export class Versions {
  readonly run = newId();
  private last: SavedBoard[];
  private before: { b: SavedBoard; seen: Seen }[] = []; // versions this run has met, with what was known then, to find the last one that both sides have seen
  constructor(boards: SavedBoard[]) { this.last = boards; }

  private now({ seen }: Known): At { return [this.run, Math.max(Date.now(), (seen[this.run] ?? 0) + 1)]; }

  // Before each save: a board that was changed notes that it was this one.
  mark(mine: Known) {
    const at = this.now(mine), seen = { ...mine.seen, [this.run]: at[1] };
    for (const run of Object.keys(seen).filter(Boolean).sort((a, b) => seen[b] - seen[a]).slice(RUNS)) { seen[""] = Math.max(seen[run], seen[""] ?? 0); delete seen[run]; }
    mine.seen = seen;
    mine.boards = this.last = mine.boards.map((b) => {
      const was = this.last.find((x) => x.id === b.id);
      if (was && b.at && !differ(was, b)) return b;
      if (was) this.keep([was], seen);
      return { ...b, at };
    });
  }

  private keep(boards: SavedBoard[], seen: Seen) { this.before = [...this.before, ...boards.map((b) => ({ b, seen }))].slice(-KEPT); }

  // Their boards and mine together. When they have seen all I saved, theirs are simply the newer ones.
  // If not, what a side has seen, and has in another way or not at all, was changed or deleted there, and what it has not seen stays.
  // A board changed on both is merged card by card while this run has a version that both have seen. Otherwise both stay, under two names.
  // shortcut: between three computers the last version that two of them share may never have been here, and an older value can win; note a save for every card when that happens to someone.
  meet(mine: Known, theirs: Known): Known {
    const at = this.now(mine), newer = !beyond(mine.seen, theirs.seen);
    const boards = theirs.boards.flatMap((b): SavedBoard[] => {
      if (newer) return [b.at ? b : { ...b, at }];
      const a = mine.boards.find((x) => x.id === b.id);
      if (!a) return knows(mine, b) ? [] : [b];
      if (knows(theirs, a) || !differ(a, b)) return [b];
      if (knows(mine, b)) return [a];
      const [first, ...more] = this.before.filter((v) => v.b.id === b.id && knows(theirs, v.b)), base = first && more.reduce((x, v) => (knows(v, x.b) ? v : x), first);
      return base ? [{ ...mergeBoard(base.b, a, b), at }] : [b, { ...a, id: newId(), at }];
    });
    if (!newer) boards.push(...mine.boards.filter((a) => !knows(theirs, a) && !theirs.boards.some((b) => b.id === a.id)));
    // Two computers can give one name to two boards.
    boards.forEach((b, i) => { if (nameProblem(boards.slice(0, i), b.name)) boards[i] = { ...b, name: freeName(boards, b.name.replace(/ \d+$/, "")), at }; });
    for (const side of [mine, theirs]) this.keep(side.boards.filter((b) => !boards.includes(b)), side.seen);
    this.last = boards;
    const seen = { ...mine.seen, ...(boards.some((b) => b.at === at) && { [this.run]: at[1] }) };
    for (const [run, time] of Object.entries(theirs.seen)) seen[run] = Math.max(time, seen[run] ?? 0);
    return { boards, seen };
  }
}
