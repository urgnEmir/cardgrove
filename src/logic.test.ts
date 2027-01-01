import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEdges, indexEdges, neighbors, descendants, type NoteInfo, type ClassInfo } from "./graph.ts";
import { focusLayout, branchLayout, overlaps, slots, METRICS } from "./layout.ts";
import { addLinkTo, removeLinkFrom, linkpathOf } from "./write.ts";
import { typeColor } from "./colors.ts";

const note = (path: string, o: Partial<NoteInfo> = {}): NoteInfo => ({ path, tags: [], fmLinks: [], bodyLinks: [], fileClass: [], ...o });
const classes: ClassInfo = {
  byTag: new Map([["mage", "_classes/Mage.md"]]),
  byName: new Map([["mage", "_classes/Mage.md"], ["caster", "_classes/Caster.md"]]),
  byFolder: [],
};

test("edges: property keys become types, parent key becomes parent, class tag and extends become parent", () => {
  const edges = buildEdges([
    note("Aren.md", { tags: ["mage"], fmLinks: [{ key: "Tools", target: "Lantern.md" }, { key: "Tools", target: "Compass.md" }], bodyLinks: ["Lantern.md", "Tower.md"] }),
    note("FF.md", { fmLinks: [{ key: "parent", target: "Seq.md" }, { key: "prerequisite", target: "Latch.md" }] }),
    note("_classes/Mage.md", { extendsClass: "Caster" }),
    note("Self.md", { fmLinks: [{ key: "related", target: "Self.md" }] }),
  ], "parent", classes);
  const has = (from: string, to: string, type: string, source: string) =>
    edges.some((e) => e.from === from && e.to === to && e.type === type && e.source === source);
  assert.ok(has("Aren.md", "Lantern.md", "Tools", "frontmatter"));
  assert.ok(has("Aren.md", "_classes/Mage.md", "parent", "class"));
  assert.ok(has("Aren.md", "Tower.md", "link", "body"));
  assert.ok(!has("Aren.md", "Lantern.md", "link", "body"), "body link duplicating a property link is dropped");
  assert.ok(has("FF.md", "Seq.md", "parent", "frontmatter"));
  assert.ok(has("_classes/Mage.md", "_classes/Caster.md", "parent", "class"));
  assert.ok(!edges.some((e) => e.from === "Self.md"), "self links are dropped");
});

test("neighbors: parents, children, and outgoing/incoming groups; hidden types are skipped", () => {
  const g = indexEdges(buildEdges([
    note("FF.md", { fmLinks: [{ key: "parent", target: "Seq.md" }, { key: "prerequisite", target: "Latch.md" }] }),
    note("DFF.md", { fmLinks: [{ key: "parent", target: "FF.md" }] }),
    note("Reg.md", { fmLinks: [{ key: "prerequisite", target: "FF.md" }], bodyLinks: ["FF.md"] }),
  ], "parent", classes));
  const groups = neighbors(g, "FF.md", new Set());
  const byId = Object.fromEntries(groups.map((x) => [x.id, x.items.map((i) => i.path)]));
  assert.deepEqual(byId["out:parent"], ["Seq.md"]);
  assert.deepEqual(byId["in:parent"], ["DFF.md"]);
  assert.deepEqual(byId["out:prerequisite"], ["Latch.md"]);
  assert.deepEqual(byId["in:prerequisite"], ["Reg.md"]);
  assert.equal(groups[0].role, "parent");
  assert.equal(groups.at(-1)!.role, "child");
  assert.ok(!neighbors(g, "FF.md", new Set(["prerequisite"])).some((x) => x.type === "prerequisite"));
});

test("descendants: walks children, survives cycles, respects the limit", () => {
  const g = indexEdges(buildEdges([
    note("B.md", { fmLinks: [{ key: "parent", target: "A.md" }] }),
    note("C.md", { fmLinks: [{ key: "parent", target: "A.md" }] }),
    note("D.md", { fmLinks: [{ key: "parent", target: "B.md" }] }),
    note("A.md", { fmLinks: [{ key: "parent", target: "D.md" }] }), // cycle
  ], "parent", classes));
  const br = descendants(g, "A.md", 100);
  assert.deepEqual(br.children.get("A.md"), ["B.md", "C.md"]);
  assert.deepEqual(br.children.get("B.md"), ["D.md"]);
  assert.equal(br.count, 4);
  const small = descendants(g, "A.md", 2);
  assert.equal(small.count, 2);
  assert.ok(small.truncated);
});

test("slots: groups past foldAt show foldAt-1 cards plus a deck", () => {
  assert.deepEqual(slots(3, false, 4), { cards: 3, hidden: 0 });
  assert.deepEqual(slots(12, false, 4), { cards: 3, hidden: 9 });
  assert.deepEqual(slots(12, true, 4), { cards: 12, hidden: 0 });
});

test("focus layout: nothing overlaps, parents above, children below", () => {
  const groups = [
    { id: "out:parent", count: 2, expanded: false, role: "parent" as const },
    { id: "out:Tools", count: 12, expanded: true, role: "other" as const },
    { id: "out:Skills", count: 4, expanded: false, role: "other" as const },
    { id: "out:related", count: 1, expanded: false, role: "other" as const },
    { id: "in:parent", count: 9, expanded: true, role: "child" as const },
  ];
  const l = focusLayout(460, 400, groups, 4);
  const boxes = [l.center, ...l.groups.map((g) => g.rect)];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlaps(boxes[i], boxes[j]), `boxes ${i} and ${j} overlap`);
  const parent = l.groups.find((g) => g.id === "out:parent")!;
  const child = l.groups.find((g) => g.id === "in:parent")!;
  assert.ok(parent.rect.y + parent.rect.h <= l.center.y);
  assert.ok(child.rect.y >= l.center.y + l.center.h);
  for (const g of l.groups) for (const c of g.cards) {
    assert.ok(c.x >= g.rect.x && c.x + c.w <= g.rect.x + g.rect.w + 0.001, "card inside its group");
  }
  const sides = l.groups.filter((g) => g.id.includes("Tools") || g.id.includes("Skills"));
  assert.notEqual(Math.sign(sides[0].rect.x), Math.sign(sides[1].rect.x), "big side groups go to opposite sides");
});

test("branch layout: siblings never overlap and children sit below parents", () => {
  const children = new Map([["A", ["B", "C", "D"]], ["B", ["E", "F"]], ["C", []], ["D", ["G"]], ["E", []], ["F", []], ["G", []]]);
  const { nodes, links } = branchLayout("A", children, METRICS.cardW, 70);
  const rects = [...nodes.values()];
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) assert.ok(!overlaps(rects[i], rects[j]));
  for (const [p, c] of links) assert.ok(nodes.get(c)!.y > nodes.get(p)!.y);
  assert.equal(links.length, 6);
});

test("write: adds to missing, string and list values without duplicates; keeps other keys", () => {
  const same = (t: string) => (p: string) => p.toLowerCase() === t.toLowerCase();
  const fm: Record<string, unknown> = { Tools: ["[[Lantern]]", "[[Compass]]"], level: 7, related: "[[Tower]]" };
  assert.ok(addLinkTo(fm, "prerequisite", "[[Latch]]", same("Latch")));
  assert.deepEqual(fm.prerequisite, ["[[Latch]]"]);
  assert.ok(!addLinkTo(fm, "prerequisite", "[[Latch]]", same("latch")), "no duplicate");
  assert.ok(addLinkTo(fm, "related", "[[Lab]]", same("Lab")));
  assert.deepEqual(fm.related, ["[[Tower]]", "[[Lab]]"]);
  assert.deepEqual(fm.Tools, ["[[Lantern]]", "[[Compass]]"]);
  assert.equal(fm.level, 7);
});

test("write: removes from lists (list stays) and strings (key goes); alias links match", () => {
  const same = (t: string) => (p: string) => p === t;
  const fm: Record<string, unknown> = { Tools: ["[[Shore/Lantern|Light]]", "[[Compass]]"], parent: "[[Seq]]" };
  assert.ok(removeLinkFrom(fm, "Tools", same("Shore/Lantern")));
  assert.deepEqual(fm.Tools, ["[[Compass]]"]);
  assert.ok(removeLinkFrom(fm, "Tools", same("Compass"), true));
  assert.deepEqual(fm.Tools, [], "a managed field stays as an empty list");
  fm.prerequisite = ["[[Latch]]"];
  assert.ok(removeLinkFrom(fm, "prerequisite", same("Latch")));
  assert.ok(!("prerequisite" in fm), "our own emptied key goes away");
  assert.ok(removeLinkFrom(fm, "parent", same("Seq")));
  assert.ok(!("parent" in fm));
  assert.ok(!removeLinkFrom(fm, "nope", same("x")));
  assert.equal(linkpathOf("[[A#Heading|x]]"), "A");
});

test("colors: overrides win, builtins next, others are stable hashes", () => {
  assert.equal(typeColor("prerequisite", { prerequisite: "#ff0000" }), "#ff0000");
  assert.equal(typeColor("prerequisite", {}), "oklch(0.68 0.17 25)");
  assert.equal(typeColor("Tools", {}), typeColor("Tools", {}));
  assert.notEqual(typeColor("Tools", {}), typeColor("Skills", {}));
});

import { excerpt } from "./text.ts";
test("excerpt: short notes whole, long ones cut at a line end", () => {
  assert.equal(excerpt("short", 100), "short");
  assert.equal(excerpt("- a\n- b\n- c\n- d", 9), "- a\n- b");
  assert.equal(excerpt("x".repeat(500), 100), "x".repeat(100) + "…");
});

import { stripTitle, propertiesMarkdown } from "./text.ts";
test("stripTitle: only a heading that repeats the title goes", () => {
  assert.equal(stripTitle("# Quiet Harbor\n## Description", "Quiet Harbor"), "## Description");
  assert.equal(stripTitle("# Other\ntext", "Quiet Harbor"), "# Other\ntext");
});
test("propertiesMarkdown: image first, scalars listed, links and objects skipped", () => {
  const md = propertiesMarkdown({ image: "a/moss.webp", level: 4, species: "Human", Tools: ["[[X]]"], tags: ["mage"], fields: [{ a: 1 }], summary: "s" }, ["summary"]);
  assert.equal(md, "![[a/moss.webp|160]]\n\n- **level**: 4\n- **species**: Human");
  assert.equal(propertiesMarkdown(undefined, []), "");
});

import { hasAtlasStatblock } from "./text.ts";
test("hasAtlasStatblock: needs both statblock: true and a template", () => {
  assert.ok(hasAtlasStatblock({ statblock: true, "atlas-template": "storm-mage-a1b2c3" }));
  assert.ok(hasAtlasStatblock({ statblock: "true", "atlas-template": "x" }));
  assert.ok(!hasAtlasStatblock({ statblock: true }));
  assert.ok(!hasAtlasStatblock({ statblock: true, "atlas-template": " " }));
  assert.ok(!hasAtlasStatblock({ statblock: false, "atlas-template": "x" }));
  assert.ok(!hasAtlasStatblock(undefined));
});

import { forest } from "./graph.ts";
import { forestLayout } from "./layout.ts";
test("forest: folder notes hang under their parents, outside parents are pulled in, cycles survive", () => {
  const g = indexEdges(buildEdges([
    note("Z/moss.md", { tags: ["mage"] }),
    note("Z/pet.md", { fmLinks: [{ key: "parent", target: "Z/moss.md" }] }),
    note("Z/alone.md", { fmLinks: [{ key: "related", target: "Z/moss.md" }] }),
    note("Z/x.md", { fmLinks: [{ key: "parent", target: "Z/y.md" }] }),
    note("Z/y.md", { fmLinks: [{ key: "parent", target: "Z/x.md" }] }),
    note("_classes/Mage.md", { extendsClass: "Caster" }),
    note("Other/elf.md", { tags: ["mage"] }),
  ], "parent", classes));
  const f = forest(g, ["Z/alone.md", "Z/moss.md", "Z/pet.md", "Z/x.md", "Z/y.md"], 100);
  assert.deepEqual(f.lone, ["Z/alone.md"]);
  assert.deepEqual(f.roots, ["_classes/Caster.md", "Z/x.md"]);
  assert.deepEqual(f.children.get("_classes/Caster.md"), ["_classes/Mage.md"]);
  assert.deepEqual(f.children.get("_classes/Mage.md"), ["Z/moss.md"], "other folders' notes stay out");
  assert.deepEqual(f.children.get("Z/moss.md"), ["Z/pet.md"]);
  assert.deepEqual(f.children.get("Z/x.md"), ["Z/y.md"]);
  assert.ok(!f.truncated);
  assert.ok(forest(g, ["Z/alone.md", "Z/moss.md"], 1).truncated);
});

test("forest layout: nothing overlaps, lone notes on top, many leaves are packed in a frame", () => {
  const leaves = Array.from({ length: 52 }, (_, i) => `leaf${i}`);
  const children = new Map([["R", ["S", ...leaves]], ["S", ["T"]], ["Q", ["U"]]]);
  const lone = Array.from({ length: 30 }, (_, i) => `lone${i}`);
  const { nodes, frames, links } = forestLayout(lone, ["R", "Q"], children, 220, 84);
  assert.equal(nodes.size, 30 + 52 + 5);
  const rects = [...nodes.values()];
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) assert.ok(!overlaps(rects[i], rects[j]));
  const loneBottom = Math.max(...lone.map((n) => nodes.get(n)!.y + 84));
  assert.ok(nodes.get("R")!.y > loneBottom && nodes.get("Q")!.y > loneBottom);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].parent, "R");
  for (const n of ["R", "Q", "S", "T", "U"]) assert.ok(!overlaps(frames[0].rect, nodes.get(n)!), n);
  for (const n of leaves) assert.ok(overlaps(frames[0].rect, nodes.get(n)!));
  assert.deepEqual(links, [["R", "S"], ["S", "T"], ["Q", "U"]]);
  assert.equal(forestLayout(["a"], [], new Map(), 220, 84).nodes.size, 1);
});

import { colorToHex, oklchToHex } from "./colors.ts";
test("colors to hex: known oklch values, hex kept, unresolvable falls back", () => {
  assert.equal(oklchToHex(1, 0, 0), "#ffffff");
  assert.equal(oklchToHex(0, 0, 0), "#000000");
  assert.equal(oklchToHex(0.62796, 0.25768, 29.234), "#ff0000");
  assert.equal(colorToHex("oklch(0.62796 0.25768 29.234)"), "#ff0000");
  for (const t of ["prerequisite", "related", "Tools"]) assert.match(colorToHex(typeColor(t, {}), "none"), /^#[0-9a-f]{6}$/);
  assert.equal(colorToHex("#DE0202"), "#de0202");
  assert.equal(colorToHex("#abc"), "#aabbcc");
  assert.equal(colorToHex("color-mix(in srgb, red, blue)"), "#888888");
  assert.equal(colorToHex("var(--text-muted)", "#111111"), "#111111");
});

import { stripLeadHeading } from "./text.ts";
test("stripLeadHeading: generic headings go, meaningful ones and lone ones stay", () => {
  assert.equal(stripLeadHeading("## Description\n\nBurns."), "Burns.");
  assert.equal(stripLeadHeading("## Özet:\nKısa"), "Kısa");
  assert.equal(stripLeadHeading("## AÇIKLAMA\nKısa"), "Kısa");
  const lesson = "## Computer Science Department\ntext";
  assert.equal(stripLeadHeading(lesson), lesson);
  assert.equal(stripLeadHeading("## Description\n\n"), "## Description\n\n");
  assert.equal(stripLeadHeading("## Description"), "## Description");
  assert.equal(stripLeadHeading("text\n## Description\nmore"), "text\n## Description\nmore");
});

import { boardCrossEdges, countTags, cycleTag, matchesTagFilter, parseTagFilter, pruneBranch } from "./graph.ts";
test("nested tags: #mage/fire brings a note under the mage class once", () => {
  const edges = buildEdges([note("A.md", { tags: ["mage/fire/bolt", "mage"] })], "parent", classes);
  assert.deepEqual(edges.map((e) => [e.to, e.type]), [["_classes/Mage.md", "parent"]]);
});
test("tag filter: OR, nested tags, exclusions, exclusion alone", () => {
  const f = parseTagFilter("#Mage, magic  -#draft,");
  assert.deepEqual(f, { include: ["mage", "magic"], exclude: ["draft"] });
  assert.ok(matchesTagFilter(["magic/fire"], f));
  assert.ok(!matchesTagFilter(["magical"], f));
  assert.ok(!matchesTagFilter(["mage", "draft/old"], f));
  assert.ok(matchesTagFilter([], parseTagFilter("-draft")));
  assert.ok(!matchesTagFilter(["draft"], parseTagFilter("-draft")));
  assert.deepEqual(parseTagFilter(" - # , "), { include: [], exclude: [] });
});
test("countTags: most used first, then by name, each note once", () => {
  assert.deepEqual(countTags([["b", "a"], ["c", "c"], ["b"], []]), [["b", 2], ["a", 1], ["c", 1]]);
});
test("cycleTag: only, hidden, off, and the other words stay", () => {
  const only = cycleTag("mage -draft", "sea-attack");
  assert.equal(only, "mage, -draft, sea-attack");
  const without = cycleTag(only, "sea-attack");
  assert.equal(without, "mage, -draft, -sea-attack");
  assert.equal(cycleTag(without, "sea-attack"), "mage, -draft");
  assert.equal(cycleTag("#Mage", "mage"), "-mage");
  assert.equal(cycleTag("", "mage"), "mage");
});
test("pruneBranch: matches and the parents above them stay", () => {
  const children = new Map([["R", ["A", "B"]], ["A", ["A1", "A2"]], ["B", ["B1"]], ["A1", []], ["A2", []], ["B1", []]]);
  const p = pruneBranch({ root: "R", children, count: 6, truncated: false }, (n) => n === "A2");
  assert.deepEqual([...p.branch.children], [["A2", []], ["A", ["A2"]], ["R", ["A"]]]);
  assert.equal(p.branch.count, 3);
  assert.deepEqual([...p.matched], ["A2"]);
  const none = pruneBranch({ root: "R", children, count: 6, truncated: true }, () => false);
  assert.deepEqual([...none.branch.children], [["R", []]]);
  assert.ok(none.branch.truncated && !none.matched.size);
});
test("boardCrossEdges: only links inside the board, hidden types left out", () => {
  const g = indexEdges(buildEdges([
    note("A.md", { fmLinks: [{ key: "related", target: "B.md" }, { key: "enemy", target: "B.md" }, { key: "related", target: "C.md" }] }),
    note("B.md", { fmLinks: [{ key: "parent", target: "A.md" }] }),
  ], "parent", classes));
  const got = (hidden: string[]) => boardCrossEdges(g, ["A.md", "B.md"], new Set(hidden)).map((e) => `${e.from}>${e.to}:${e.type}`);
  assert.deepEqual(got([]), ["A.md>B.md:related", "A.md>B.md:enemy", "B.md>A.md:parent"]);
  assert.deepEqual(got(["enemy"]), ["A.md>B.md:related", "B.md>A.md:parent"]);
});

import { boardConnector } from "./layout.ts";
test("focus layout: open side groups wrap into 2 or 3 columns without overlaps", () => {
  const groups = [
    { id: "p", count: 5, expanded: true, role: "parent" as const },
    { id: "a", count: 13, expanded: true, role: "other" as const },
    { id: "b", count: 7, expanded: true, role: "other" as const },
    { id: "c", count: 13, expanded: false, role: "other" as const },
    { id: "k", count: 9, expanded: true, role: "child" as const },
  ];
  const l = focusLayout(440, 400, groups, 4);
  const columns = (id: string) => new Set(l.groups.find((g) => g.id === id)!.cards.map((c) => c.x)).size;
  assert.deepEqual(["a", "b", "c"].map(columns), [3, 2, 1]);
  const boxes = [l.center, ...l.groups.map((g) => g.rect)];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlaps(boxes[i], boxes[j]), `boxes ${i} and ${j} overlap`);
});
test("boardConnector: the arc's top clears the board and lanes stay apart", () => {
  const a = { x: 0, y: -200, w: 440, h: 400 }, b = { x: 1200, y: -100, w: 440, h: 400 };
  const arcs = [0, 1, 2].map((lane) => boardConnector(a, b, -500, lane));
  for (const c of arcs) {
    const mid = 0.125 * c.start[1] + 0.375 * c.c1[1] + 0.375 * c.c2[1] + 0.125 * c.end[1];
    assert.ok(Math.abs(mid - c.label[1]) < 1e-6, "label sits on the curve");
    assert.ok(mid < -500);
  }
  assert.ok(arcs[0].label[1] - arcs[1].label[1] >= 24 && arcs[1].label[1] - arcs[2].label[1] >= 24);
});

import { changeLinkKey } from "./write.ts";
test("changeLinkKey: moves one link, keeps managed lists and other fields", () => {
  const same = (t: string) => (p: string) => p === t;
  const fm: Record<string, unknown> = { Tools: ["[[Compass]]"], related: ["[[Latch]]", "[[Reg]]"], Habits: ["[[X]]"], level: 4 };
  assert.ok(changeLinkKey(fm, "Tools", "related", "[[Compass]]", same("Compass"), true));
  assert.deepEqual(fm as unknown, { Tools: [], related: ["[[Latch]]", "[[Reg]]", "[[Compass]]"], Habits: ["[[X]]"], level: 4 });
  const before = structuredClone(fm);
  assert.ok(!changeLinkKey(fm, "related", "related", "[[Reg]]", same("Reg")));
  assert.ok(!changeLinkKey(fm, "Habits", "related", "[[Nope]]", same("Nope")));
  assert.deepEqual(fm as unknown, before);
  fm.prerequisite = ["[[Reg]]"];
  assert.ok(changeLinkKey(fm, "prerequisite", "related", "[[Reg]]", same("Reg")));
  assert.deepEqual(fm.related, ["[[Latch]]", "[[Reg]]", "[[Compass]]"], "already there: only removed from the old one");
  assert.ok(!("prerequisite" in fm));
});

import { connector, skipsCards, treeCrossConnector } from "./layout.ts";
test("connector: a forced axis keeps its sides however far up or down the box is", () => {
  const mid = { x: -220, y: -200, w: 440, h: 400 };
  for (const y of [-900, -100, 700]) {
    const left = connector(mid, { x: -600, y, w: 240, h: 150 }, "horizontal");
    assert.deepEqual([left.start, left.end], [[-220, 0], [-360, y + 75]]);
    const right = connector(mid, { x: 300, y, w: 240, h: 150 }, "horizontal");
    assert.deepEqual([right.start, right.end], [[220, 0], [300, y + 75]]);
    assert.equal(right.c1[1], 0, "leaves the card sideways");
  }
  assert.deepEqual(connector(mid, { x: -600, y: -900, w: 240, h: 150 }).start, [0, -200], "auto still uses the top");
  const up = connector(mid, { x: -120, y: -500, w: 240, h: 150 }, "vertical");
  assert.deepEqual([up.start, up.end], [[0, -200], [0, -350]]);
  assert.deepEqual(connector(mid, { x: -120, y: 300, w: 240, h: 150 }, "vertical").start, [0, 200]);
});
test("treeCrossConnector: cards of one row with others between are joined below the row", () => {
  const card = (col: number, row = 0) => ({ x: col * 232, y: row * 96, w: 220, h: 84 });
  for (const [a, b] of [[card(0), card(3)], [card(3), card(0)]]) {
    const c = [0, 1].map((lane) => treeCrossConnector(a, b, lane));
    assert.deepEqual([c[0].start, c[0].end], [[a.x + 110, 84], [b.x + 110, 84]]);
    assert.equal(c[0].c1[1], 84 + 26);
    assert.equal(c[1].c1[1] - c[0].c1[1], 14);
    assert.ok(c[0].c1[1] > 84 && c[0].c2[1] > 84, "the curve never rises into the row");
  }
  assert.ok(!skipsCards(card(0), card(1)) && !skipsCards(card(0), card(3, 1)));
  assert.deepEqual(treeCrossConnector(card(0), card(1), 2), connector(card(0), card(1)));
  assert.deepEqual(treeCrossConnector(card(0), card(3, 1), 0), connector(card(0), card(3, 1)));
});

import { arrowBase, bezierPoint, trimmedPath } from "./layout.ts";
test("arrowBase: sits on the curve, 10 px from the tip, also on wide shallow arcs", () => {
  const dist = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const a = { x: 0, y: 0, w: 220, h: 84 }, far = { x: 980, y: 0, w: 220, h: 84 };
  const curves = [treeCrossConnector(a, far, 0), treeCrossConnector(far, a, 2), connector(a, { ...far, y: 300 }), boardConnector(a, far, -200, 1)];
  for (const c of curves) for (const at of ["start", "end"] as const) {
    const tip = at === "start" ? c.start : c.end;
    const base = arrowBase(c, at);
    assert.ok(Math.abs(dist(base, tip) - 10) < 0.5, `${at}: ${dist(base, tip)}`);
    const onCurve = Math.min(...Array.from({ length: 4001 }, (_, i) => dist(base, bezierPoint(c.start, c.c1, c.c2, c.end, i / 4000))));
    assert.ok(onCurve < 0.5);
  }
  const arc = curves[0];
  assert.ok(arrowBase(arc, "start")[0] - arc.start[0] > 3, "leans along the arc although its control point is straight below");
  assert.ok(arc.end[0] - arrowBase(arc, "end")[0] > 3);
  const short = connector({ x: 0, y: 0, w: 10, h: 10 }, { x: 14, y: 0, w: 10, h: 10 });
  assert.deepEqual([arrowBase(short, "start"), arrowBase(short, "end")], [short.c1, short.c2], "too short: control points");
});
test("trimmedPath: ends at the arrowheads and keeps the other end", () => {
  const c = treeCrossConnector({ x: 0, y: 0, w: 220, h: 84 }, { x: 980, y: 0, w: 220, h: 84 }, 0);
  const ends = (d: string) => { const n = d.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number); return [n.slice(0, 2), n.slice(-2)]; };
  assert.deepEqual(ends(trimmedPath(c, false, false)), [c.start, c.end]);
  const [s, e] = ends(trimmedPath(c, true, false));
  assert.deepEqual(e, c.end);
  assert.ok(Math.hypot(s[0] - arrowBase(c, "start")[0], s[1] - arrowBase(c, "start")[1]) < 1e-6);
});

import { classColor, isArrowed, isDashed } from "./colors.ts";
test("link lines: defaults hold until a type is styled", () => {
  assert.deepEqual([isDashed("related", {}), isDashed("rivals", {}), isArrowed("prerequisite", {}), isArrowed("parent", {})], [true, false, true, false]);
  const styles = { related: { dashed: false }, rivals: { dashed: true, arrow: true } };
  assert.deepEqual([isDashed("related", styles), isDashed("rivals", styles), isArrowed("rivals", styles), isArrowed("related", styles)], [false, true, true, false]);
});
test("classColor: 18 classes all differ", () => {
  const hues = Array.from({ length: 18 }, (_, i) => Number(classColor(i).match(/(\d+)\)$/)![1])).sort((a, b) => a - b);
  hues.forEach((h, i) => assert.ok((i ? h - hues[i - 1] : h + 360 - hues.at(-1)!) >= 7, hues.join()));
});

import { metricsFor } from "./layout.ts";
test("metricsFor: no group overlaps in any card size", () => {
  const groups = [
    { id: "p", count: 5, expanded: true, role: "parent" as const },
    { id: "a", count: 13, expanded: true, role: "other" as const },
    { id: "b", count: 7, expanded: false, role: "other" as const },
    { id: "c", count: 2, expanded: false, role: "other" as const },
    { id: "k", count: 9, expanded: true, role: "child" as const },
  ];
  for (const d of ["compact", "normal", "rich"] as const) {
    const m = metricsFor(d).metrics;
    const l = focusLayout(440, 400, groups, 4, m);
    const boxes = [l.center, ...l.groups.map((g) => g.rect)];
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!overlaps(a, b), d)));
    assert.equal(l.groups[0].cards[0].h, m.cardH);
  }
  assert.equal(metricsFor("normal").metrics, METRICS);
});

import { imageOf } from "./text.ts";
test("imageOf: the first picture property, without its link marks", () => {
  assert.equal(imageOf({ image: "a/moss.webp" }), "a/moss.webp");
  assert.equal(imageOf({ image: "[[folder/a.png]]" }), "folder/a.png");
  assert.equal(imageOf({ cover: "![[a.webp|160]]" }), "a.webp");
  assert.equal(imageOf({ image: [["a.png"]] }), "a.png"); // [[a.png]] without quotes is a list in a list
  assert.equal(imageOf({ cover: "d.png", portrait: "c.png", avatar: "b.png", image: "a.png" }), "a.png");
  assert.equal(imageOf({ image: "not a picture", cover: "d.png" }), "d.png");
  assert.equal(imageOf({ image: "", avatar: null, portrait: 4 }), undefined);
  assert.equal(imageOf(undefined), undefined);
});

import { badgesOf } from "./text.ts";
test("badgesOf: plain values only, in the order asked for", () => {
  const fm = { role: " Seer ", level: 4, race: "[[Islander]]", empty: "", list: ["a"] };
  assert.deepEqual(badgesOf(fm, ["level", "role", "race", "empty", "list", "missing"]), ["level 4", "Seer"]);
  assert.deepEqual(badgesOf(undefined, ["level"]), []);
});

import { classesOf, mainClass } from "./graph.ts";
test("mainClass: the most specific class, from tags and fileClass", () => {
  const note = { path: "n", tags: ["sea-character", "sea-mage/fire"], fmLinks: [], bodyLinks: [], fileClass: ["Hero"] };
  const own = classesOf(note, { byTag: new Map([["sea-character", "C"], ["sea-mage", "M"]]), byName: new Map([["hero", "H"]]), byFolder: [] });
  assert.deepEqual(own, ["C", "M", "H"]);
  assert.equal(mainClass(own, new Map([["M", "C"]])), "M");
  assert.equal(mainClass([], new Map()), undefined);
  assert.equal(mainClass(["A", "B"], new Map([["A", "B"], ["B", "A"]])), "A", "classes that extend each other");
});

import { describeBoard, nameProblem, renameInBoards, type SavedBoard } from "./boards.ts";
const board = (over: Partial<SavedBoard> = {}): SavedBoard => ({
  name: "Trio", mode: "focus", notes: ["W/C/Nora.md", "W/C/Tomas.md"], folder: "", hidden: ["link"], tags: "mage", extra: [], expanded: ["W/C/Nora.md|out:Tools"], ...over,
});
test("renameInBoards: notes, folders and open groups follow a rename", () => {
  const file = renameInBoards([board()], "W/C/Nora.md", "W/C/Nor.md", false)[0];
  assert.deepEqual([file.notes, file.expanded], [["W/C/Nor.md", "W/C/Tomas.md"], ["W/C/Nor.md|out:Tools"]]);
  const [a, b, c] = renameInBoards([board(), board({ mode: "folder", notes: [], folder: "W/C", expanded: [] }), board({ notes: ["W/CC/X.md"], expanded: [] })], "W/C", "Coast/People", true);
  assert.deepEqual([a.notes[0], a.expanded[0], b.folder, c.notes[0]], ["Coast/People/Nora.md", "Coast/People/Nora.md|out:Tools", "Coast/People", "W/CC/X.md"]);
  assert.deepEqual(renameInBoards([board()], "Other.md", "Else.md", false), [board()]);
});
test("nameProblem and describeBoard", () => {
  assert.ok(nameProblem([board()], "  "));
  assert.ok(nameProblem([board()], " trio "));
  assert.equal(nameProblem([board()], "trio", "Trio"), null, "a board may keep its own name");
  assert.deepEqual([board(), board({ notes: ["W/C/Nora.md"] }), board({ mode: "branch" }), board({ mode: "folder", folder: "W/C" }), board({ mode: "folder", folder: "/" })].map(describeBoard),
    ["2 notes · Links", "Nora · Links", "Nora · Branch", "W/C · Folder", "Entire vault · Folder"]);
});

import { sagged } from "./layout.ts";
test("sagged: hangs lower, between the same two ends", () => {
  const c = connector({ x: 0, y: 0, w: 100, h: 40 }, { x: 300, y: 0, w: 100, h: 40 });
  const s = sagged(c, 20);
  assert.deepEqual([s.start, s.end], [c.start, c.end]);
  assert.equal(bezierPoint(s.start, s.c1, s.c2, s.end, 0.5)[1] - bezierPoint(c.start, c.c1, c.c2, c.end, 0.5)[1], 15);
  assert.match(s.d, /^M100,20 C/);
});

import { noteNameProblem, setSummaryIn } from "./write.ts";
test("setSummaryIn: writes, clears, and leaves the rest alone", () => {
  const fm: Record<string, unknown> = { Tools: [], summary: "old", level: 4 };
  setSummaryIn(fm, "summary", "  a: \"quoted\" one ");
  assert.deepEqual(fm, { Tools: [], summary: 'a: "quoted" one', level: 4 });
  setSummaryIn(fm, "summary", " ", true);
  assert.deepEqual(fm, { Tools: [], summary: "", level: 4 }, "a managed field stays");
  setSummaryIn(fm, "summary", "");
  assert.deepEqual(fm, { Tools: [], level: 4 });
  setSummaryIn(fm, "summary", "", true);
  assert.ok(!("summary" in fm), "nothing is added just to be empty");
});
test("noteNameProblem: names that files or links cannot hold", () => {
  for (const ok of ["Çöl Işığı", "Dr. Who", "A & B (v2)", "Vel'nor"]) assert.equal(noteNameProblem(ok), null, ok);
  for (const bad of ["", "  ", ".hidden", "a/b", "a\\b", "a:b", "a#b", "a^b", "[a]", "a|b", "what?"]) assert.ok(noteNameProblem(bad), bad);
});

import { isDrawing } from "./text.ts";
test("isDrawing: only notes that Excalidraw marked", () => {
  assert.deepEqual([{ "excalidraw-plugin": "parsed" }, { tags: ["excalidraw"] }, undefined].map(isDrawing), [true, false, false]);
});

import { collapseTree, shortestPath, type Edge } from "./graph.ts";
const link = (from: string, to: string, type = "parent", source: Edge["source"] = "frontmatter"): Edge => ({ from, to, type, source });
test("descendants: a chosen link type, in both directions", () => {
  const g = indexEdges([link("C", "B", "prerequisite"), link("B", "A", "prerequisite"), link("D", "B", "prerequisite"), link("A", "C", "prerequisite"), link("B", "X")]);
  assert.deepEqual(descendants(g, "C", 50, "prerequisite", "out").children, new Map([["C", ["B"]], ["B", ["A"]], ["A", []]]), "what C needs, and a loop ends");
  assert.deepEqual(descendants(g, "B", 50, "prerequisite", "in").children.get("B"), ["C", "D"]);
  assert.deepEqual(descendants(g, "X", 50).children.get("X"), ["B"]);
});
test("collapseTree: counts everything below, also folds within folds", () => {
  const tree = new Map([["R", ["A", "B"]], ["A", ["A1", "A2"]], ["A1", ["A11"]], ["A11", []], ["A2", []], ["B", []]]);
  const fold = (...on: string[]) => collapseTree(tree, (p) => on.includes(p));
  assert.deepEqual(fold("A").below.get("A")!.sort(), ["A1", "A11", "A2"]);
  assert.deepEqual([...fold("A").children], [["R", ["A", "B"]], ["A", []], ["B", []]]);
  assert.deepEqual([...fold("A1", "A").below.keys()], ["A"]);
  assert.equal(fold("R").below.get("R")!.length, 5);
  assert.equal(fold("B").below.size, 0, "nothing to fold");
  assert.equal(tree.size, 6, "the tree itself is left alone");
});
test("shortestPath: either direction, around unwanted types, named links first", () => {
  const g = indexEdges([link("A", "Hub", "link", "body"), link("B", "Hub", "link", "body"), link("A", "M", "allies"), link("B", "M", "rivals"), link("M", "Z", "mentor"), link("Q", "R")]);
  const walk = (a: string, b: string, ...avoid: string[]) => shortestPath(g, a, b, new Set(avoid))?.map((e) => `${e.from}>${e.to}`) ?? null;
  assert.deepEqual(walk("A", "B"), ["A>M", "B>M"]);
  assert.deepEqual(walk("A", "B", "allies"), ["A>Hub", "B>Hub"]);
  assert.deepEqual(walk("Z", "A"), ["M>Z", "A>M"]);
  assert.equal(walk("A", "B", "allies", "link"), null);
  assert.equal(walk("A", "Q"), null);
  assert.deepEqual(walk("A", "A"), []);
});
import { pathLayout } from "./layout.ts";
test("pathLayout: no overlap, and each note beside or below the one before", () => {
  const at = pathLayout(12, 220, 84);
  at.forEach((a, i) => at.slice(i + 1).forEach((b) => assert.ok(!overlaps(a, b))));
  at.slice(1).forEach((b, i) => assert.ok((b.y === at[i].y) !== (b.x === at[i].x)));
});

import { changedKeys, touches } from "./graph.ts";
import { ownLook } from "./boards.ts";
test("changedKeys: added, removed and different", () => {
  assert.deepEqual([...changedKeys(new Map([["a", "1"], ["b", "1"], ["c", "1"]]), new Map([["a", "1"], ["b", "2"], ["d", "1"]]))].sort(), ["b", "c", "d"]);
});
test("touches: only notes on screen, and links to them that came or went", () => {
  const before = indexEdges([link("X", "Shown")]), after = indexEdges([link("Y", "Z"), link("Shown", "New")]);
  const on = (...p: string[]) => touches(p, new Set(["Shown"]), [before, after]);
  assert.deepEqual([on("Shown"), on("X"), on("New"), on("Y"), on()], [true, true, true, false, false]);
});
test("ownLook: boards saved before backgrounds and sizes still open", () => {
  const b = { ...board(), theme: "codex" as const };
  assert.deepEqual(ownLook(b), { theme: "codex", background: undefined, density: undefined });
  const full = renameInBoards([{ ...b, background: "grid", density: "rich" }], "W/C/Nora.md", "W/C/Nor.md", false)[0];
  assert.deepEqual(ownLook(full), { theme: "codex", background: "grid", density: "rich" });
});

import { changeTagsIn, cleanTag, fieldsIn, setFieldIn, tagsIn } from "./write.ts";
test("cleanTag: one word, with the # taken off", () => {
  assert.deepEqual(["#Magic/Fire ", "büyü", "a b", "2024", "", "x,y"].map(cleanTag), ["Magic/Fire", "büyü", null, null, null, null]);
});
test("changeTagsIn: lists, texts and missing tags, without doubles", () => {
  const run = (tags: unknown, add: string[], remove: string[] = [], keep = false) => { const fm: Record<string, unknown> = { tags, Tools: ["[[A]]"] }; if (tags === undefined) delete fm.tags; const did = changeTagsIn(fm, add, remove, keep); assert.deepEqual(fm.Tools, ["[[A]]"]); return [did, fm.tags]; };
  assert.deepEqual(run(undefined, ["a"]), [true, ["a"]]);
  assert.deepEqual(run("a, b", ["c"]), [true, ["a", "b", "c"]]);
  assert.deepEqual(run("a", ["A"]), [false, "a"], "left as it was written");
  assert.deepEqual(run(["#a", "B"], ["b"], ["a"]), [true, ["B"]]);
  assert.deepEqual(run(["a"], [], ["a"]), [true, undefined]);
  assert.deepEqual(run(["a"], [], ["a"], true), [true, []]);
  assert.deepEqual(tagsIn({ tags: null }), []);
});
test("fieldsIn and setFieldIn: short values only, each keeping its kind", () => {
  const fm: Record<string, unknown> = { level: 4, role: "Mage", version: "2.10", race: "[[Orc]]", Tools: ["[[A]]"], statblock: true, empty: null, text: "a\nb", tags: "x" };
  assert.deepEqual(fieldsIn(fm, new Set(["tags"]), ["level", "hp", "empty"]).map((f) => [f.key, f.value, f.number]), [["level", "4", true], ["role", "Mage", false], ["version", "2.10", false], ["hp", "", false]]);
  for (const [k, v] of [["level", "5"], ["version", "2.20"], ["hp", "12"], ["role", " "]]) setFieldIn(fm, k, v);
  assert.deepEqual([fm.level, fm.version, fm.hp, "role" in fm, fm.Tools], [5, "2.20", 12, false, ["[[A]]"]]);
  setFieldIn(fm, "level", "", true);
  assert.equal(fm.level, null);
});

import { imageName, imageScale } from "./export.ts";
test("imageScale and imageName: what a canvas and a file system can take", () => {
  assert.equal(imageScale(1000, 800), 2);
  assert.ok(imageScale(20000, 500) * 20000 <= 16384);
  const s = imageScale(12000, 12000);
  assert.ok((12000 * s) ** 2 <= 1.0001e8);
  assert.deepEqual(["A → B", "a/b: [c]", "..", ""].map(imageName), ["A → B.png", "a-b- -c.png", "Cardgrove.png", "Cardgrove.png"]);
});

import { formatBlock, parseBlock } from "./block.ts";
test("parseBlock: lines, links and what the mode follows from", () => {
  const b = parseBlock("# note\n\nnotes: [[A/B|b]], [[C, D]]\nhide: link, parent\ntheme: Neon Noir\nheight: 9999");
  assert.deepEqual([b.mode, b.notes, b.hidden, b.look.theme, b.height, b.problem], ["focus", ["A/B", "C, D"], ["link", "parent"], "neon noir", 1200, undefined]);
  const modes = ["by: <-prerequisite", "folder: Coast/Magic/", "note: A\nto: [[B]]", ""].map((s) => parseBlock(s));
  assert.deepEqual(modes.map((m) => m.mode), ["branch", "folder", "path", "focus"]);
  assert.deepEqual([modes[0].by, modes[1].folder, modes[2].notes], [{ type: "prerequisite", dir: "in" }, "Coast/Magic", ["A", "B"]]);
  assert.equal(parseBlock("folder: /").folder, "/");
  for (const bad of ["nora", "colour: red", "mode: tree", "mode: path"]) assert.ok(parseBlock(bad).problem, bad);
});
test("formatBlock: reads back as the same board", () => {
  const strip = (s: string) => s.split("\n").slice(1, -2).join("\n");
  assert.equal(formatBlock("My board"), "```cardgrove\nboard: My board\n```\n");
  for (const b of [board(), board({ mode: "branch", notes: ["W/A.md"], by: { type: "uses", dir: "in" }, theme: "codex", density: "rich" }), board({ mode: "path", notes: ["A", "B"], hidden: ["link"] }), board({ mode: "folder", notes: [], folder: "W/C" })]) {
    const p = parseBlock(strip(formatBlock(b)));
    assert.deepEqual([p.mode, p.notes, p.by ?? null, p.hidden, p.tags, p.extra, p.look.theme, p.look.density, p.problem], [b.mode, b.notes, b.by ?? null, b.hidden, b.tags.trim(), b.extra, b.theme, b.density, undefined]);
    if (b.mode === "folder") assert.equal(p.folder, b.folder);
  }
});

import { withLook } from "./block.ts";
test("typeColor: types in order of discovery stay apart, and keep their color when one is added", () => {
  const order = ["Skills", "allies", "answers", "based_on", "counters", "example_of", "favored_by", "followed_by", "inspired_by", "Tools", "mentor", "Habits", "home", "rivals", "source", "style", "synergy", "uses"];
  const hue = (t: string, o = order) => Number(typeColor(t, {}, o).match(/(\d+)\)$/)![1]);
  const gap = (a: string, b: string) => { const d = Math.abs(hue(a) - hue(b)); return Math.min(d, 360 - d); };
  for (const [i, a] of order.entries()) for (const b of order.slice(i + 1)) assert.ok(gap(a, b) >= 12, `${a} and ${b}: ${gap(a, b)}`);
  for (const [a, b] of [["allies", "home"], ["allies", "Tools"], ["home", "Tools"]]) assert.ok(gap(a, b) >= 20, `${a} and ${b}: ${gap(a, b)}`);
  // How different two colors look: 0.02 is just visible side by side.
  const lab = (t: string) => { const [l, c, h] = typeColor(t, {}, order).match(/[\d.]+/g)!.map(Number); return [l, c * Math.cos(h * Math.PI / 180), c * Math.sin(h * Math.PI / 180)]; };
  for (const [i, a] of order.entries()) for (const b of order.slice(i + 1)) { const x = lab(a), y = lab(b); assert.ok(Math.hypot(...x.map((v, k) => v - y[k])) >= 0.09, `${a} and ${b} look alike`); }
  for (const t of order) assert.equal(typeColor(t, {}, [...order, "enemy"]), typeColor(t, {}, order));
  assert.equal(typeColor("allies", { allies: "#123456" }, order), "#123456");
  assert.equal(typeColor("link", {}, ["link"]), typeColor("link", {}));
});
test("blocks: root and density, and a saved board with another look", () => {
  const b = parseBlock("root: [[A]]\ndensity: Rich");
  assert.deepEqual([b.notes, b.look.density, b.problem], [["A"], "rich", undefined]);
  const own = parseBlock("board: Mine\ntheme: codex\nsize: compact");
  assert.deepEqual([own.board, own.look.theme, own.look.density], ["Mine", "codex", "compact"]);
  const saved = { ...board(), theme: "grove" as const, background: "grid" as const }, before = structuredClone(saved);
  assert.deepEqual(ownLook(withLook(saved, { theme: "codex" })), { theme: "codex", background: "grid", density: undefined });
  assert.deepEqual(withLook(saved, {}).notes, saved.notes);
  assert.deepEqual(saved, before);
});

import { minimapHitToWorld, minimapTransform, outsideShare } from "./minimap.ts";
test("minimap: the board fits inside the map, and a point on the map leads back to it", () => {
  for (const c of [{ x: -300, y: 50, w: 4000, h: 300 }, { x: 10, y: -900, w: 200, h: 5000 }, { x: 7, y: 9, w: 0, h: 0 }]) {
    const t = minimapTransform(c, 176, 116);
    for (const [x, y] of [[c.x, c.y], [c.x + c.w, c.y + c.h]]) {
      const px = x * t.scale + t.x, py = y * t.scale + t.y;
      assert.ok(px >= 7.99 && px <= 168.01 && py >= 7.99 && py <= 108.01);
      const back = minimapHitToWorld(px, py, t);
      assert.ok(Math.abs(back[0] - x) < 1e-6 && Math.abs(back[1] - y) < 1e-6);
    }
  }
});
test("outsideShare: how much of the board is off screen", () => {
  const board = { x: 0, y: 0, w: 100, h: 100 };
  assert.equal(outsideShare(board, { x: -10, y: -10, w: 200, h: 200 }), 0);
  assert.equal(outsideShare(board, { x: 25, y: 0, w: 100, h: 100 }), 0.25);
  assert.equal(outsideShare(board, { x: 500, y: 0, w: 100, h: 100 }), 1);
  assert.equal(outsideShare({ x: 0, y: 0, w: 0, h: 0 }, board), 0);
});

import { bounds, peekLayout, type PeekInput } from "./layout.ts";
test("peekLayout: every side opens outwards, and nothing overlaps", () => {
  const inner = { x: -500, y: -400, w: 1000, h: 800 };
  const peek = (id: string, side: PeekInput["side"], x: number, y: number, counts: number[]): PeekInput =>
    ({ id, side, anchor: { x, y, w: 220, h: 104 }, groups: counts.map((count, i) => ({ id: `${id}${i}`, count, expanded: count > 4 })) });
  const peeks = [
    peek("l1", "left", -480, -300, [3, 2]), peek("l2", "left", -480, -190, [4]), peek("l3", "left", -480, 200, [9]),
    peek("r1", "right", 260, 0, [1]), peek("r2", "right", 260, 110, [4, 4, 4]),
    peek("t1", "top", -230, -390, [2]), peek("t2", "top", 0, -390, [3, 1]),
    peek("b1", "bottom", -100, 290, [6]), peek("b2", "bottom", 130, 290, [2]),
  ];
  const out = peekLayout(inner, peeks, 4);
  assert.deepEqual([...out.keys()].sort(), peeks.map((p) => p.id).sort());
  const all = [...out.values()].flat().map((b) => b.rect);
  for (const [i, a] of all.entries()) {
    assert.ok(!overlaps(a, inner));
    for (const b of all.slice(i + 1)) assert.ok(!overlaps(a, b));
  }
  const of = (id: string) => bounds(out.get(id)!.map((b) => b.rect));
  assert.ok(of("l1").x + of("l1").w < inner.x && of("r1").x > 500 && of("t1").y + of("t1").h < inner.y && of("b1").y > 400);
  for (const b of [...out.values()].flat()) for (const c of b.cards) assert.ok(c.x >= b.rect.x && c.y >= b.rect.y && c.x + c.w <= b.rect.x + b.rect.w && c.y + c.h <= b.rect.y + b.rect.h);
  // Alone on its side, a peek sits level with its card.
  const one = peekLayout(inner, [peek("r", "right", 260, 70, [2])], 4).get("r")![0].rect;
  assert.equal(one.y + one.h / 2, 70 + 52);
  assert.equal(peekLayout(inner, [], 4).size, 0);
});

import { toggledPattern } from "./boards.ts";
test("toggledPattern: off and back to the pattern that was there", () => {
  assert.equal(toggledPattern("dots", "grid"), "none");
  assert.equal(toggledPattern("grid", "dots"), "none");
  assert.equal(toggledPattern("none", "grid"), "grid");
  assert.equal(toggledPattern("none", "dots"), "dots");
});

test("neighbors: a link written in both notes is one item, the others keep their direction", () => {
  const ally = (path: string, ...targets: string[]) => note(path, { fmLinks: targets.map((target) => ({ key: "allies", target })) });
  const g = indexEdges(buildEdges([
    ally("A.md", "B.md", "C.md"), ally("B.md", "A.md"), ally("D.md", "A.md"),
    note("P.md", { fmLinks: [{ key: "parent", target: "A.md" }] }),
  ], "parent", classes));
  const groups = neighbors(g, "A.md", new Set());
  assert.deepEqual(groups.map((x) => [x.id, x.items.map((i) => i.path)]), [["both:allies", ["B.md"]], ["in:allies", ["D.md"]], ["out:allies", ["C.md"]], ["in:parent", ["P.md"]]]);
  const { edge, back } = groups[0].items[0];
  assert.deepEqual([edge.from, edge.to, back?.from, back?.to], ["A.md", "B.md", "B.md", "A.md"]);
  // With nothing one-sided left, only the shared group is there.
  assert.deepEqual(neighbors(g, "B.md", new Set()).map((x) => x.id), ["both:allies"]);
});

import { classTags } from "./graph.ts";
test("classTags: named tags always count, the class name only with mapWithTag", () => {
  assert.deepEqual(classTags({ mapWithTag: true, tagNames: ["#Sea-Mage", "caster"] }, "SEA-Mage"), ["sea-mage", "caster"]);
  assert.deepEqual(classTags({ tagNames: "mage, #wizard" }, "Spellcaster"), ["mage", "wizard"]);
  assert.deepEqual(classTags({ mapWithTag: true }, "Orc"), ["orc"]);
  assert.deepEqual(classTags({ mapWithTag: true, tagNames: ["two words", null] }, "Big Orc"), []);
  assert.deepEqual(classTags({ mapWithTag: false }, "Orc"), []);
  assert.deepEqual(classTags(undefined, "Orc"), []);
});

import { classFolders } from "./graph.ts";
test("classFolders and classesOf: a class can be given to a folder and what is inside it", () => {
  assert.deepEqual(classFolders({ filesPaths: ["Coast/People/", "/"] }), ["Coast/People", "/"]);
  assert.deepEqual(classFolders({ filesPaths: "A, B/C" }), ["A", "B/C"]);
  assert.deepEqual(classFolders({ filesPaths: null }), []);
  assert.deepEqual(classFolders(undefined), []);
  const bound = { byTag: new Map([["mage", "cls/Mage.md"]]), byName: new Map([["person", "Coast/People/cls/Person.md"]]), byFolder: [["Coast/People", "Coast/People/cls/Person.md"], ["/", "cls/Top.md"]] as [string, string][] };
  const of = (path: string, tags: string[] = []) => classesOf(note(path, { tags }), bound);
  assert.deepEqual(of("Coast/People/Ann.md"), ["Coast/People/cls/Person.md"]);
  assert.deepEqual(of("Coast/People/North/Bo.md", ["mage"]), ["cls/Mage.md", "Coast/People/cls/Person.md"]); // a tag says more than a folder
  assert.deepEqual(of("Coast/Peoples/Cy.md"), []);
  assert.deepEqual(of("Di.md"), ["cls/Top.md"]);
  assert.deepEqual(of("Coast/People/cls/Person.md"), []); // the class itself, and other classes in there
});

test("classesOf: with nested folders the deeper one says more", () => {
  const bound = { byTag: new Map<string, string>(), byName: new Map<string, string>(), byFolder: [["Coast", "cls/Place.md"], ["/", "cls/Top.md"], ["Coast/People", "cls/Person.md"]] as [string, string][] };
  assert.deepEqual(classesOf(note("Coast/People/North/Ann.md"), bound), ["cls/Person.md", "cls/Place.md"]);
  assert.deepEqual(classesOf(note("Coast/Hills.md"), bound), ["cls/Place.md"]);
});

import { UndoStack, applyFields, changedFields, matchesSide, type UndoEntry } from "./history.ts";
test("UndoStack: order, a new step drops what was undone, the oldest go past the limit, failures are dropped", async () => {
  const done: string[] = [];
  const step = (n: string, ok = true): UndoEntry => ({ label: n, undo: () => { done.push(`-${n}`); return ok; }, redo: () => { done.push(`+${n}`); return ok; } });
  const s = new UndoStack(3);
  assert.equal(await s.undo(), null);
  for (const n of ["a", "b", "c", "d"]) s.push(step(n));
  assert.equal(s.nextUndo, "d");
  assert.deepEqual((await s.undo())!.ok, true);
  await s.undo();
  assert.equal(s.nextRedo, "c");
  await s.redo();
  s.push(step("e"));
  assert.equal(s.nextRedo, undefined);
  for (let i = 0; i < 5; i++) await s.undo();
  assert.deepEqual(done, ["-d", "-c", "+c", "-e", "-c", "-b"]); // "a" fell off: only 3 are kept
  s.push(step("bad", false));
  s.push(step("f"));
  await s.undo();
  assert.equal((await s.undo())!.ok, false);
  assert.equal(s.nextUndo, undefined); // a step that could not be undone is not tried again
  assert.equal(s.nextRedo, "f");
  s.clear();
  assert.equal(s.all().length, 0);
});
test("changedFields, matchesSide and applyFields: only what changed, back and forth", () => {
  const before = { tags: ["a"], level: 2, summary: "s", kept: [1] };
  const after = { tags: ["a", "b"], level: 2, kept: [1], role: "Seer" };
  const c = changedFields(structuredClone(before), structuredClone(after));
  assert.deepEqual(c.keys.sort(), ["role", "summary", "tags"]);
  assert.ok(matchesSide(after, c, "after") && !matchesSide(before, c, "after") && matchesSide(before, c, "before"));
  const fm: Record<string, unknown> = structuredClone(after);
  applyFields(fm, c, "before");
  assert.deepEqual(fm, before);
  applyFields(fm, c, "after");
  assert.deepEqual(fm, after);
  assert.deepEqual(changedFields({ a: [1] }, { a: [1] }).keys, []);
  assert.ok(!matchesSide({ ...after, tags: ["a", "b", "mine"] }, c, "after")); // edited by hand in between
  // A property that comes back takes its old place again.
  const order = changedFields({ parent: "P", allies: ["B"], tags: ["t"] }, { allies: ["B"], tags: ["t"] });
  const back: Record<string, unknown> = { allies: ["B"], tags: ["t"], mine: 1 };
  applyFields(back, order, "before");
  assert.deepEqual(Object.keys(back), ["parent", "allies", "tags", "mine"]);
});

import { boardChanges, changeLabel, cleanPositions, freeName, withFields } from "./boards.ts";
import { insideFrame, sideOf, snapPoint } from "./drag.ts";
test("moved cards follow a rename, whichever part of the key it is", () => {
  const positions = { "W/C/Nora.md": [1, 2], "W/C/Nora.md|center": [3, 4], "W/C/Nora.md|out:Tools|W/C/Tomas.md": [5, 6], "W/C/Tomas.md|frame": [7, 8] } as Record<string, [number, number]>;
  assert.deepEqual(Object.keys(renameInBoards([board({ positions })], "W/C/Tomas.md", "V.md", false)[0].positions!), ["W/C/Nora.md", "W/C/Nora.md|center", "W/C/Nora.md|out:Tools|V.md", "V.md|frame"]);
  assert.deepEqual(Object.keys(renameInBoards([board({ positions })], "W/C", "P", true)[0].positions!), ["P/Nora.md", "P/Nora.md|center", "P/Nora.md|out:Tools|P/Tomas.md", "P/Tomas.md|frame"]);
  assert.ok(!("positions" in renameInBoards([board()], "W/C", "P", true)[0]), "a board from before stays as it was");
});
test("cleanPositions drops what is not a pair of numbers", () => {
  assert.deepEqual(cleanPositions({ a: [1, 2], b: [1], c: "x", d: [1, null], e: [NaN, 1] }), { a: [1, 2] });
  assert.deepEqual([cleanPositions(undefined), cleanPositions("x")], [{}, {}]);
});
test("boardChanges and changeLabel", () => {
  assert.deepEqual(boardChanges(board(), board({ by: null, positions: {} })), [], "fields an older version did not save");
  assert.deepEqual(boardChanges(board({ positions: { a: [1, 1], b: [2, 2] } }), board({ positions: { b: [2, 2], a: [1, 1] } })), [], "the order does not matter");
  assert.deepEqual(boardChanges(board(), board({ tags: "", positions: { a: [1, 1] } })), ["tags", "positions"]);
  assert.equal(changeLabel(["expanded"], "Trio"), null);
  assert.deepEqual([changeLabel(["positions", "expanded"], "T"), changeLabel(["tags"], "T"), changeLabel(["theme"], "T"), changeLabel(["notes", "positions"], "T")],
    ["Move cards on T", "Change the filters of T", "Change the look of T", "Change the notes on T"]);
});
test("withFields goes back on some fields and keeps the rest", () => {
  const got = withFields(board({ name: "New", tags: "later", positions: { a: [1, 1] } }), board(), ["positions"]);
  assert.deepEqual([got.name, got.tags, got.positions], ["New", "later", undefined]);
});
test("freeName counts up", () => {
  assert.equal(freeName([], "Untitled board"), "Untitled board 1");
  assert.equal(freeName([board({ name: "untitled board 1" }), board({ name: "Untitled board 3" })], "Untitled board"), "Untitled board 2");
});
test("snapPoint, insideFrame and sideOf", () => {
  assert.deepEqual(snapPoint(29, -31), [20, -40]);
  const frame = { x: 0, y: 0, w: 200, h: 200 }, card = { x: 0, y: 0, w: 100, h: 50 };
  assert.deepEqual([insideFrame({ ...card, x: 149 }, frame), insideFrame({ ...card, x: 151 }, frame)], [true, false]);
  assert.deepEqual([{ x: -500, y: 0 }, { x: 500, y: 0 }, { x: 50, y: -400 }, { x: 50, y: 400 }].map((at) => sideOf({ ...card, ...at }, frame)), ["left", "right", "top", "bottom"]);
});

import { cardUnder, cleanStickies, freeSpot, putSticky, stickySize, stickyTitle, type Sticky } from "./sticky.ts";
const paper = (over: Partial<Sticky> = {}): Sticky => ({ id: "s1", x: 0, y: 0, w: 200, h: 160, text: "Hi", color: "mint", ...over });
test("cleanStickies: keeps good ones, repairs color and size, drops the rest", () => {
  assert.deepEqual(cleanStickies([paper({ on: { key: "A.md", x: 1, y: 2 } })]), [paper({ on: { key: "A.md", x: 1, y: 2 } })]);
  assert.deepEqual(cleanStickies([{ ...paper(), color: "plaid", w: 5, h: 9999, on: { key: 3 } }]), [paper({ color: "yellow", w: 140, h: 500 })]);
  assert.deepEqual([cleanStickies([null, {}, { ...paper(), x: "1" }]), cleanStickies(undefined)], [[], []]);
  assert.deepEqual(stickySize(10, 200.4), { w: 140, h: 200 });
});
test("a sticky note sticks to the card it covers most, and lets go", () => {
  const cards = [{ key: "a", rect: { x: 0, y: 0, w: 100, h: 100 } }, { key: "b", rect: { x: 110, y: 0, w: 100, h: 100 } }];
  const r = { x: 80, y: 20, w: 200, h: 160 };
  assert.equal(cardUnder(r, cards)?.key, "b");
  assert.equal(cardUnder({ ...r, x: 210 }, cards), undefined, "side by side is not on it");
  const on = putSticky(paper(), r, cards[1]);
  assert.deepEqual([on.on, on.x, on.y], [{ key: "b", x: -30, y: 20 }, 80, 20]);
  assert.ok(!("on" in putSticky(on, r)));
});
test("sticky notes follow a rename, count as a change, and older boards have none", () => {
  const b = board({ stickies: [paper({ on: { key: "W/C/Nora.md|out:Tools|W/C/Tomas.md", x: 1, y: 1 } }), paper({ id: "s2" })] });
  assert.equal(renameInBoards([b], "W/C/Tomas.md", "V.md", false)[0].stickies![0].on!.key, "W/C/Nora.md|out:Tools|V.md");
  assert.deepEqual([boardChanges(board(), board({ stickies: [] })), boardChanges(board(), b)], [[], ["stickies"]]);
  assert.equal(changeLabel(["stickies"], "T"), "Change the sticky notes on T");
});
test("freeSpot: next to what is there, or the middle of a full view", () => {
  const view = { x: 0, y: 0, w: 1000, h: 600 }, card = { x: 300, y: 100, w: 400, h: 400 };
  assert.equal(cardUnder(freeSpot(view, [card]), [{ rect: card }]), undefined);
  assert.deepEqual(freeSpot(view, [view]), { x: 370, y: 205, w: 260, h: 190 });
});
test("stickyTitle: the first line without markup", () => {
  assert.deepEqual(["\n## **Ask** [[A/B|Tomas]]: why?\nmore", "- [ ] buy #salt", "***", "1. x_y"].map(stickyTitle), ["Ask Tomas why", "buy salt", "", "x_y"]);
});

import { stickyLine, stickyTime, withTag } from "./sticky.ts";
import { Sway } from "./drag.ts";
test("stickyTime and withTag", () => {
  const now = new Date(2026, 11, 21, 15, 0).getTime(), at = (d: number, h: number) => new Date(2026, 11, d, h, 5).getTime();
  assert.deepEqual([at(21, 0), at(20, 23), at(3, 9), new Date(2025, 0, 2, 9, 5).getTime()].map((t) => stickyTime(t, now)), ["Today, 00:05", "Yesterday, 23:05", "3 Dec, 09:05", "2 Jan 2025, 09:05"]);
  assert.deepEqual([withTag("Hi", "a"), withTag("Hi\n\n#a", "b/c"), withTag("Hi #A there", "a"), withTag("#ab", "a")], ["Hi\n\n#a", "Hi\n\n#a #b/c", "Hi #A there", "#ab #a"]);
});
test("cleanStickies keeps a pin and the time", () => {
  assert.deepEqual(cleanStickies([paper({ pinned: true, edited: 5 }), { ...paper(), pinned: "yes", edited: "x" }]), [paper({ pinned: true, edited: 5 }), paper()]);
});
test("Sway: leans into the movement, never too far, and swings back past the middle to rest", () => {
  for (const fps of [30, 60, 144]) {
    const s = new Sway(8), seen: number[] = [];
    for (let i = 0; i < fps; i++) s.step(3000 / fps, 1 / fps);
    assert.ok(s.angle > 6 && s.angle < 11, `${fps}: ${s.angle}`);
    for (let i = 0; i < 2 * fps; i++) seen.push(s.step(0, 1 / fps));
    assert.ok(Math.min(...seen) < -0.05 && Math.abs(s.angle) < 0.05, `${fps}: ${Math.min(...seen)} ${s.angle}`);
  }
});

import { cleanPapers, frameOf, groupName, soundPapers, tidied, type StickyGroup } from "./sticky.ts";
test("sticky groups: loading repairs what does not fit together", () => {
  const g = (id: string): StickyGroup => ({ id, name: id, color: "mint" });
  const on = (key: string) => ({ key, x: 1, y: 2 });
  const s = (id: string, more: object = {}) => ({ ...paper(), id, on: undefined, ...more });
  const got = cleanPapers([s("1", { group: "a" }), s("2", { group: "gone" }), s("3", { group: 7 })], [g("a"), g("a"), g("empty"), { id: "x" }, null, { ...g("a"), id: "odd", color: "no" }]);
  assert.deepEqual(got.stickyGroups, [g("a")]);
  assert.deepEqual(got.stickies.map((x) => x.group), ["a", undefined, undefined]);
  assert.deepEqual(cleanPapers(undefined, undefined), { stickies: [], stickyGroups: [] });
  // One group on two cards, or only partly on one, is on none.
  const notes = (b?: object) => [s("1", { group: "a", on: on("K") }), s("2", { group: "a", on: b })] as Sticky[];
  assert.deepEqual(soundPapers(notes(on("K")), [g("a")]).stickies.map((x) => x.on?.key), ["K", "K"]);
  assert.deepEqual(soundPapers(notes(on("L")), [g("a")]).stickies.map((x) => x.on?.key), [undefined, undefined]);
  assert.deepEqual(soundPapers(notes(), [g("a")]).stickies.map((x) => x.on?.key), [undefined, undefined]);
  assert.equal(groupName([{ ...g("a"), name: "Group 1" }]), "Group 2");
});
test("putSticky takes a note out of its group", () => {
  assert.equal("group" in putSticky({ ...paper(), group: "a" }, { x: 0, y: 0, w: 200, h: 160 }), false);
});
test("tidied: columns in reading order that stay as they are the second time and avoid what is fixed", () => {
  const r = (x: number, y: number, w = 100, h = 100) => ({ x, y, w, h });
  const mess = [r(300, 10), r(0, 0), r(20, 400, 200, 50), r(250, 380)];
  const out = tidied(mess);
  assert.deepEqual(out, [r(216, 0), r(0, 0), r(0, 116, 200, 50), r(216, 116)]);
  assert.deepEqual(tidied(out), out);
  assert.deepEqual(tidied([r(0, 0), r(5, 5)], [r(50, 20)]), [r(0, 136), r(116, 136)]);
  assert.deepEqual(tidied([]), []);
  // Under the shortest column, and still the same the second time.
  const uneven = tidied([r(0, 0, 100, 300), r(150, 5, 100, 40), r(10, 320), r(140, 330)]);
  assert.deepEqual(uneven, [r(0, 0, 100, 300), r(116, 0, 100, 40), r(116, 56), r(116, 172)]);
  assert.deepEqual(tidied(uneven), uneven);
  assert.deepEqual(frameOf([r(0, 0), r(200, 0)]), { x: -16, y: -24, w: 332, h: 140 });
});
test("sticky groups are part of a board's changes", () => {
  const b = { name: "B", mode: "focus", notes: ["A.md"], folder: "", expanded: [], hidden: [], tags: "", extra: [] } as SavedBoard;
  assert.deepEqual(boardChanges(b, { ...b, stickyGroups: [] }), []);
  const changed = boardChanges(b, { ...b, stickyGroups: [{ id: "a", name: "A", color: "sky" }] });
  assert.deepEqual(changed, ["stickyGroups"]);
  assert.equal(changeLabel(changed, "B"), "Change the sticky notes on B");
});

test("sticky sizes: only known ones are loaded, and moving one keeps the size set by hand", () => {
  assert.deepEqual(cleanStickies([paper({ size: "fit" }), paper({ size: "compact" }), { ...paper(), size: "huge" }]).map((s) => s.size), ["fit", "compact", undefined]);
  const moved = putSticky(paper({ size: "compact" }), { x: 7, y: 8, w: 200, h: 40 });
  assert.deepEqual([moved.x, moved.y, moved.w, moved.h], [7, 8, paper().w, paper().h]);
});
test("stickyLine: the first line as it reads", () => {
  assert.deepEqual(["# Why: *so*?\nb", "\n- [ ] ask [[A/B|Bea]] #x", "---\n**t**", "???"].map(stickyLine), ["Why: so?", "ask Bea #x", "t", "???"]);
});

import { arrowLine, cleanDrawings, headPath, hits, placed, strokePath, surviving, thinned, type Drawing, type Pt } from "./draw.ts";
import { movedDrawings } from "./boards.ts";
const none = { stickies: [], stickyGroups: [] };
test("cleanDrawings skips what cannot be drawn", () => {
  const pen = { id: "p", tool: "pen", color: "red", width: 4, points: [[0, 0], [5, 5]] }, arrow = { id: "a", tool: "arrow", color: "ink", width: 2, from: { x: 1, y: 2, on: "card|A.md" }, to: { x: 3, y: 4 } };
  assert.deepEqual(cleanDrawings([pen, arrow], none), [pen, arrow]);
  const bad = [null, {}, { ...pen, points: [] }, { ...pen, points: [[1, "x"]] }, { ...pen, tool: "spray" }, { ...pen, on: "sticky|gone" }, { ...pen, on: 5 }, { ...arrow, to: null }, { ...arrow, to: { x: 1, y: 1, on: "group|gone" } }];
  assert.deepEqual(cleanDrawings(bad, none), []);
  assert.deepEqual(cleanDrawings([{ ...pen, color: "puce", width: 3 }], none).map((d) => [d.color, d.width]), [["ink", 2]]);
  assert.deepEqual(cleanDrawings("x", none), []);
});
test("thinned keeps the shape with fewer points, strokePath draws it", () => {
  const line: Pt[] = Array.from({ length: 50 }, (_, i) => [i, 0.1 * (i % 2)]);
  assert.equal(thinned(line, 0.5).length, 2);
  assert.deepEqual(thinned([[0, 0], [10, 0.04], [10, 10]], 0.5), [[0, 0], [10, 0], [10, 10]]);
  assert.deepEqual(thinned([[1, 2]], 1), [[1, 2]]);
  assert.equal(strokePath([[1, 2]]), "M1,2h0.01");
  assert.equal(strokePath([[0, 0], [10, 0], [10, 10]]), "M0,0Q10,0 10,5L10,10");
});
test("an arrow runs from edge to edge, or freely where there is no box", () => {
  const a = { x: 0, y: 0, w: 100, h: 100 }, b = { x: 300, y: 0, w: 100, h: 100 };
  const line = arrowLine([50, 50], [350, 50], a, b);
  assert.ok(Math.abs(line[0][0] - 100) < 1 && Math.abs(line.at(-1)![0] - 300) < 1, JSON.stringify([line[0], line.at(-1)]));
  assert.deepEqual([arrowLine([0, 0], [90, 0], null, null)[0], arrowLine([0, 0], [90, 0], null, null).at(-1)], [[0, 0], [90, 0]]);
  assert.equal(arrowLine([10, 10], [90, 90], a, a).length, 41);
  assert.match(headPath([[0, 0], [100, 0]], 2), /^M100,0L/);
});
test("placed, hits and surviving follow what a drawing sticks to", () => {
  const s = { ...paper(), id: "s", group: "g" } as Sticky, g = { id: "g", name: "G", color: "sky" } as const, before = { stickies: [s], stickyGroups: [{ ...g }] };
  const on = (to?: string): Drawing => ({ id: to ?? "free", tool: "pen", color: "ink", width: 2, points: [[1, 1], [11, 1]], ...(to && { on: to }) });
  const at = (to: string) => (to === "card|gone" ? null : { x: 100, y: 200, w: 50, h: 50 });
  assert.deepEqual(placed(on("sticky|s"), at), [[101, 201], [111, 201]]);
  assert.equal(placed(on("card|gone"), at), null);
  assert.ok(hits([[0, 0], [10, 0]], [5, 3], 3) && !hits([[0, 0], [10, 0]], [5, 4], 3) && hits([[0, 0]], [1, 1], 2));
  const all = [on(), on("card|A.md"), on("sticky|s"), on("group|g")];
  assert.deepEqual(surviving(all, before, before, at), all);
  assert.deepEqual(surviving(all, none, before, at).map((d) => d.id), ["free", "card|A.md"]);
  const { group: _, ...free } = s, left = surviving(all, { stickies: [free], stickyGroups: [] }, before, at);
  assert.deepEqual(left[3], { id: "group|g", tool: "pen", color: "ink", width: 2, points: [[101, 201], [111, 201]] });
});
test("drawings are renamed and named in the undo list", () => {
  const arrow: Drawing = { id: "a", tool: "arrow", color: "ink", width: 2, from: { x: 0, y: 0, on: "card|W/A.md|out:x|W/B.md" }, to: { x: 1, y: 1, on: "sticky|s" } };
  const [moved] = movedDrawings([arrow], "W", "V", true);
  assert.ok(moved.tool === "arrow" && moved.from.on === "card|V/A.md|out:x|V/B.md" && moved.to.on === "sticky|s");
  assert.equal(changeLabel(["drawings"], "B"), "Change the drawings on B");
});

test("neighbors: a note under a typed link is not repeated under plain links", () => {
  const e = (from: string, to: string, type: string): Edge => ({ from, to, type, source: type === "link" ? "body" : "frontmatter" });
  const g = indexEdges([e("Edda", "Nora", "mentor"), e("Nora", "Edda", "link"), e("Nora", "Hollis", "link")]);
  const seen = (hidden: string[]) => neighbors(g, "Nora", new Set(hidden)).map((x) => [x.id, x.items.map((i) => i.path)]);
  assert.deepEqual(seen([]), [["in:mentor", ["Edda"]], ["out:link", ["Hollis"]]]);
  assert.deepEqual(seen(["mentor"]), [["out:link", ["Edda", "Hollis"]]]);
});
test("a board's own sticky look is kept, and an old board has none", () => {
  assert.deepEqual(ownLook({ papers: "paper" }), { theme: undefined, background: undefined, density: undefined, papers: "paper" });
  assert.equal(changeLabel(["papers"], "B"), "Change the look of B");
});

import { taskLines, ticked } from "./sticky.ts";
import { sharedNotes } from "./graph.ts";
import { nextBox } from "./layout.ts";
test("ticked: the nth task, not counting code", () => {
  const text = "# Plan\n- [ ] one\n```\n- [ ] code\n```\n  1. [x] two\n> - [/] three\n- [link](x)\n- plain";
  assert.deepEqual(taskLines(text), [1, 5, 6]);
  assert.equal(ticked(text, 0).split("\n")[1], "- [x] one");
  assert.equal(ticked(text, 1).split("\n")[5], "  1. [ ] two");
  assert.equal(ticked(text, 2).split("\n")[6], "> - [ ] three");
  assert.equal(ticked(text, 9), text);
  assert.equal(ticked(ticked(text, 0), 0), text);
});
test("sharedNotes: linked to at least two of the main notes", () => {
  const e = (from: string, to: string, type = "uses"): Edge => ({ from, to, type, source: "frontmatter" });
  const g = indexEdges([e("A", "Jab"), e("B", "Jab"), e("A", "Only"), e("Mage", "A"), e("B", "Mage", "parent"), e("A", "B"), e("C", "Only")]);
  assert.deepEqual([...sharedNotes(g, ["A", "B"], new Set())].sort(), ["Jab", "Mage"]);
  assert.deepEqual([...sharedNotes(g, ["A", "B", "C"], new Set())].sort(), ["Jab", "Mage", "Only"]);
  assert.deepEqual([...sharedNotes(g, ["A", "B"], new Set(["uses"]))], []);
  assert.deepEqual([...sharedNotes(g, ["A"], new Set())], []);
});
test("nextBox: the nearest card on that side", () => {
  const r = (x: number, y: number) => ({ x, y, w: 10, h: 10 }), all = [r(0, 0), r(100, 5), r(60, 80), r(0, 50)];
  assert.deepEqual(([[1, 0], [0, 1], [-1, 0], [0, -1]] as [number, number][]).map((d) => nextBox(all, all[0], d)), [1, 3, -1, -1]);
});

import { clearOf } from "./layout.ts";
test("clearOf: a note that is added goes past what is in its way, and no further", () => {
  const own = { x: -50, y: -50, w: 100, h: 100 }, r = (x: number, y: number) => ({ x, y, w: 40, h: 40 });
  assert.equal(clearOf(own, 200, [], 20), 200);
  assert.equal(clearOf(own, 200, [r(160, 0)], 20), 270);
  assert.equal(clearOf(own, 200, [r(160, 0), r(300, -20)], 20), 410); // the second is in the way only after the first
  assert.equal(clearOf(own, 200, [r(160, 200), r(0, 0)], 20), 200);
});

import { classWays } from "./graph.ts";
import { mergeBoard, same } from "./boards.ts";

test("classWays: only what really brings notes into a class", () => {
  assert.equal(classWays({ tagNames: ["mage", "#Wizard"], mapWithTag: true }, "SEA-Mage", "fileClass"), "Class for notes tagged #mage, #wizard, #sea-mage");
  assert.equal(classWays({ filesPaths: "Places/, /" }, "Place", "fileClass"), "Class for notes in Places, the top folder");
  assert.equal(classWays({ tagNames: "npc", filesPaths: ["People"] }, "Person", "fileClass"), "Class for notes tagged #npc or in People");
  // Its own name is no tag unless mapWithTag says so.
  assert.equal(classWays({ mapWithTag: false }, "Orc", "type"), "Class for notes with the property type: Orc");
  assert.equal(classWays(undefined, "Orc", "fileClass"), "Class for notes with the property fileClass: Orc");
});

test("mergeBoard: what only one side changed comes from there, down to a card and a sticky note", () => {
  const note = (id: string, text: string) => ({ id, x: 0, y: 0, w: 260, h: 190, text, color: "yellow" as const });
  const base: SavedBoard = { name: "B", tags: "", mode: "focus", notes: ["A.md"], folder: "", hidden: ["link"], extra: [], expanded: [], positions: { a: [0, 0], b: [0, 0] }, stickies: [note("1", "one"), note("2", "two"), note("3", "three")] };
  const theirs: SavedBoard = { ...base, tags: "exam", notes: ["A.md", "There.md"], positions: { a: [5, 5], b: [0, 0] }, stickies: [note("1", "one there"), note("2", "two"), note("4", "new there")] };
  const mine: SavedBoard = { ...base, hidden: [], notes: ["A.md", "Here.md"], positions: { a: [0, 0], c: [7, 7] }, stickies: [note("2", "two here"), note("1", "one"), note("3", "three"), note("5", "new here")] };
  const got = mergeBoard(base, theirs, mine);
  assert.deepEqual([got.tags, got.hidden, got.notes], ["exam", [], ["A.md", "Here.md", "There.md"]]);
  assert.deepEqual(got.positions, { a: [5, 5], c: [7, 7] }); // moved there, put back here, moved here
  assert.deepEqual(Object.fromEntries(got.stickies!.map((s) => [s.id, s.text])), { 1: "one there", 2: "two here", 4: "new there", 5: "new here" }); // 3 was deleted there
  // Both changed the same thing: here has the last word, and a change wins over a deletion.
  assert.equal(mergeBoard(base, { ...base, tags: "x" }, { ...base, tags: "y" }).tags, "y");
  assert.deepEqual(mergeBoard(base, { ...base, stickies: [note("1", "changed there")] }, { ...base, stickies: [] }).stickies!.map((s) => s.text), ["changed there"]);
  assert.deepEqual(mergeBoard(base, { ...base, stickies: [] }, { ...base, stickies: [note("1", "changed here")] }).stickies!.map((s) => s.text), ["changed here"]);
  // Nothing changed here, and a board from before there were sticky notes.
  assert.deepEqual(mergeBoard(base, theirs, base), theirs);
  const { stickies: _, ...old } = base;
  assert.deepEqual(mergeBoard(old, old, { ...old, stickies: [note("1", "first")] }).stickies!.length, 1);
});

test("boardChanges does not mind the order of keys", () => {
  assert.ok(same({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 }) && same({ a: undefined }, {}) && !same([1, 2], [2, 1]));
  const b: SavedBoard = { name: "B", tags: "", mode: "focus", notes: [], folder: "", hidden: [], extra: [], expanded: [], stickies: [{ id: "1", x: 0, y: 0, w: 260, h: 190, text: "t", color: "yellow", group: "g", on: { key: "k", x: 1, y: 2 } }] };
  const { on, group, ...rest } = b.stickies![0];
  assert.deepEqual(boardChanges(b, { ...b, stickies: [{ ...rest, on, group }] }), []);
});

// ---- one data.json on several computers ----

import { isOlder, readBoards, Versions, type Known } from "./sync.ts";

const withSticky = (b: SavedBoard, id: string, text = id, edited = 1): SavedBoard => ({ ...b, stickies: [...(b.stickies ?? []).filter((s) => s.id !== id), { id, x: 0, y: 0, w: 260, h: 190, text, color: "yellow", edited }] });
const textsOf = (b?: SavedBoard) => (b?.stickies ?? []).map((s) => s.text).sort();

// A computer as the plugin sees it: `file` is its data.json.
class Computer {
  file: string; known: Known; versions: Versions;
  constructor(file: object) { this.file = JSON.stringify(file); this.known = readBoards(JSON.parse(this.file)); this.versions = new Versions(this.known.boards); }
  save(change: (boards: SavedBoard[]) => SavedBoard[]) { this.known.boards = change(this.known.boards); this.versions.mark(this.known); this.file = JSON.stringify(this.known); }
  on(name: string, change: (b: SavedBoard) => SavedBoard) { this.save((all) => all.map((b) => (b.name === name ? change(b) : b))); }
  take(file: string) {
    const theirs = readBoards(JSON.parse(file)); this.file = file;
    this.known = this.versions.meet(this.known, theirs);
    if (!same(this.known.boards, theirs.boards)) this.save((all) => all);
  }
  restart() { Object.assign(this, new Computer(JSON.parse(this.file))); }
  get(name: string) { return this.known.boards.find((b) => b.name === name); }
  get names() { return this.known.boards.map((b) => b.name); }
}
const old = { boards: [board({ name: "Plan", stickies: [] }), board({ name: "Trip" }), board({ name: "Story" })] }; // from before saves were noted
const pair = (file: object = old) => [new Computer(file), new Computer(file)];

test("a file from before saves were noted knows what every computer had, a fresh one knows nothing", () => {
  assert.deepEqual(readBoards(old).seen, { "": 0 });
  assert.deepEqual([readBoards({}).seen, readBoards({ boards: [] }).seen], [{}, {}]);
  assert.deepEqual(readBoards(old).boards.map((b) => b.id), ["Plan", "Trip", "Story"]);
  assert.deepEqual(readBoards({ ...old, seen: { elsewhere: 5 } }).seen, { "": 0 }, "a sync put old boards beside the note of another file");
});
test("an earlier version of what is here is told from a file with something new", () => {
  const [a, b] = pair(), first = a.file;
  a.on("Plan", (x) => withSticky(x, "s")); const second = a.file; a.on("Plan", (x) => withSticky(x, "t")); b.take(second); b.on("Trip", (x) => ({ ...x, tags: "there" }));
  const older = (file: string) => isOlder(readBoards(JSON.parse(file)), a.known);
  assert.deepEqual([first, second, a.file, b.file, "{}"].map(older), [true, true, false, false, true]);
});
test("only a board that was changed notes the save", () => {
  const [a] = pair();
  a.on("Plan", (b) => withSticky(b, "s")); a.on("Trip", (b) => ({ ...b, expanded: ["x"] }));
  assert.deepEqual(a.known.boards.map((b) => b.at![0] === a.versions.run), [true, false, false], "opening a group is no change");
});
test("what one computer changed after seeing the other's file is taken over, also a deletion and a new name", () => {
  const [a, b] = pair();
  a.on("Plan", (x) => withSticky(x, "s")); b.take(a.file);
  b.save((all) => all.filter((x) => x.name !== "Trip")); b.on("Plan", (x) => ({ ...x, name: "Exam week", stickies: [] })); b.on("Story", (x) => ({ ...x, tags: "logic" }));
  a.take(b.file);
  assert.deepEqual([a.names, textsOf(a.get("Exam week")), a.get("Story")!.tags, a.file], [["Exam week", "Story"], [], "logic", b.file]); // and nothing is written for it
});
test("what both changed before they met is brought together", () => {
  const [a, b] = pair();
  a.on("Plan", (x) => withSticky(x, "a")); a.on("Trip", (x) => ({ ...x, tags: "here" })); a.save((all) => [...all, { ...board({ name: "Untitled board 1" }), id: "1" }]);
  b.on("Plan", (x) => withSticky(x, "b")); b.save((all) => all.filter((x) => x.name !== "Trip" && x.name !== "Story")); b.save((all) => [...all, { ...board({ name: "Untitled board 1", tags: "b" }), id: "2" }]);
  a.take(b.file); b.take(a.file);
  assert.deepEqual(a.known.boards.map((x) => x.name).sort(), ["Plan", "Trip", "Untitled board 1", "Untitled board 2"], "Trip was changed here, so it stays; Story was not");
  assert.deepEqual([textsOf(a.get("Plan")), a.get("Untitled board 1")!.tags], [["a", "b"], "b"]);
  assert.ok(same(a.known.boards, b.known.boards));
});
test("a board deleted here does not come back with a file that still has it, unless it was changed there since", () => {
  const [a, b] = pair();
  a.save((all) => all.filter((x) => x.name === "Plan")); b.on("Plan", (x) => withSticky(x, "b")); b.on("Story", (x) => ({ ...x, tags: "logic" }));
  a.take(b.file); assert.deepEqual(a.names, ["Plan", "Story"]);
});
test("after a restart a board that both changed stays twice, and one that only one of them changed does not", () => {
  const [a, b] = pair();
  a.on("Plan", (x) => withSticky(x, "a")); a.on("Trip", (x) => withSticky(x, "a")); a.restart(); b.on("Plan", (x) => withSticky(x, "b")); b.on("Story", (x) => withSticky(x, "b"));
  a.take(b.file); b.take(a.file);
  assert.deepEqual(b.known.boards.map((x) => [x.name, textsOf(x)]), [["Plan", ["b"]], ["Plan 1", ["a"]], ["Trip", ["a"]], ["Story", ["b"]]]);
});
test("a computer that still runs a version without notes loses nothing, and takes nothing away", () => {
  // It drops id and note from a board it changes, and keeps everything else as it read it.
  const older = (file: string, change: (all: SavedBoard[]) => SavedBoard[]) => { const d = JSON.parse(file); return JSON.stringify({ ...d, boards: change(d.boards) }); };
  const touched = ({ id: _, at: __, ...b }: SavedBoard, tags: string) => ({ ...b, tags }), made = (all: SavedBoard[]) => [...all, board({ name: "Made there" })];
  let [a] = pair(); a.take(older(a.file, made)); assert.deepEqual(a.names, ["Plan", "Trip", "Story", "Made there"], "before anything was saved here");
  [a] = pair(); a.save((all) => [...all, { ...board({ name: "Made here" }), id: "1" }]);
  for (const restart of [false, true]) {
    if (restart) a.restart();
    a.take(older(a.file, (all) => made(all.filter((b) => b.name !== "Trip" && b.name !== "Made there").map((b) => (b.name === "Made here" ? touched(b, `${restart}`) : b)))));
    assert.deepEqual([a.names, a.get("Made here")!.tags], [["Plan", "Story", "Made here", "Made there"], `${restart}`]);
  }
  assert.ok(JSON.parse(a.file).boards.every((b: SavedBoard) => b.id && b.at), "what it dropped is noted again");
  const file = a.file; a.on("Plan", (b) => ({ ...b, tags: "here" })); // it has not seen this, and still has something to say
  const theirs = older(file, (all) => all.map((b) => (b.name === "Story" ? touched(b, "there") : b))); assert.ok(!isOlder(readBoards(JSON.parse(theirs)), a.known));
  a.take(theirs); assert.deepEqual([a.names.length, a.get("Plan")!.tags, a.get("Story")!.tags], [4, "here", "there"]);
});
test("a computer that starts without boards takes none away", () => {
  const [a] = pair(), fresh = new Computer({});
  a.on("Plan", (x) => withSticky(x, "s")); fresh.save(() => [{ ...board({ name: "First" }), id: "f" }]);
  a.take(fresh.file); assert.deepEqual(a.names, ["First", "Plan", "Trip", "Story"]);
});
test("of two texts of a sticky note the one written later stays", () => {
  const was = withSticky(board(), "s", "one", 1), early = withSticky(board(), "s", "early", 2), late = withSticky(board(), "s", "late", 3);
  assert.deepEqual([textsOf(mergeBoard(was, late, early)), textsOf(mergeBoard(was, early, late))], [["late"], ["late"]]);
});
test("a link type with the name of something every object has is merged like any other", () => {
  const was = board({ hidden: ["constructor", "related"] });
  assert.deepEqual(mergeBoard(was, { ...was, hidden: ["constructor", "related", "uses"] }, { ...was, hidden: ["related", "toString"] }).hidden, ["related", "toString", "uses"]);
});
test("random days on two computers: both end alike, and nothing is lost or comes back", () => {
  let seed = 7; const r = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let day = 0; day < 300; day++) {
    const all = pair(day % 2 ? old : {}), restarts = day % 3 === 0, added = new Map<string, string>(), gone = new Set<string>(), dropped = new Set<string>(); // notes, and boards, that somebody deleted
    let server = all[0].file, n = 0; const last = all.map((c) => c.file);
    // As Obsidian's own sync does it: where both sides changed, the other one's keys go on top.
    const sync = (i: number) => { const c = all[i]; if (c.file === last[i] ? server === last[i] : server === c.file) { last[i] = server; return false; } if (server === last[i]) server = last[i] = c.file; else { const file = c.file === last[i] ? server : JSON.stringify({ ...JSON.parse(c.file), ...JSON.parse(server) }); last[i] = server; c.take(file); } return true; };
    for (let step = 0; step < 40; step++) {
      const i = r(2), c = all[i], b = c.known.boards[r(c.known.boards.length || 1)], what = r(20);
      if (what < 8) sync(i);
      else if (what === 8 && restarts) c.restart();
      else if (!b || what === 9) c.save((x) => [...x, { ...board({ name: freeName(x, "Untitled board") }), id: `${i}-${++n}` }]);
      else if (what === 10) { dropped.add(b.id!); for (const s of b.stickies ?? []) dropped.add(s.id); c.save((x) => x.filter((y) => y !== b)); }
      else if (what === 11) c.on(b.name, (x) => ({ ...x, name: `Name ${++n}` }));
      else if (what < 15 && b.stickies?.length) { const s = b.stickies[r(b.stickies.length)]; gone.add(s.id); c.on(b.name, (x) => ({ ...x, stickies: x.stickies!.filter((y) => y !== s) })); }
      else { const id = `s${++n}`; added.set(id, b.id!); c.on(b.name, (x) => withSticky(x, id)); }
    }
    for (let round = 0; [0, 1].map(sync).some(Boolean); round++) assert.ok(round < 8, `day ${day}: never at rest`);
    const [a, b] = all, there = new Set(a.known.boards.flatMap(textsOf));
    assert.ok(same(a.known.boards, b.known.boards), `day ${day}: they differ`);
    assert.equal(new Set(a.names.map((x) => x.toLowerCase())).size, a.names.length, `day ${day}: two boards of one name`);
    for (const [s, on] of added) {
      if (!gone.has(s) && !dropped.has(s)) assert.ok(there.has(s), `day ${day}: ${s} is lost`);
      if (gone.has(s) && !dropped.has(on) && !restarts) assert.ok(!there.has(s), `day ${day}: ${s} is back`);
    }
  }
});
