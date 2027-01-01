// Pure link model: no Obsidian imports, so it can be tested with node --test.

export type EdgeSource = "frontmatter" | "body" | "class";

export interface Edge {
  from: string; // note that holds the link (the dependent / the child)
  to: string;
  type: string; // "parent", a frontmatter key, or "link" for body links
  source: EdgeSource;
  key?: string; // frontmatter key to edit, only for source "frontmatter"
}

export interface NoteInfo {
  path: string;
  tags: string[]; // lowercase, without '#'
  fmLinks: { key: string; target: string }[]; // key without list index, target resolved to a path
  bodyLinks: string[]; // resolved paths
  fileClass: string[]; // names from the note's fileClass property
  extendsClass?: string; // only for class notes
}

export interface ClassInfo {
  byTag: Map<string, string>; // tag -> class note path
  byName: Map<string, string>; // lowercase class name -> class note path
  byFolder: [string, string][]; // folder -> class note path
}

// "magic/fire" also counts as "magic", as it does in Obsidian's own tag search.
export function tagPrefixes(tag: string): string[] {
  const parts = tag.split("/");
  return parts.map((_, i) => parts.slice(0, parts.length - i).join("/"));
}

// The tags that bring notes into a class, as Metadata Menu and Fileclass read them: those it names, and with mapWithTag its own name.
export function classTags(fm: Record<string, unknown> | undefined, name: string): string[] {
  const named = [fm?.tagNames].flat().flatMap((t) => String(t ?? "").split(","));
  const tags = [...named, fm?.mapWithTag ? name : ""].map((t) => t.trim().replace(/^#/, "").toLowerCase());
  return [...new Set(tags)].filter((t) => t && !/\s/.test(t));
}

// The folders whose notes belong to a class; "/" stands for the notes outside any folder.
export function classFolders(fm: Record<string, unknown> | undefined): string[] {
  return [fm?.filesPaths].flat().flatMap((p) => String(p ?? "").split(",")).map((p) => p.trim()).filter(Boolean).map((p) => p.replace(/^\/+|\/+$/g, "") || "/");
}

// How notes get into a class, for the card of a class note that says nothing itself.
export function classWays(fm: Record<string, unknown> | undefined, name: string, alias: string): string {
  const tags = classTags(fm, name).map((t) => `#${t}`), folders = classFolders(fm).map((f) => (f === "/" ? "the top folder" : f));
  const ways = [tags.length && `tagged ${tags.join(", ")}`, folders.length && `in ${folders.join(", ")}`].filter(Boolean);
  return `Class for notes ${ways.join(" or ") || `with the property ${alias}: ${name}`}`;
}

// The class notes a note belongs to, by its tags first, then by its fileClass property and its folder.
export function classesOf(n: NoteInfo, classes: ClassInfo): string[] {
  const dir = n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : "/";
  const around = classes.byFolder.filter(([f]) => dir === f || dir.startsWith(`${f}/`))
    .sort((a, b) => (b[0] === "/" ? 0 : b[0].length) - (a[0] === "/" ? 0 : a[0].length)).map(([, cls]) => cls); // the deepest folder first
  const isClass = around.length > 0 && [...classes.byName.values()].includes(n.path); // a class kept in such a folder is not one of its notes
  const found = [...n.tags.flatMap(tagPrefixes).map((t) => classes.byTag.get(t)), ...n.fileClass.map((c) => classes.byName.get(c.toLowerCase())), ...(isClass ? [] : around)];
  return [...new Set(found.filter((p): p is string => !!p))];
}

// The one class shown on a card. A class that another of them extends says less, so it gives way.
export function mainClass(own: string[], extended: Map<string, string>): string | undefined {
  return own.find((c) => !own.some((o) => extended.get(o) === c)) ?? own[0];
}

export function buildEdges(notes: NoteInfo[], parentKey: string, classes: ClassInfo): Edge[] {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const add = (e: Edge) => {
    if (e.from === e.to) return;
    const id = `${e.from}\0${e.to}\0${e.type}`;
    if (seen.has(id)) return;
    seen.add(id);
    edges.push(e);
  };

  for (const n of notes) {
    const typed = new Set<string>();
    for (const l of n.fmLinks) {
      const type = l.key === parentKey ? "parent" : l.key;
      add({ from: n.path, to: l.target, type, source: "frontmatter", key: l.key });
      typed.add(l.target);
    }
    for (const cls of classesOf(n, classes)) add({ from: n.path, to: cls, type: "parent", source: "class" });
    if (n.extendsClass) {
      const cls = classes.byName.get(n.extendsClass.toLowerCase());
      if (cls) add({ from: n.path, to: cls, type: "parent", source: "class" });
    }
    // A body link to a note already linked by a property adds nothing but clutter.
    for (const b of n.bodyLinks) if (!typed.has(b)) add({ from: n.path, to: b, type: "link", source: "body" });
  }
  return edges;
}

export interface GraphIndex {
  out: Map<string, Edge[]>;
  in: Map<string, Edge[]>;
}

export function indexEdges(edges: Edge[]): GraphIndex {
  const out = new Map<string, Edge[]>();
  const inc = new Map<string, Edge[]>();
  for (const e of edges) {
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    (inc.get(e.to) ?? inc.set(e.to, []).get(e.to)!).push(e);
  }
  return { out, in: inc };
}

export interface NeighborGroup {
  id: string; // stable key, e.g. "out:prerequisite"
  type: string;
  dir: "out" | "in" | "both"; // "both": each note holds the link to the other
  role: "parent" | "child" | "other";
  items: { path: string; edge: Edge; back?: Edge }[];
}

// The notes that at least two of these are linked to, leaving out these themselves.
export function sharedNotes(g: GraphIndex, mains: string[], hidden: Set<string>): Set<string> {
  const seen = new Set<string>(), both = new Set<string>();
  for (const main of mains) {
    for (const path of new Set(neighbors(g, main, hidden).flatMap((x) => x.items.map((i) => i.path)))) {
      if (seen.has(path) && !mains.includes(path)) both.add(path);
      seen.add(path);
    }
  }
  return both;
}

// Groups the center's links: parents, children, then one group per (type, direction).
export function neighbors(g: GraphIndex, center: string, hidden: Set<string>): NeighborGroup[] {
  const groups = new Map<string, NeighborGroup>();
  const put = (dir: "out" | "in", e: Edge, path: string) => {
    if (hidden.has(e.type)) return;
    const role = e.type === "parent" ? (dir === "out" ? "parent" : "child") : "other";
    const id = `${dir}:${e.type}`;
    let grp = groups.get(id);
    if (!grp) groups.set(id, (grp = { id, type: e.type, dir, role, items: [] }));
    if (!grp.items.some((i) => i.path === path)) grp.items.push({ path, edge: e });
  };
  for (const e of g.out.get(center) ?? []) put("out", e, e.to);
  for (const e of g.in.get(center) ?? []) put("in", e, e.from);
  for (const out of [...groups.values()].filter((x) => x.dir === "out" && x.role === "other")) {
    const inc = groups.get(`in:${out.type}`);
    const items = out.items.flatMap((i) => { const back = inc?.items.find((b) => b.path === i.path)?.edge; return back ? [{ ...i, back }] : []; });
    if (!inc || !items.length) continue;
    const id = `both:${out.type}`;
    groups.set(id, { ...out, id, dir: "both", items });
    for (const one of [out, inc]) {
      one.items = one.items.filter((i) => !items.some((b) => b.path === i.path));
      if (!one.items.length) groups.delete(one.id);
    }
  }
  // A plain link says less than a typed one, whichever of the two notes holds it.
  const typed = new Set([...groups.values()].filter((x) => x.type !== "link").flatMap((x) => x.items.map((i) => i.path)));
  for (const x of [...groups.values()].filter((x) => x.type === "link")) {
    x.items = x.items.filter((i) => !typed.has(i.path));
    if (!x.items.length) groups.delete(x.id);
  }
  const order = (x: NeighborGroup) => (x.role === "parent" ? 0 : x.role === "child" ? 2 : 1);
  return [...groups.values()].sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id));
}

export interface Branch {
  root: string;
  children: Map<string, string[]>; // a tree: each node appears under one parent only
  count: number;
  truncated: boolean;
}

// Breadth-first walk down parent links. Cycles and second parents are skipped.
// "in" goes to the notes that name this one (children, or what builds on it), "out" to the notes it names (what it needs).
export function descendants(g: GraphIndex, root: string, limit: number, type = "parent", dir: "in" | "out" = "in"): Branch {
  const children = new Map<string, string[]>();
  const visited = new Set([root]);
  const queue = [root];
  let truncated = false;
  while (queue.length) {
    const node = queue.shift()!;
    const kids: string[] = [];
    for (const e of g[dir].get(node) ?? []) {
      const next = dir === "in" ? e.from : e.to;
      if (e.type !== type || visited.has(next)) continue;
      if (visited.size >= limit) { truncated = true; break; }
      visited.add(next);
      kids.push(next);
      queue.push(next);
    }
    kids.sort();
    children.set(node, kids);
  }
  return { root, children, count: visited.size, truncated };
}

export interface Forest {
  lone: string[]; // no parent and no children among the shown notes
  roots: string[]; // tops of the trees
  children: Map<string, string[]>;
  truncated: boolean;
}

// The given notes as trees. Parents from elsewhere are added, so a character still hangs under its class.
export function forest(g: GraphIndex, members: string[], limit: number): Forest {
  const shown = new Set(members.slice(0, limit));
  const parents = (n: string) => (g.out.get(n) ?? []).filter((e) => e.type === "parent").map((e) => e.to);
  for (const n of shown) for (const p of parents(n)) shown.add(p); // a Set loop also visits what it adds
  const children = new Map<string, string[]>();
  const visited = new Set<string>();
  const lone: string[] = [];
  const roots: string[] = [];
  const grow = (root: string) => {
    visited.add(root);
    const queue = [root];
    for (const node of queue) {
      const kids = (g.in.get(node) ?? []).filter((e) => e.type === "parent" && shown.has(e.from)).map((e) => e.from).filter((k) => !visited.has(k)).sort();
      for (const k of kids) visited.add(k);
      children.set(node, kids);
      queue.push(...kids);
    }
    (children.get(root)!.length ? roots : lone).push(root);
  };
  for (const n of shown) if (!parents(n).length) grow(n);
  for (const n of shown) if (!visited.has(n)) grow(n); // only parent cycles are left
  return { lone, roots, children, truncated: members.length > limit };
}

export interface TagFilter { include: string[]; exclude: string[] }

// "mage, #magic -draft": any of the plain tags, none of those with a minus.
export function parseTagFilter(raw: string): TagFilter {
  const filter: TagFilter = { include: [], exclude: [] };
  for (const word of raw.toLowerCase().split(/[\s,]+/)) {
    const tag = word.replace(/^-?#?/, "");
    if (tag) (word.startsWith("-") ? filter.exclude : filter.include).push(tag);
  }
  return filter;
}

export function tagMatches(noteTag: string, pattern: string): boolean {
  return noteTag === pattern || noteTag.startsWith(pattern + "/");
}

export function matchesTagFilter(noteTags: string[], filter: TagFilter): boolean {
  const any = (patterns: string[]) => patterns.some((p) => noteTags.some((t) => tagMatches(t, p)));
  return !any(filter.exclude) && (!filter.include.length || any(filter.include));
}

// The tags of some notes with how many have each, the most used first.
export function countTags(notes: string[][]): [string, number][] {
  const counts = new Map<string, number>();
  for (const t of notes.flatMap((tags) => [...new Set(tags)])) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// The next filter text for a click on a tag: only these notes, then all but these, then the tag is out of the filter.
export function cycleTag(raw: string, tag: string): string {
  const { include, exclude } = parseTagFilter(raw);
  const words = raw.split(/[\s,]+/).filter((w) => w && w.toLowerCase().replace(/^-?#?/, "") !== tag);
  if (!exclude.includes(tag)) words.push(include.includes(tag) ? `-${tag}` : tag);
  return words.join(", ");
}

// Keeps the notes that match, plus the parents that lead to them.
export function pruneBranch(branch: Branch, match: (path: string) => boolean): { branch: Branch; matched: Set<string> } {
  const matched = new Set<string>();
  const children = new Map<string, string[]>();
  const keep = (n: string): boolean => {
    const kids = (branch.children.get(n) ?? []).filter(keep);
    if (match(n)) matched.add(n);
    const kept = matched.has(n) || kids.length > 0 || n === branch.root;
    if (kept) children.set(n, kids);
    return kept;
  };
  keep(branch.root);
  return { branch: { ...branch, children, count: children.size }, matched };
}

// Links whose two ends are both main notes on the board.
export function boardCrossEdges(g: GraphIndex, board: string[], hidden: Set<string>): Edge[] {
  const on = new Set(board);
  return [...on].flatMap((n) => (g.out.get(n) ?? []).filter((e) => on.has(e.to) && !hidden.has(e.type)));
}

// Takes everything below the folded notes out of the trees. `below` lists what each of them hides.
export function collapseTree(children: Map<string, string[]>, isFolded: (path: string) => boolean): { children: Map<string, string[]>; below: Map<string, string[]> } {
  const out = new Map(children);
  const below = new Map<string, string[]>();
  for (const n of children.keys()) {
    if (!out.has(n) || !children.get(n)!.length || !isFolded(n)) continue;
    const hidden = [...children.get(n)!];
    for (const h of hidden) hidden.push(...(children.get(h) ?? [])); // the loop also visits what it adds
    for (const h of hidden) { out.delete(h); below.delete(h); }
    out.set(n, []);
    below.set(n, hidden);
  }
  return { children: out, below };
}

// The fewest links between two notes, followed in either direction. Null when nothing connects them.
export function shortestPath(g: GraphIndex, start: string, goal: string, avoid: Set<string>): Edge[] | null {
  const rank = { frontmatter: 0, class: 1, body: 2 }; // among equally short paths, a named link says more
  const came = new Map<string, Edge | null>([[start, null]]);
  const queue = [start];
  for (const node of queue) {
    if (node === goal) break;
    const edges = [...(g.out.get(node) ?? []), ...(g.in.get(node) ?? [])].filter((e) => !avoid.has(e.type)).sort((a, b) => rank[a.source] - rank[b.source]);
    for (const e of edges) {
      const next = e.from === node ? e.to : e.from;
      if (!came.has(next)) { came.set(next, e); queue.push(next); }
    }
  }
  if (!came.has(goal)) return null;
  const path: Edge[] = [];
  for (let n = goal; n !== start;) {
    const e = came.get(n)!;
    path.unshift(e);
    n = e.from === n ? e.to : e.from;
  }
  return path;
}

// Keys that were added, removed or got another value.
export function changedKeys(before: Map<string, string>, after: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of after) if (before.get(k) !== v) out.add(k);
  for (const k of before.keys()) if (!after.has(k)) out.add(k);
  return out;
}

// Whether a changed note is on screen, or is or was linked to a note that is.
export function touches(changed: Iterable<string>, shown: Set<string>, graphs: GraphIndex[]): boolean {
  for (const p of changed) {
    if (shown.has(p)) return true;
    for (const g of graphs) for (const e of [...(g.out.get(p) ?? []), ...(g.in.get(p) ?? [])]) if (shown.has(e.from) || shown.has(e.to)) return true;
  }
  return false;
}
