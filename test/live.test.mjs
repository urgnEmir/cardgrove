import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { B, buildBundle, card, lab, pngContrast, sleep, waitFor } from "./lab.mjs";

const THEMES = ["glass", "codex", "blueprint", "minimal", "native", "grove", "astral", "parchment", "terminal", "corkboard", "brutalist", "neon noir"];
let built;

async function withBoard(name, opts, fn) {
  const c = await lab(name, { bundle: built.file, ...opts });
  try {
    await c.run("await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath('Logic/Flip-flop.md')); app.commands.executeCommandById('cardgrove:show-links'); return 1");
    await c.wait(B + "return document.querySelectorAll('.ct-viewport .ct-card').length >= 6", "Flip-flop board");
    await fn(c);
  } finally { await c.close(); }
}

async function startSticky(x, text) {
  await x.click((await x.spots(1))[0], 2);
  await x.wait("return !!document.querySelector('.ct-sticky textarea')", "sticky textarea");
  await x.type(text);
}

describe("Cardgrove live checks", { concurrency: 4, timeout: 90_000 }, () => {
  before(() => { built = buildBundle(); });
  after(() => { built?.cleanup(); });

  test("board, links, classes, embeds, export and unload", (t) => withBoard("core", {}, async (c) => {
    await t.test("plugin loads without console errors", () => assert.equal(c.errors.length, 0, `console errors: ${JSON.stringify(c.errors)}`));
    await t.test("nothing is written as long as nobody changes anything, also when a new type of link arrives", async () => {
      fs.writeFileSync(path.join(c.vault, "Arrived.md"), "---\nbrand new kind: \"[[Latch]]\"\n---\n"); await c.wait(B + "return plugin.types.includes('brand new kind')", "new link type"); await sleep(300);
      const wrote = fs.existsSync(c.dataFile); fs.rmSync(path.join(c.vault, "Arrived.md")); await c.wait(B + "return !plugin.types.includes('brand new kind')", "type gone"); assert.ok(!wrote, "expected no data.json");
    });
    await t.test("board of Flip-flop shows the right groups", async () => {
      const groups = await c.run("return [...document.querySelectorAll('.ct-group')].map(g => g.dataset.group.split('|')[1]).sort()");
      assert.deepEqual(groups, ["in:prerequisite", "out:link", "out:parent", "out:prerequisite", "out:related"], `unexpected groups: ${JSON.stringify(groups)}`);
    });
    await t.test("dragging the dot writes one property and Ctrl+Z restores byte for byte", async () => {
      const before = c.read("Logic/Setup time.md");
      assert.ok(!before.startsWith("---"), `expected Setup time without frontmatter, got ${JSON.stringify(before.slice(0, 40))}`);
      await c.run(B + "board.fit(); return 1");
      await c.drag(await c.at(card("Logic/Setup time.md") + " .ct-handle"), card("Logic/Latch.md"));
      const items = await c.wait("const l=[...document.querySelectorAll('.menu .menu-item-title')].map(e=>e.textContent); return l.length?l:null", "link menu");
      assert.ok(items.includes("prerequisite"), `expected 'prerequisite' in menu, got ${JSON.stringify(items)}`);
      await c.click(await c.at(".menu .menu-item-title", items.indexOf("prerequisite")));
      const written = await waitFor(() => { const s = c.read("Logic/Setup time.md"); return s !== before ? s : null; }, "Setup time written");
      const fm = written.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "", keys = fm.split("\n").filter((l) => /^[a-zA-Z0-9_-]+:/.test(l)).map((l) => l.split(":")[0]);
      assert.deepEqual(keys, ["prerequisite"], `expected one property, got ${JSON.stringify(keys)} in ${JSON.stringify(written)}`);
      assert.ok(fm.includes("[[Latch]]"), `expected [[Latch]] in frontmatter, got ${JSON.stringify(fm)}`);
      // Wait for addLink to push the undo step, then click the board so Obsidian returns keymap focus from the closed menu.
      await c.wait(B + "return !!plugin.history.nextUndo && !document.querySelector('.menu')", "undo ready");
      await c.click((await c.spots(1))[0] ?? await c.at(".ct-viewport"));
      await c.key("z", 2);
      const restored = await waitFor(() => { const s = c.read("Logic/Setup time.md"); return s === before ? s : null; }, "Ctrl+Z restore", 3000).catch(() => c.read("Logic/Setup time.md"));
      assert.equal(restored, before, `expected exact restore after Ctrl+Z, got ${JSON.stringify(restored)}`);
    });
    await t.test("moving a card saves Untitled board 1 by itself", async () => {
      const p = await c.at(card("Logic/Register.md") + " .ct-title");
      await c.drag(p, { x: p.x + 70, y: p.y + 70 });
      const saved = await waitFor(() => { try { return c.data().boards?.find((b) => b.name === "Untitled board 1"); } catch { return null; } }, "Untitled board 1", 4000);
      const keys = Object.keys(saved.positions ?? {});
      assert.ok(keys.some((k) => k.includes("Logic/Register.md")), `expected Register position in Untitled board 1, got ${JSON.stringify(keys)}`);
    });
    await t.test("Ctrl+Z puts the moved card back, Ctrl+Shift+Z moves it again", async () => {
      const moved = () => { try { return Object.keys(c.data().boards[0].positions).length; } catch { return -1; } }; // the file can be half written
      const press = async (mods, want, label) => { await c.run(B + "board.contentEl.focus(); return 1"); await c.key("z", mods); return waitFor(() => moved() === want, label, 2000).then(() => true, () => false); };
      assert.deepEqual([await waitFor(() => moved() === 1, "the move in data.json"), await press(2, 0, "undo"), await press(10, 1, "redo")], [true, true, true], `positions now: ${JSON.stringify(c.data().boards[0].positions)}`);
    });
    await t.test("double-click keeps a pinned Markdown tab and reuses an unpinned one", async () => {
      const mdTabs = () => c.wait("const ls=app.workspace.getLeavesOfType('markdown').map(l=>({file:l.view.file?.path,pinned:!!l.pinned})); return ls.some(x=>x.file==='Logic/Latch.md')?ls:null", "markdown tabs");
      try {
        await c.run("const ls=app.workspace.getLeavesOfType('markdown'); for(const l of ls.slice(1)) l.detach(); const l=ls[0]??app.workspace.getLeaf('tab'); l.setPinned(false); await l.openFile(app.vault.getFileByPath('Logic/Digital design.md')); return 1");
        await c.run(B + "board.show('Logic/Flip-flop.md','focus'); return 1");
        await c.click(await waitFor(() => c.at(card("Logic/Latch.md") + " .ct-title"), "Latch card"), 2);
        const unpinned = await mdTabs();
        assert.equal(unpinned.length, 1, `expected unpinned Markdown tab reused, got ${JSON.stringify(unpinned)}`);
        await c.wait("const l=app.workspace.getLeavesOfType('markdown')[0]; await l.openFile(app.vault.getFileByPath('Logic/Digital design.md')); return l.view.file?.path==='Logic/Digital design.md' && (l.setPinned(true), true)", "Digital design open and pinned"); // again, while the tab is still busy with Latch
        await c.run(B + "board.show('Logic/Flip-flop.md','focus'); return 1");
        await c.click(await waitFor(() => c.at(card("Logic/Latch.md") + " .ct-title"), "Latch card (pinned)"), 2);
        const tabs = await mdTabs();
        assert.ok(tabs.some((x) => x.pinned && x.file === "Logic/Digital design.md") && tabs.some((x) => !x.pinned && x.file === "Logic/Latch.md"), `expected pinned Digital design kept and Latch in another tab, got ${JSON.stringify(tabs)}`);
      } finally { await c.run("const ls=app.workspace.getLeavesOfType('markdown'); for(const l of ls) l.setPinned(false); for(const l of ls.slice(1)) l.detach(); return 1"); }
    });
    await t.test("double-click leaves a note in the sidebar alone", async () => {
      await c.run("app.workspace.getLeavesOfType('markdown')[0].setPinned(true); await app.workspace.getRightLeaf(false).openFile(app.vault.getFileByPath('Logic/Counter.md')); return 1");
      try {
        await c.run(B + "board.show('Logic/Flip-flop.md','focus'); return 1");
        await c.click(await waitFor(() => c.at(card("Logic/Register.md") + " .ct-title"), "Register card"), 2);
        const tabs = await c.wait("const w=app.workspace, ls=w.getLeavesOfType('markdown').map(l=>(l.view.file?.basename)+(l.getRoot()===w.rightSplit?' in the sidebar':' in the middle')); return ls.some(x=>x.startsWith('Register'))?ls:null", "Register opened");
        assert.ok(tabs.includes("Counter in the sidebar") && tabs.includes("Register in the middle"), `expected Counter to stay in the sidebar, got ${JSON.stringify(tabs)}`);
      } finally { await c.run("const w=app.workspace, ls=w.getLeavesOfType('markdown'); for(const l of ls) l.setPinned(false); for(const l of ls.slice(1)) l.detach(); w.rightSplit.collapse(); return 1"); }
    });
    await t.test("Wanderer class card names no tag and mentions fileClass; Keeper names #keeper", async () => {
      await c.run(B + "board.show('_classes/Wanderer.md','focus'); board.add('_classes/Keeper.md'); return 1");
      const got = await c.wait(B + "const w=document.querySelector('.ct-card[data-path=\"_classes/Wanderer.md\"] .ct-body')?.textContent?.trim()??'', k=document.querySelector('.ct-card[data-path=\"_classes/Keeper.md\"] .ct-body')?.textContent?.trim()??'', members=(plugin.graph.in.get('_classes/Wanderer.md')??[]).map(e=>e.from).sort(); return w&&k?{w,k,members}:null;", "class cards");
      assert.ok(!got.members.includes("Story/Edda Moss.md"), `expected #wanderer note not in Wanderer class, got ${JSON.stringify(got.members)}`);
      assert.ok(got.k.includes("#keeper"), `expected Keeper card to name #keeper, got ${JSON.stringify(got.k)}`);
      assert.ok(!/#[a-z0-9_-]+/i.test(got.w) && got.w.includes("fileClass"), `expected Wanderer card to name no tag and explain fileClass, got ${JSON.stringify(got.w)}`);
    });
    await t.test("blocks in Boards in a note draw cards", async () => {
      await c.run("const l=app.workspace.getLeavesOfType('markdown')[0]??app.workspace.getLeaf('tab'); await l.openFile(app.vault.getFileByPath('Boards in a note.md'),{state:{mode:'preview'}}); app.workspace.setActiveLeaf(l,{focus:true}); return 1");
      await c.wait("return document.querySelectorAll('.markdown-preview-view .ct-embed').length === 2", "two embeds");
      const blocks = [];
      for (const i of [0, 1]) {
        await c.run(`document.querySelectorAll('.markdown-preview-view .ct-embed')[${i}].scrollIntoView(); return 1`);
        blocks.push(await c.wait(`const p=[...document.querySelectorAll('.markdown-preview-view .ct-embed')[${i}].querySelectorAll('.ct-card')].map(e=>e.dataset.path); return p.length>=3?p:null`, `embed ${i}`));
      }
      assert.ok(blocks[0].includes("Logic/Flip-flop.md") && blocks[0].length >= 5, `expected Flip-flop embed cards, got ${JSON.stringify(blocks[0])}`);
      assert.ok(["Logic/Register.md", "Logic/Flip-flop.md", "Logic/Latch.md"].every((p) => blocks[1].includes(p)), `expected Register prerequisite embed cards, got ${JSON.stringify(blocks[1])}`);
    });
    await t.test("PNG export writes a file", async () => {
      await c.run(B + "app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('cardgrove-view')[0],{focus:true}); board.show('Logic/Flip-flop.md','focus'); return 1");
      await c.wait("return document.querySelectorAll('.ct-viewport .ct-card').length >= 6", "Flip-flop cards");
      await c.run("app.commands.executeCommandById('cardgrove:save-picture'); return 1");
      const pngPath = await c.wait("return app.vault.getFiles().find(f => f.extension === 'png')?.path ?? null", "exported PNG", 8000);
      const bytes = fs.readFileSync(path.join(c.vault, pngPath));
      assert.ok(bytes.length > 1000 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), `expected valid PNG at ${pngPath}, got ${bytes.length} bytes`);
    });
    await t.test("turning the plugin off leaves nothing behind", async () => {
      await c.run(B + "board.toggleZen(true); await app.plugins.disablePlugin('cardgrove'); return 1");
      await c.wait("return document.querySelectorAll('.cardgrove-view').length === 0", "plugin unload");
      const left = await c.run("return { plugin:!!app.plugins.plugins.cardgrove, views:document.querySelectorAll('.cardgrove-view,.ct-embed').length, zen:document.body.classList.contains('cardgrove-zen'), ribbon:document.querySelectorAll('[aria-label=\"Open Cardgrove\"]').length, cmds:Object.keys(app.commands.commands).filter(k=>k.startsWith('cardgrove:')), styles:[...document.querySelectorAll('style')].filter(s=>s.textContent.includes('.cardgrove-view')).length }");
      assert.deepEqual(left, { plugin: false, views: 0, zen: false, ribbon: 0, cmds: [], styles: 0 }, `left behind after disable: ${JSON.stringify(left)}`);
    });
  }));

  test("stickies, drawing, external sync, recall, multi-note and Alt+Left", (t) => withBoard("paper", {}, async (c) => {
    await c.run(B + "for(const l of app.workspace.getLeavesOfType('markdown')) l.detach(); board.chooseLegend(false); board.fit(); return 1");
    await t.test("sticky note by double-click with Esc keeps text containing d p h a e", async () => {
      await startSticky(c, "phase head");
      const mid = await c.run("return { text: document.querySelector('.ct-sticky textarea')?.value ?? null, drawing: !!document.querySelector('.cardgrove-view.is-drawing') }");
      assert.deepEqual(mid, { text: "phase head", drawing: false }, `expected d/p/h/a/e typed without drawing, got ${JSON.stringify(mid)}`);
      await c.key("Escape");
      const ts = await c.wait(B + "const t=board.stickies.list.map(s=>s.text); return !document.querySelector('.ct-sticky textarea')&&t.includes('phase head')?t:null", "sticky kept on Esc");
      assert.ok(ts.includes("phase head"), `expected 'phase head' sticky, got ${JSON.stringify(ts)}`);
    });
    await t.test("Ctrl+Enter saves a sticky note and closes the field", async () => {
      await startSticky(c, "ctrl enter note");
      await c.key("Enter", 2);
      const res = await c.wait(B + "const open=!!document.querySelector('.ct-sticky textarea'), ts=board.stickies.list.map(s=>s.text); return !open&&ts.includes('ctrl enter note')?{open,ts}:null", "Ctrl+Enter save", 600)
        .catch(() => c.run(B + "return { open: !!document.querySelector('.ct-sticky textarea'), ts: board.stickies.list.map(s=>s.text) }"));
      try { assert.ok(!res.open && res.ts.includes("ctrl enter note"), `expected Ctrl+Enter to save and close sticky, got ${JSON.stringify(res)}`); }
      finally { await c.run("const a=document.querySelector('.ct-sticky textarea'); if(a){a.value=''; a.blur();} return 1"); await c.wait("return !document.querySelector('.ct-sticky textarea')", "sticky cleanup"); }
    });
    await t.test("ticking a checkbox on a sticky updates its text", async () => {
      await startSticky(c, "- [ ] check timing"); await c.key("Escape");
      await c.click(await waitFor(() => c.at(".ct-sticky input.task-list-item-checkbox"), "sticky checkbox"));
      const got = await c.wait(B + "const s=board.stickies.list.find(x=>x.text.includes('check timing')); return s?.text.includes('[x]')?s.text:null", "ticked checkbox");
      assert.equal(got, "- [x] check timing", `expected ticked task text, got ${JSON.stringify(got)}`);
    });
    await t.test("arrow from a sticky note to a card stays attached", async () => {
      const sPos = await c.at(".ct-sticky");
      await c.ev("mouseMoved", sPos, { button: "none" });
      await c.drag(await waitFor(() => c.at(".ct-sticky .ct-sticky-dot.is-right"), "sticky dot"), card("Logic/Flip-flop.md"));
      const first = await c.wait(B + "const a=board.drawings.list.find(d=>d.tool==='arrow'), d=document.querySelector('.ct-ink .ct-arrow path')?.getAttribute('d'); return a&&d?{from:a.from.on,to:a.to.on,d}:null", "attached arrow");
      assert.ok(first.from?.startsWith("sticky|") && first.to?.startsWith("card|"), `expected sticky->card arrow, got ${JSON.stringify(first)}`);
      await c.drag(sPos, { x: sPos.x + 60, y: sPos.y + 40 });
      const after = await c.wait(B + `const a=board.drawings.list.find(d=>d.tool==='arrow'), d=document.querySelector('.ct-ink .ct-arrow path')?.getAttribute('d'); return d&&d!==${JSON.stringify(first.d)}?{from:a?.from.on,to:a?.to.on,d}:null`, "arrow followed sticky");
      assert.deepEqual([after.from, after.to], [first.from, first.to], `expected arrow to stay attached, before=${JSON.stringify(first)}, after=${JSON.stringify(after)}`);
    });
    await t.test("sticky group moves as one", async () => {
      for (const i of [0, 1]) { const r = await c.at(".ct-sticky", i); await c.click({ x: r.x, y: r.t + r.h - 14 }, 1, { modifiers: 8 }); }
      await c.wait(B + "return board.stickies.selected.size === 2", "two stickies selected");
      const idx = await c.wait("const i=[...document.querySelectorAll('.ct-bulk:not(.is-hidden) button')].map(b=>b.textContent).indexOf('Group'); return i>=0?i:null", "Group button");
      await c.click(await c.at(".ct-bulk:not(.is-hidden) button", idx));
      await c.wait("return !!document.querySelector('.ct-sgroup-input')", "group input");
      await c.type("review"); await c.key("Enter");
      await c.wait("return document.querySelector('.ct-sgroup .ct-sgroup-name')?.textContent === 'review'", "sticky group");
      await c.run(B + "const t=document.querySelector('.ct-sgroup .ct-sgroup-name'), r=t.getBoundingClientRect(), v=board.viewport.getBoundingClientRect(); if(!document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest('.ct-sgroup')) board.panBy(v.left+v.width/2-r.left,v.top+v.height/2-r.top); return 1");
      const readGroup = B + "const g=board.stickies.groups.find(x=>x.name==='review'); return board.stickies.members(g.id).map(s=>[s.id,s.x,s.y])";
      const before = await c.run(readGroup);
      assert.equal(before.length, 2, `expected 2 stickies in group 'review', got ${before.length}`);
      const tab = await c.at(".ct-sgroup .ct-sgroup-name");
      await c.drag(tab, { x: tab.x + 60, y: tab.y + 40 });
      const after = await c.wait(`const n=(()=>{${readGroup}})(); return JSON.stringify(n)!==${JSON.stringify(JSON.stringify(before))}?n:null`, "sticky group drag");
      const deltas = after.map(([id, x, y]) => { const b = before.find((o) => o[0] === id); return `${x - b[1]},${y - b[2]}`; });
      assert.ok(new Set(deltas).size === 1 && deltas[0] !== "0,0", `expected all group stickies to move identically, deltas=${JSON.stringify(deltas)}`);
    });
    await t.test("pen, eraser and Escape in drawing mode", async () => {
      await c.run(B + "board.panBy(6000, 0); board.contentEl.focus(); return 1"); // where nothing is, whatever the checks before left behind
      const q = await c.at(".ct-viewport"); await c.key("d");
      const on = await c.run("return !!document.querySelector('.cardgrove-view.is-drawing')");
      await c.key("p"); await c.drag({ x: q.x - 50, y: q.y }, { x: q.x + 50, y: q.y + 10 });
      const one = await c.wait(B + "return board.drawings.list.filter(d=>d.tool==='pen').length === 1", "pen stroke");
      await c.key("e"); await c.drag({ x: q.x, y: q.y - 35 }, { x: q.x, y: q.y + 45 }, 0, 8);
      const none = await c.wait(B + "return board.drawings.list.filter(d=>d.tool==='pen').length === 0", "erased stroke");
      await c.key("Escape");
      const stillOn = await c.run(B + "board.fit(); return !!document.querySelector('.cardgrove-view.is-drawing')");
      assert.ok(on && one && none && !stillOn, `expected pen->erase->Esc cycle, got ${JSON.stringify({ on, one, none, stillOn })}`);
    });
    await t.test("external data.json edit reloads new board and sticky text and survives save", async () => {
      const disk = await waitFor(() => { try { const d = c.data(); return d.boards?.[0]?.stickies?.length ? d : null; } catch { return null; } }, "saved data.json");
      disk.boards[0].stickies[0].text = "synced from disk";
      disk.boards.push({ name: "Synced board", mode: "focus", notes: ["Logic/Latch.md"], folder: "", expanded: [], hidden: [], tags: "", extra: [] });
      fs.writeFileSync(c.dataFile, JSON.stringify(disk, null, 2));
      const seen = await c.wait(B + "const hasBoard=plugin.conf.boards.some(b=>b.name==='Synced board'), hasText=[...document.querySelectorAll('.ct-sticky')].some(e=>e.textContent.includes('synced from disk')); return hasBoard&&hasText?{hasBoard,hasText}:null;", "external data.json reload", 2000)
        .catch(() => c.run(B + "return { hasBoard: plugin.conf.boards.some(b=>b.name==='Synced board'), hasText: [...document.querySelectorAll('.ct-sticky')].some(e=>e.textContent.includes('synced from disk')) }"));
      await c.run(B + "await plugin.save(); return 1"); await sleep(150);
      const afterSave = c.data(), fileHasBoard = afterSave.boards.some((b) => b.name === "Synced board"), fileHasText = afterSave.boards.some((b) => b.stickies?.some((s) => s.text === "synced from disk"));
      assert.ok(seen.hasBoard && seen.hasText && fileHasBoard && fileHasText, `expected external data.json changes to load and survive save, got ${JSON.stringify({ ...seen, fileHasBoard, fileHasText })}`);
    });
    await t.test("a sync while a sticky note is being typed loses neither", async () => {
      await c.run("document.querySelector('.ct-sticky').dispatchEvent(new MouseEvent('dblclick',{bubbles:true})); return 1");
      await c.wait("return !!document.querySelector('.ct-sticky textarea')", "sticky open for typing");
      await c.run("const a=document.querySelector('.ct-sticky textarea'); a.setSelectionRange(a.value.length,a.value.length); return 1"); await c.type(" and typed here");
      const disk = c.data(); disk.boards.push({ name: "Arrived while typing", mode: "focus", notes: ["Logic/Counter.md"], folder: "", expanded: [], hidden: [], tags: "", extra: [] });
      fs.writeFileSync(c.dataFile, JSON.stringify(disk, null, 2));
      await c.wait(B + "return plugin.conf.boards.some(b=>b.name==='Arrived while typing')", "new board");
      assert.ok(await c.run("return document.activeElement?.matches('.ct-sticky textarea')"), "expected to be able to go on typing"); await c.key("Escape");
      const both = () => { try { const d = c.data(); return { board: d.boards.some((b) => b.name === "Arrived while typing"), text: d.boards.some((b) => b.stickies?.some((s) => s.text.endsWith("and typed here"))) }; } catch { return {}; } };
      for (let i = 0; i < 40 && !(both().board && both().text); i++) await sleep(50);
      assert.deepEqual(both(), { board: true, text: true }, `expected the new board and the typed text in the file, got ${JSON.stringify(both())}`);
    });
    await t.test("recall mode with arrows, Space, 1 and 2", async () => {
      await c.run(B + "board.show('Logic/Flip-flop.md','focus'); app.commands.executeCommandById('cardgrove:recall'); return 1");
      await c.wait("return !!document.querySelector('.ct-recall:not(.is-hidden)') && document.querySelectorAll('.ct-closed').length >= 5", "recall mode");
      await c.run(B + "board.contentEl.focus(); return 1"); await c.key("ArrowRight");
      const p1 = await c.wait("return document.activeElement?.closest('.ct-card')?.dataset.path ?? null", "first recall card");
      await c.key(" "); await c.wait(`return !!document.querySelector(${JSON.stringify(card(p1) + " .ct-marks")})`, "first reveal");
      await c.key("1"); await c.wait(`return document.querySelector(${JSON.stringify(card(p1))})?.classList.contains('is-missed')`, "first missed");
      await c.key("ArrowRight");
      let p2 = await c.run("return document.activeElement?.closest('.ct-card')?.dataset.path ?? null");
      if (p2 === p1) { await c.key("ArrowLeft"); p2 = await c.run("return document.activeElement?.closest('.ct-card')?.dataset.path ?? null"); }
      assert.notEqual(p2, p1, `expected arrow key to move focus from ${p1}, stayed on ${p2}`);
      await c.key(" "); await c.wait(`return !!document.querySelector(${JSON.stringify(card(p2) + " .ct-marks")})`, "second reveal");
      await c.key("2"); await c.wait(`return document.querySelector(${JSON.stringify(card(p2))})?.classList.contains('is-known')`, "second known");
      const summary = await c.run("return document.querySelector('.ct-recall .ct-bulk-count')?.textContent");
      assert.match(summary ?? "", /^1 of \d+ known, 1 missed$/, `expected '1 of N known, 1 missed', got ${JSON.stringify(summary)}`);
      await c.run(B + "board.toggleRecall(); return 1");
    });
    await t.test("two main notes with in common marked", async () => {
      await c.run(B + "board.show('Logic/Flip-flop.md','focus'); board.add('Logic/Counter.md'); return 1");
      await c.click(await waitFor(() => c.at('button[aria-label*="in common"]'), "in common button"));
      const shared = await c.wait("return document.querySelector('.ct-world.has-shared') ? [...document.querySelectorAll('.ct-card.is-shared')].map(e=>e.dataset.path) : null", "shared cards");
      assert.ok(shared.includes("Logic/Sequential circuits.md"), `expected Sequential circuits marked in common, got ${JSON.stringify(shared)}`);
    });
    await t.test("an added note does not cover what is there", async () => {
      await c.run(B + "board.show('Logic/Flip-flop.md','focus'); board.fit(); return 1");
      const p = await waitFor(() => c.at(card("Logic/Setup time.md") + " .ct-title"), "Setup time card");
      await c.drag(p, { x: p.x + 25, y: p.y + 120 });
      await c.run(B + "board.add('Logic/Latch.md'); return 1");
      const check = await c.wait(B + "const by={}; for(const pc of board.pieces.values()) (by[pc.key.split('|')[0]]??=[]).push(pc.rect); const v=Object.values(by); if(v.length<2) return null; const [a,b]=v; return { stars:Object.keys(by), hits:a.flatMap(r=>b.filter(q=>r.x<q.x+q.w&&q.x<r.x+r.w&&r.y<q.y+q.h&&q.y<r.y+r.h)).length };", "two stars");
      assert.deepEqual([check.stars.length, check.hits], [2, 0], `expected 2 non-overlapping stars, got ${JSON.stringify(check)}`);
    });
    await t.test("Alt+Left reaches Markdown editor, steps board history, and is left alone in sticky", async () => {
      await c.run(B + "board.show('Logic/Flip-flop.md','focus'); board.show('Logic/Latch.md','focus'); board.contentEl.focus(); return 1");
      await c.key("ArrowLeft", 1); const afterBack = await c.run(B + "return board.center");
      await c.key("ArrowRight", 1); const afterFwd = await c.run(B + "return board.center");
      await c.run(B + "board.stickies.add(); return 1");
      await c.wait("return !!document.querySelector('.ct-sticky textarea')", "sticky for Alt+Left");
      await c.type("hello");
      await c.run("window.sGot=[]; document.querySelector('.ct-sticky textarea').addEventListener('keydown', e => window.sGot.push(e.key+(e.altKey?'+alt':'')+(e.defaultPrevented?'!':''))); return 1");
      await c.key("ArrowLeft", 1); await c.key("ArrowRight", 1);
      const sticky = await c.run(B + "return { center: board.center, open: !!document.querySelector('.ct-sticky textarea'), got: window.sGot }");
      await c.run("const a=document.querySelector('.ct-sticky textarea'); if(a){a.value=''; a.blur();} return 1");
      // Open Latch (already the board's center) so file-open does not replace the board's history.
      await c.run(B + "board.show('Logic/Flip-flop.md','focus'); board.show('Logic/Latch.md','focus'); const l=app.workspace.getLeaf('split','vertical'); await l.openFile(app.vault.getFileByPath('Logic/Latch.md'),{state:{mode:'source'}}); app.workspace.setActiveLeaf(l,{focus:true}); l.view.editor.focus(); window.eGot=[]; (l.view.editor.cm?.contentDOM??document.querySelector('.cm-content')).addEventListener('keydown',e=>window.eGot.push(e.key+(e.altKey?'+alt':'')),true); return 1");
      await c.key("ArrowLeft", 1);
      const editor = await c.run(B + "return { got: window.eGot, boardCenter: board.center }");
      assert.ok(afterBack === "Logic/Flip-flop.md" && afterFwd === "Logic/Latch.md" && sticky.open && sticky.center === "Logic/Latch.md" && sticky.got.includes("ArrowLeft+alt") && sticky.got.includes("ArrowRight+alt") && editor.got.includes("ArrowLeft+alt") && editor.boardCenter === "Logic/Latch.md", `Alt+Left/Right check failed: ${JSON.stringify({ afterBack, afterFwd, sticky, editor })}`);
    });
  }));

  test("one board in two places: tabs, windows and computers", (t) => withBoard("places", {}, async (c) => {
    const S = (id, text, x) => ({ id, x, y: -700, w: 260, h: 190, text, color: "yellow" });
    const board = (name, more = {}) => ({ id: name, name, mode: "focus", notes: ["Logic/Flip-flop.md"], folder: "", expanded: [], hidden: [], tags: "", extra: [], positions: {}, stickies: [], stickyGroups: [], drawings: [], ...more });
    // Writes data.json as another computer does, which has seen this one's file `d`.
    const send = (change, d = c.data()) => { const was = d.boards.map((b) => JSON.stringify(b)), now = Date.now(); change(d); for (const b of d.boards) if (!was.includes(JSON.stringify(b))) b.at = ["there", now]; d.seen = { ...d.seen, there: now }; fs.writeFileSync(c.dataFile, JSON.stringify(d)); };
    const texts = (d = c.data()) => Object.fromEntries(d.boards.map((b) => [b.name, (b.stickies ?? []).map((s) => s.text).sort()]));
    // Starts over with these saved boards, the first of them open in one tab.
    const begin = async (...boards) => {
      await c.run(B + `app.workspace.getLeavesOfType('cardgrove-view').slice(1).forEach(l=>l.detach()); plugin.conf.boards=${JSON.stringify(boards)}; plugin.history.clear(); await plugin.save(); board.openBoard(plugin.conf.boards[0]); return 1`);
      await c.wait(B + `return board.look?.name===${JSON.stringify(boards[0].name)} && document.querySelectorAll('.ct-viewport .ct-card').length>=5`, "board open"); await sleep(450); // until nothing waits to be saved
    };
    const write = async (sel, text) => {
      await c.run(`document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new MouseEvent('dblclick',{bubbles:true})); return 1`);
      await c.wait("return !!document.querySelector('.ct-sticky textarea')", "sticky open"); await c.run("const a=document.querySelector('.ct-sticky textarea'); a.setSelectionRange(a.value.length,a.value.length); return 1"); await c.type(text);
    };
    const settled = (ok, label) => waitFor(() => { try { return ok(c.data()); } catch { return false; } }, label, 2500).catch(() => {});

    await t.test("a board made here and one of the same name from another computer both stay", async () => {
      await begin(board("Other")); await c.run(B + "board.show('Logic/Counter.md','focus'); return 1"); await c.wait("return document.querySelectorAll('.ct-viewport .ct-card').length>=3", "unsaved board");
      await c.run(B + "board.stickies.add(); return 1"); await c.wait("return !!document.querySelector('.ct-sticky textarea')", "sticky open"); await c.type("made here");
      send((d) => d.boards.push(board("Untitled board 1", { notes: ["Logic/Register.md"], stickies: [S("r1", "made there", 0)] }))); await c.wait(B + "return plugin.conf.boards.length===2", "board from there"); await c.key("Escape");
      await settled((d) => JSON.stringify(texts(d)).includes("made here") && JSON.stringify(texts(d)).includes("made there"), "both boards");
      const all = Object.values(texts()).flat(); assert.ok(all.includes("made here") && all.includes("made there"), `expected both boards in the file, got ${JSON.stringify(texts())}`);
    });
    await t.test("another computer changes one sticky note while another one on that board is being typed", async () => {
      await begin(board("Shared", { stickies: [S("s1", "one", -500), S("s2", "two", 0)] })); await write('.ct-sticky[data-sticky="s2"]', " typed here");
      send((d) => { d.boards[0].stickies[0].text = "one changed there"; d.boards[0].hidden = ["related"]; });
      await settled((d) => texts(d).Shared.includes("two typed here"), "typed text");
      assert.deepEqual([texts().Shared, c.data().boards[0].hidden], [["one changed there", "two typed here"], ["related"]], `got ${JSON.stringify(c.data().boards[0])}`);
      const shown = await c.run("return [...document.querySelectorAll('.ct-sticky')].map(e=>e.textContent.trim()).sort()"); assert.ok(shown.some((x) => x.startsWith("one changed there")) && shown.some((x) => x.startsWith("two typed here")), `on screen: ${JSON.stringify(shown)}`);
    });
    await t.test("Ctrl+Z does not take away what another computer changed since", async () => {
      await begin(board("Shared", { stickies: [S("s1", "one", -500)] })); await write('.ct-sticky[data-sticky="s1"]', " mine"); await c.key("Escape"); await settled((d) => texts(d).Shared.includes("one mine"), "own change");
      send((d) => { d.boards[0].stickies[0].text = "theirs"; d.boards[0].stickies.push(S("s2", "added there", 0)); });
      await c.wait(B + "return plugin.conf.boards[0].stickies.length===2", "change from there"); await sleep(150);
      await c.run(B + "app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('cardgrove-view')[0],{focus:true}); board.contentEl.focus(); return 1"); await c.key("z", 2); await sleep(400);
      assert.deepEqual(texts().Shared, ["added there", "theirs"], `got ${JSON.stringify(texts())}`);
    });
    await t.test("two tabs on one board: a sticky note typed in one, a filter changed in the other", async () => {
      await begin(board("Shared", { stickies: [S("s1", "one", -500)] }));
      await c.run(B + "const l=app.workspace.getLeaf('split','vertical'); await l.setViewState({type:'cardgrove-view',active:true}); l.view.board.openBoard(plugin.conf.boards[0]); return 1"); await sleep(500);
      const two = "const [b1,b2]=app.workspace.getLeavesOfType('cardgrove-view').map(l=>l.view.board), plugin=app.plugins.plugins.cardgrove;";
      await c.run(two + "const s=b2.stickies.list[0]; b2.stickies.el(s.id).dispatchEvent(new MouseEvent('dblclick',{bubbles:true})); await new Promise(r=>setTimeout(r,80)); b2.contentEl.querySelector('.ct-sticky textarea').value='typed in the second tab'; b1.look.hidden=['related']; b1.saveState(); return 1"); await sleep(800);
      await c.run(two + "b2.settle(); return 1"); await sleep(600);
      const got = await c.run(two + "const r=(x)=>[x.hidden, x.stickies.map(s=>s.text)]; return {saved:r(plugin.conf.boards[0]), first:r(b1.look), second:r(b2.look)}"), want = [["related"], ["typed in the second tab"]];
      await c.run("app.workspace.getLeavesOfType('cardgrove-view')[1].detach(); return 1"); assert.deepEqual(got, { saved: want, first: want, second: want });
    });
    await t.test("a tag filter that is being typed survives a sync", async () => {
      await begin(board("Shared"), board("Other")); await c.run(B + "board.chooseLegend(true); const i=document.querySelector('.ct-tags'); i.focus(); return 1"); await c.type("exam");
      send((d) => { d.boards[1].tags = "logic"; }); await c.run(B + "await plugin.onExternalSettingsChange(); return 1"); await sleep(900); // at once, before the typed filter is applied
      assert.deepEqual([c.data().boards.map((b) => b.tags), await c.run(B + "return board.look.tags")], [["exam", "logic"], "exam"]);
      await c.run(B + "board.chooseLegend(false); return 1");
    });
    const sticky = (id, text) => c.run(B + `board.stickies.store([...board.stickies.list, ${JSON.stringify(S(id, text, 300))}]); return 1`), names = () => c.data().boards.map((b) => b.name);
    await t.test("what both changed before they met is brought together", async () => {
      await begin(board("Shared"), board("Other")); const before = c.data(); await sticky("h1", "saved here"); await sleep(300);
      send((d) => { d.boards[0].stickies.push(S("t1", "saved there", -500)); d.boards[1].tags = "logic"; }, before); await settled((d) => texts(d).Shared.length === 2, "both"); await sleep(200);
      assert.deepEqual([texts().Shared, c.data().boards[1].tags, await c.run("return document.querySelectorAll('.ct-sticky').length")], [["saved here", "saved there"], "logic", 2]);
    });
    await t.test("a save in the moment the other computer's file arrives does not wipe it out", async () => {
      for (const wait of [0, 20, 40]) {
        await begin(board("Shared"), board("Other")); send((d) => { d.boards[0].stickies.push(S("t1", "saved there", -500)); d.boards[1].tags = "logic"; }); await sleep(wait); await sticky("h1", "saved here"); await sleep(500);
        assert.deepEqual([texts().Shared, c.data().boards[1].tags], [["saved here", "saved there"], "logic"], `after ${wait} ms`);
      }
    });
    await t.test("a file that comes in two halves is read when it is whole", async () => {
      await begin(board("Shared")); const d = c.data(), now = Date.now(); d.boards[0].stickies.push(S("t1", "saved there", -500)); d.boards[0].at = ["there", now]; d.seen = { ...d.seen, there: now };
      const all = JSON.stringify(d), fd = fs.openSync(c.dataFile, "w"), put = (part) => { fs.writeSync(fd, part); fs.futimesSync(fd, now / 1000, now / 1000); }; put(all.slice(0, 200)); await sleep(150); put(all.slice(200)); fs.closeSync(fd);
      await c.wait(B + "return plugin.conf.boards[0].stickies.length===1", "the whole file", 1500); await sticky("h1", "saved here"); await sleep(300); assert.deepEqual(texts().Shared, ["saved here", "saved there"]);
    });
    await t.test("a board deleted there is gone here, unless it was changed here since", async () => {
      await begin(board("Changed here"), board("Not changed")); const before = c.data(); await sticky("h1", "saved here"); await sleep(300);
      send((d) => { d.boards = []; }, before); await sleep(400); assert.deepEqual(names(), ["Changed here"]);
      send((d) => { d.boards = []; }); await sleep(400); assert.deepEqual([names(), await c.run(B + "return plugin.conf.boards.length")], [[], 0]);
    });
    await t.test("a board renamed there keeps its tab, and is not there twice", async () => {
      await begin(board("Shared"), board("Other")); send((d) => { d.boards[0].name = "Exam week"; }); await c.wait(B + "return board.look?.name==='Exam week'", "new name in the tab");
      await sticky("h1", "saved here"); await sleep(300); assert.deepEqual(texts(), { "Exam week": ["saved here"], Other: [] });
    });
    await t.test("a change that comes while the list of boards is open is not undone by a new name", async () => {
      await begin(board("Shared")); await c.run(B + "board.openBoards(); [...document.querySelectorAll('.ct-boards .clickable-icon')].find(e=>e.getAttribute('aria-label')?.includes('Change name')).click(); return 1");
      send((d) => { d.boards[0].stickies.push(S("t1", "saved there", -500)); }); await c.wait(B + "return plugin.conf.boards[0].stickies.length===1", "change from there");
      await c.run("const i=[...document.querySelectorAll('.ct-boards input[aria-label=\"Board name\"]')].at(-1); i.value='Exam week'; i.dispatchEvent(new Event('input')); [...i.closest('.setting-item').querySelectorAll('button')].find(b=>b.textContent==='Done').click(); return 1"); await sleep(300); await c.key("Escape");
      assert.deepEqual(texts(), { "Exam week": ["saved there"] });
    });
    await t.test("an older version that is put back is offered, not used", async () => {
      await begin(board("Shared", { stickies: [S("s1", "first", -500)] })); const before = c.data(); await sticky("h1", "second"); await sleep(300); await c.run("document.querySelectorAll('.notice').forEach(n=>n.remove()); return 1");
      const later = Date.now() / 1000 + 3; fs.writeFileSync(c.dataFile, JSON.stringify(before)); fs.utimesSync(c.dataFile, later, later); await sleep(500); assert.deepEqual(texts().Shared, ["first", "second"]);
      const at = await c.at(".notice button"); assert.ok(at, "expected an offer to use it"); await c.click(at); await sleep(400);
      assert.deepEqual([texts().Shared, await c.run("return [...document.querySelectorAll('.ct-sticky-text')].map(e=>e.textContent.trim())")], [["first"], ["first"]]);
    });
    await t.test("a data.json of another kind is not taken over", async () => {
      await begin(board("Shared")); c.errors.length = 0;
      for (const odd of ['{"boards":null}', "[1,2]", '"text"']) { fs.writeFileSync(c.dataFile, odd); await sleep(450); }
      assert.deepEqual([c.errors, await c.run(B + "return [plugin.conf.boards.map(b=>b.name), Object.keys(plugin.conf).filter(k=>/^\\d/.test(k))]")], [[], [["Shared"], []]]);
      await c.run(B + "await plugin.save(); return 1");
    });
    await t.test("a redraw while a link is drawn keeps its line, and leaving the board ends it", async () => {
      await begin(board("Shared")); await c.run(B + "board.show('Logic/Flip-flop.md','focus'); board.fit(); return 1"); await sleep(200);
      const from = await c.at(card("Logic/Setup time.md") + " .ct-handle"), lines = () => c.run("return document.querySelectorAll('.ct-drag-line').length");
      await c.ev("mouseMoved", from, { button: "none" }); await c.ev("mousePressed", from, { buttons: 1 }); for (let i = 1; i < 6; i++) await c.ev("mouseMoved", { x: from.x - i * 12, y: from.y + i * 5 }, { buttons: 1 });
      await c.run(B + "board.render(false); return 1"); const during = await lines(); await c.run(B + "board.show('Logic/Counter.md','focus'); return 1"); await sleep(250); const after = await lines();
      await c.ev("mouseReleased", await c.at(card("Logic/Counter.md"))); await sleep(200); const menus = await c.run("return document.querySelectorAll('.menu').length"); await c.key("Escape");
      assert.deepEqual({ during, after, menus }, { during: 1, after: 0, menus: 0 });
    });
    await t.test("a drag the system cancels does not eat the next click", async () => {
      await begin(board("Shared")); // as with a finger the system takes over: no pointerup follows
      const moved = await c.run(`const el=document.querySelector(${JSON.stringify(card("Logic/Register.md") + " .ct-title")}), r=el.getBoundingClientRect(), ev=(t,x)=>new PointerEvent(t,{bubbles:true,cancelable:true,view:window,buttons:1,clientX:r.left+20+x,clientY:r.top+8,pointerId:7}); el.dispatchEvent(ev('pointerdown',0)); for(const x of [8,16,24]) window.dispatchEvent(ev('pointermove',x)); const on=!!document.querySelector('.is-moving'); window.dispatchEvent(ev('pointercancel',24)); window.clicks=0; window.addEventListener('click',()=>window.clicks++); return on`);
      assert.ok(moved, "expected the drag to have begun"); await c.click(await c.at(".ct-toolbar .ct-status")); await sleep(80);
      assert.equal(await c.run("return window.clicks"), 1);
    });
  }));

  test("saved boards through a normal day", (t) => withBoard("day", {}, async (c) => {
    await c.run(B + "for(const l of app.workspace.getLeavesOfType('markdown')) l.detach(); board.chooseLegend(false); board.fit(); return 1"); await sleep(300);
    const saved = () => c.data().boards, key = "Logic/Flip-flop.md|in:prerequisite|Logic/Register.md", undo = async () => { await c.run(B + "app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('cardgrove-view')[0],{focus:true}); board.contentEl.focus(); return 1"); await c.key("z", 2); await sleep(450); };
    const move = async () => { await c.run(B + "board.fit(); return 1"); await c.drag(await c.at(card("Logic/Register.md") + " .ct-title"), (await c.spots(1))[0]); await waitFor(() => { try { return key in saved()[0].positions; } catch { return false; } }, "moved card saved"); await sleep(450); };
    const dialog = async (row, button) => { await c.run(B + "board.openBoards(); return 1"); await c.wait("return !!document.querySelector('.ct-boards .setting-item')", "boards dialog"); const q = `const r=[...document.querySelectorAll('.ct-boards .setting-item')].find(e=>e.querySelector('.setting-item-name')?.textContent===${JSON.stringify(row)}), b=[...r.querySelectorAll('button,.clickable-icon')].find(e=>(e.getAttribute('aria-label')??e.textContent).includes(${JSON.stringify(button)})); const p=b.getBoundingClientRect(); return {x:p.left+p.width/2,y:p.top+p.height/2}`; return c.run(q); };

    await t.test("undo of a move still works after a group was opened", async () => {
      await move(); await c.run(B + "board.expanded.add('Logic/Flip-flop.md|in:prerequisite'); board.saveState(); return 1"); await sleep(600);
      assert.deepEqual(saved()[0].expanded, ["Logic/Flip-flop.md|in:prerequisite"]); await undo(); assert.deepEqual(saved()[0].positions, {});
    });
    await t.test("a renamed board keeps its cards, saves on, and can still be undone", async () => {
      await move(); await c.click(await dialog("Untitled board 1", "Change name")); await c.wait("return !!document.querySelector('.ct-boards input[aria-label=\"Board name\"]')", "name field");
      await c.run("const i=[...document.querySelectorAll('.ct-boards input[aria-label=\"Board name\"]')].at(-1); i.value='Exam week'; i.dispatchEvent(new Event('input')); [...i.closest('.setting-item').querySelectorAll('button')].find(b=>b.textContent==='Done').click(); return 1"); await sleep(300); await c.key("Escape"); await sleep(600);
      assert.deepEqual(saved().map((b) => [b.name, Object.keys(b.positions)]), [["Exam week", [key]]]); assert.equal(await c.run(B + "return board.getDisplayText()"), "Cardgrove: Exam week");
      await undo(); assert.deepEqual(saved().map((b) => [b.name, b.positions]), [["Exam week", {}]]);
    });
    await t.test("a renamed note keeps its place on the board, and the move can be undone", async () => {
      await move(); await c.run("app.vault.setConfig('alwaysUpdateLinks', true); await app.fileManager.renameFile(app.vault.getFileByPath('Logic/Register.md'),'Logic/Register file.md'); return 1"); await sleep(900);
      assert.deepEqual(Object.keys(saved()[0].positions), [key.replace("Register.md", "Register file.md")]); await undo(); assert.deepEqual(saved()[0].positions, {});
      await c.run("await app.fileManager.renameFile(app.vault.getFileByPath('Logic/Register file.md'),'Logic/Register.md'); return 1"); await sleep(700);
    });
    await t.test("a main note that is deleted leaves the screen, not the board, and comes back", async () => {
      const text = c.read("Logic/Counter.md"); await c.run(B + "board.add('Logic/Counter.md'); return 1"); await waitFor(() => saved()[0].notes.length === 2, "two notes saved"); await sleep(450);
      await c.run("await app.vault.delete(app.vault.getFileByPath('Logic/Counter.md')); return 1"); await sleep(900);
      assert.deepEqual([saved()[0].notes, await c.run(B + "return board.board()")], [["Logic/Flip-flop.md", "Logic/Counter.md"], ["Logic/Flip-flop.md"]]);
      await c.run(`await app.vault.create('Logic/Counter.md', ${JSON.stringify(text)}); return 1`); await c.wait(`return !!document.querySelector('.ct-viewport ' + ${JSON.stringify(card("Logic/Counter.md") + ".ct-center")})`, "the note on screen again");
      await c.run(B + "board.chooseLegend(false); board.look.tags='x'; board.saveState(); board.look.tags=''; return 1"); await sleep(600); assert.deepEqual(saved()[0].notes, ["Logic/Flip-flop.md", "Logic/Counter.md"]);
    });
    await t.test("a note that comes after the board it is on finds its place", async () => {
      const d = c.data(); d.boards[0].notes.push("Logic/Later.md"); d.boards[0].at = ["there", Date.now()]; d.seen = { ...d.seen, there: Date.now() }; fs.writeFileSync(c.dataFile, JSON.stringify(d)); await c.wait(B + "return plugin.conf.boards[0].notes.length===3", "board from there"); await sleep(200);
      fs.writeFileSync(path.join(c.vault, "Logic/Later.md"), "# Later\n"); await c.wait(`return !!document.querySelector('.ct-viewport ' + ${JSON.stringify(card("Logic/Later.md"))})`, "the note on screen");
      await c.run(B + "board.stickies.store([...board.stickies.list, {id:'x1',x:0,y:-700,w:260,h:190,text:'changed here',color:'yellow'}]); return 1"); await sleep(300); assert.deepEqual(saved()[0].notes, ["Logic/Flip-flop.md", "Logic/Counter.md", "Logic/Later.md"]);
      await c.run(B + "board.removeFromBoard('Logic/Later.md'); return 1"); await sleep(600); assert.deepEqual(saved()[0].notes, ["Logic/Flip-flop.md", "Logic/Counter.md"]);
    });
    await t.test("a change that waits to be saved survives turning the plugin off and on", async () => {
      await c.run(B + "board.look.hidden=['related']; board.saveState(); await app.plugins.disablePlugin('cardgrove'); await app.plugins.enablePlugin('cardgrove'); app.commands.executeCommandById('cardgrove:open'); return 1"); await c.wait(B + "return !!board && plugin.notes.size>=20", "plugin on again");
      assert.deepEqual([saved()[0].hidden, await c.run(B + "return plugin.conf.boards[0].hidden")], [["related"], ["related"]]); await c.run(B + "board.openBoard(plugin.conf.boards[0]); return 1"); await sleep(300);
    });
    await t.test("saving over a board that is open in another tab shows it there", async () => {
      await c.run(B + "const l=app.workspace.getLeaf('split','vertical'); await l.setViewState({type:'cardgrove-view',active:true}); l.view.board.openBoard(plugin.conf.boards[0]); return 1"); await sleep(400);
      await c.run(B + "board.show('Logic/Latch.md','focus'); app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('cardgrove-view')[0],{focus:true}); return 1"); await sleep(500);
      const at = await dialog("Exam week", "Save the current board"); await c.click(at); await sleep(100); await c.click(await c.run("const b=[...document.querySelectorAll('.ct-boards button')].find(b=>b.textContent==='Replace?').getBoundingClientRect(); return {x:b.left+b.width/2,y:b.top+b.height/2}")); await sleep(300); await c.key("Escape"); await sleep(600);
      const centers = await c.run("return app.workspace.getLeavesOfType('cardgrove-view').map(l=>[l.view.board.look?.name,l.view.board.board()])");
      assert.deepEqual([saved()[0].notes, centers], [["Logic/Latch.md"], [["Exam week", ["Logic/Latch.md"]], ["Exam week", ["Logic/Latch.md"]]]]);
    });
    assert.deepEqual(c.errors, []);
  }));

  test("two computers, with the sync of Obsidian between them", async (t) => {
    const from = (name, note, more = {}) => ({ name, mode: "focus", notes: [`Logic/${note}.md`], folder: "", expanded: [], hidden: [], tags: "", extra: [], ...more }), data = JSON.stringify({ theme: "codex", boards: [from("Plan", "Flip-flop"), from("Trip", "Counter"), from("Story", "Latch")] });
    await withBoard("first", { data }, (a) => withBoard("second", { data }, async (b) => {
      let server = data; const all = [a, b], text = (c) => fs.readFileSync(c.dataFile, "utf8");
      for (const c of all) { c.synced = data; c.open = async (name) => { await c.run(B + `board.openBoard(plugin.conf.boards.find(b=>b.name===${JSON.stringify(name)})); return 1`); await c.wait(B + `return board.look?.name===${JSON.stringify(name)}`, `${name} open`); }; await c.open("Plan"); }
      // As its code does it: where only one side changed, that file is taken. Where both did, the keys of the other one go on top, and the time is now.
      const sync = async (c) => {
        const own = text(c); if (own === c.synced ? server === own : server === own) { c.synced = server; return false; }
        if (own !== c.synced && server === c.synced) { server = c.synced = own; return true; }
        const file = own === c.synced ? server : JSON.stringify({ ...JSON.parse(own), ...JSON.parse(server) }, null, 2); c.synced = server; fs.writeFileSync(c.dataFile, file);
        await c.wait(B + `return Object.entries(${JSON.stringify(JSON.parse(file).seen ?? {})}).every(([k,v])=>(plugin.conf.seen[k]??-1)>=v)`, "the file taken in"); await sleep(150); return true;
      };
      const rest = async () => { for (let i = 0; i < 8; i++) { const moved = [await sync(a), await sync(b)]; if (!moved.some(Boolean)) return; } assert.fail("the two never come to rest"); };
      const note = (c, id, words) => c.run(B + `board.stickies.store([...board.stickies.list, {id:${JSON.stringify(id)},x:${id.length * 300},y:-700,w:260,h:190,text:${JSON.stringify(words)},color:'yellow'}]); return 1`);
      const change = (c, code) => c.run(B + `plugin.conf.boards=plugin.conf.boards${code}; await plugin.store(); return 1`), boards = (c) => Object.fromEntries(c.data().boards.map((x) => [x.name, (x.stickies ?? []).map((s) => s.text).sort()]));
      const restart = async (c) => { await c.run("await app.plugins.disablePlugin('cardgrove'); await app.plugins.enablePlugin('cardgrove'); app.commands.executeCommandById('cardgrove:open'); return 1"); await c.wait(B + "return !!board && plugin.notes.size>=20", "plugin on again"); await c.open("Plan"); };
      const alike = () => assert.deepEqual(a.data().boards, b.data().boards);

      await t.test("both work on the same and on other boards while they are apart", async () => {
        await note(a, "a", "from the first"); await a.run(B + "board.keep({positions:{'Logic/Flip-flop.md|star':[40,40]}}); board.show('Logic/Register.md','focus'); return 1"); await note(a, "aa", "new on the first"); await a.open("Plan");
        await note(b, "b", "from the second"); await change(b, ".map(x=>x.name==='Trip'?{...x,name:'Holiday'}:x)"); await b.run(B + "board.show('Logic/Setup time.md','focus'); return 1"); await note(b, "bb", "new on the second"); await b.open("Plan"); await sleep(500);
        await rest(); alike(); const { "Untitled board 1": one, "Untitled board 2": two, ...others } = boards(a);
        assert.deepEqual([others, [...one, ...two].sort(), a.data().boards.find((x) => x.name === "Plan").positions], [{ Plan: ["from the first", "from the second"], Holiday: [], Story: [] }, ["new on the first", "new on the second"], { "Logic/Flip-flop.md|star": [40, 40] }]);
        for (const c of all) assert.equal(await c.run("return document.querySelectorAll('.ct-sticky').length"), 2);
      });
      await t.test("a board and a sticky note deleted on one are gone on the other, also after a restart", async () => {
        await restart(a); await change(b, ".filter(x=>x.name!=='Story')"); await b.run(B + "board.stickies.remove(['a']); return 1"); await sleep(300); await rest(); alike();
        assert.deepEqual([boards(a).Plan, "Story" in boards(a), await a.run("return document.querySelectorAll('.ct-sticky').length")], [["from the second"], false, 1]);
      });
      await t.test("a board that both changed stays twice when the version they had in common is forgotten", async () => {
        await note(a, "aaa", "more from the first"); await sleep(300); await restart(a); await note(b, "bbb", "more from the second"); await sleep(300); await sync(b); await rest(); alike();
        assert.deepEqual([boards(a).Plan, boards(a)["Plan 1"]].map((x) => x.join()).sort(), ["from the second,more from the first", "from the second,more from the second"]);
        const said = await Promise.all(all.map((c) => c.run("return [...document.querySelectorAll('.notice')].some(n=>n.textContent.includes('\"Plan 1\"'))"))); assert.ok(said.some(Boolean), "expected to be told");
      });
      await t.test("then both are at rest", async () => { const was = all.map(text); await sleep(600); assert.deepEqual([all.map(text), a.errors, b.errors], [was, [], []]); });
    }));
  });

  test("pop-out window", (t) => withBoard("popout", {}, async (c) => {
    await c.run(B + "app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('cardgrove-view')[0]); return 1");
    const pop = await c.popup();
    await pop.wait("return document.querySelectorAll('.ct-viewport .ct-card').length >= 6", "pop-out board");
    await c.run(B + "board.fit(); return 1"); await pop.steady();
    await t.test("dragging a card moves it and saves its place", async () => {
      try {
        const wasPos = await c.run(B + "return JSON.stringify(plugin.conf.boards.map(b => b.positions))"), p = await pop.at(card("Logic/Register.md") + " .ct-title");
        await pop.drag(p, (await pop.spots(1))[0]); // out of its group: dropped inside, it returns
        const nowPos = await c.wait(B + `const s=JSON.stringify(plugin.conf.boards.map(b=>b.positions)); return s!==${JSON.stringify(wasPos)}?s:null`, "pop-out save", 600).catch(() => c.run(B + "return JSON.stringify(plugin.conf.boards.map(b => b.positions))"));
        const after = await pop.at(card("Logic/Register.md") + " .ct-title");
        assert.ok(Math.hypot(after.x - p.x, after.y - p.y) > 20 && nowPos !== wasPos, `expected Register to move and save in pop-out, delta=${Math.round(Math.hypot(after.x - p.x, after.y - p.y))}px, positions ${wasPos} -> ${nowPos}`);
      } finally { await c.run(B + "board.settle(); return 1"); }
    });
    await t.test("dragging a card's dot opens the link menu and writes the link", async () => {
      const before = c.read("Logic/Setup time.md");
      await c.run("window.dispatchEvent(new FocusEvent('focus')); return 1"); // the main window was the last one in use
      await pop.drag(await pop.at(card("Logic/Setup time.md") + " .ct-handle"), card("Logic/Latch.md"));
      const titles = "return [...document.querySelectorAll('.menu .menu-item-title')].map(e=>e.textContent)", items = await waitFor(async () => { const t = await pop.run(titles); return t.length ? t : null; }, "link menu in the pop-out", 800).catch(() => []);
      assert.ok(items.includes("prerequisite"), `expected the link menu in the pop-out, got ${JSON.stringify({ popout: items, main: await c.run(titles) })}`);
      await pop.click(await pop.at(".menu .menu-item-title", items.indexOf("prerequisite")));
      const written = await waitFor(() => { const s = c.read("Logic/Setup time.md"); return s !== before ? s : null; }, "pop-out link write", 3000).catch(() => c.read("Logic/Setup time.md"));
      assert.ok(written.includes("[[Latch]]"), `expected [[Latch]] written to Setup time, got ${JSON.stringify(written)}`);
    });
    await t.test("no .ct-drag-line stays behind", async () => {
      try { const hang = await c.run(B + "return board.world.querySelectorAll('.ct-drag-line').length"); assert.equal(hang, 0, `expected no .ct-drag-line left behind, got ${hang}`); }
      finally { await c.run(B + "board.render(false); return 1"); }
    });
    await t.test("typing read in a sticky note writes read and does not switch on drawing", async () => {
      await startSticky(pop, "read");
      const r = await pop.run("return { text: document.querySelector('.ct-sticky textarea')?.value ?? null, drawing: !!document.querySelector('.cardgrove-view.is-drawing') }");
      assert.deepEqual(r, { text: "read", drawing: false }, `expected 'read' without drawing mode in pop-out, got ${JSON.stringify(r)}`);
    });
  }));

  test("contrast across all 12 themes in dark and light mode", (t) => withBoard("contrast", { dpr: 3 }, async (c) => {
    await c.run(B + "for(const l of app.workspace.getLeavesOfType('markdown')) l.detach(); board.chooseLegend(false); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); return 1");
    await t.test("names in the list of link types meet 4.5 contrast", async () => {
      const bad = [];
      await c.run(B + "board.chooseLegend(true); return 1");
      for (const [mode, obsTheme] of [["dark", "obsidian"], ["light", "moonstone"]]) {
        await c.run(`app.changeTheme(${JSON.stringify(obsTheme)}); return 1`);
        for (const theme of THEMES) {
          const rows = await c.run(B + `plugin.conf.theme=${JSON.stringify(theme)}; board.render(false); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); return [...document.querySelectorAll('.ct-legend .ct-type-name')].map(e=>{const g=document.createRange(); g.selectNodeContents(e); const r=g.getBoundingClientRect(); return {type:e.textContent,box:{x:r.left,y:r.top,width:r.width,height:r.height,scale:1}}})`);
          assert.ok(rows.length >= 4, `expected the link types in the list, got ${JSON.stringify(rows.map((r) => r.type))}`);
          for (const { type, box } of rows) { const cr = pngContrast(await c.shot(box)); if (cr < 4.5) bad.push(`${mode}/${theme} ${type}: ${cr.toFixed(2)}`); }
        }
      }
      await c.run(B + "board.chooseLegend(false); app.changeTheme('obsidian'); return 1");
      assert.equal(bad.length, 0, `${bad.length} name(s) below 4.5 contrast:\n${bad.join("\n")}`);
    });
    await t.test("group tabs and link labels meet 4.5 contrast from screenshot pixels", async () => {
      const want = ["link", "parent", "related", "prerequisite"], bad = [];
      const check = async (kind, sel, setup) => {
        await c.run(B + setup);
        for (const [mode, obsTheme] of [["dark", "obsidian"], ["light", "moonstone"]]) {
          await c.run(`app.changeTheme(${JSON.stringify(obsTheme)}); return 1`);
          for (const theme of THEMES) {
            await c.run(B + `plugin.conf.theme=${JSON.stringify(theme)}; board.render(false); board.zoom(1/board.scale); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); return 1`);
            for (const type of want) {
              const box = await c.run(B + `const el=[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>${kind === "tab" ? `e.closest('.ct-group')?.dataset.group.endsWith(':'+${JSON.stringify(type)})` : `e.dataset.type===${JSON.stringify(type)}`}); if(!el) return { err:'missing' }; const v=board.viewport.getBoundingClientRect(), r0=el.getBoundingClientRect(); if(r0.left<v.left+40||r0.right>v.right-40||r0.top<v.top+60||r0.bottom>v.bottom-40){ board.panBy(v.left+v.width/2-(r0.left+r0.width/2), v.top+v.height/2-(r0.top+r0.height/2)); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); } const rng=document.createRange(); rng.selectNodeContents(${kind === "tab" ? "el.firstElementChild" : "el"}); const r=rng.getBoundingClientRect(), hit=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); return hit&&el.contains(hit) ? { x:r.left, y:r.top, width:r.width, height:r.height, scale:1 } : { err:'covered by '+(hit?.className||hit?.tagName) };`);
              if (box.err) { bad.push(`${mode}/${theme} ${kind} ${type}: ${box.err}`); continue; }
              const cr = pngContrast(await c.shot(box));
              if (cr < 4.5) bad.push(`${mode}/${theme} ${kind} ${type}: ${cr.toFixed(2)}`);
            }
          }
        }
      };
      await check("tab", ".ct-group > .ct-tab", "board.show('Logic/Flip-flop.md','focus'); return 1");
      // Ordered so none of the four cross-edge pills share a midpoint.
      await check("pill", ".ct-edge-pill", "board.show('Logic/Setup time.md','focus'); board.add('Logic/Flip-flop.md','Logic/Counter.md','Logic/Sequential circuits.md'); return 1");
      assert.equal(bad.length, 0, `${bad.length} label(s) below 4.5 contrast:\n${bad.join("\n")}`);
    });
  }));

  test("what a note says can be read on every ground, also when that is light in a dark Obsidian or dark in a light one", (t) => withBoard("ground", { dpr: 3 }, async (c) => {
    const text = '| Head | Other |\n| --- | --- |\n| cell | cell |\n\n```js\nconst word = "text";\n```\n\n> [!note] Callout\n> inside\n', parts = ["th", ".token.keyword", ".token.string", ".callout-title-inner", ".callout-content p"], bad = [];
    await c.run(B + `for(const l of app.workspace.getLeavesOfType('markdown')) l.detach(); board.chooseLegend(false); await app.vault.create('Ground.md', ${JSON.stringify(text)}); return 1`); await c.wait(B + "return plugin.notes.has('Ground.md')", "note indexed");
    await c.run(B + `board.show('Ground.md','focus'); board.keep({stickies:[{id:'s1',x:260,y:-240,w:300,h:420,text:${JSON.stringify(text)},color:'sky'}]}); board.render(false); return 1`); await c.wait("return document.querySelectorAll('.ct-sticky .token.keyword, .ct-center .token.keyword').length>=2", "code in color");
    for (const [mode, obsTheme] of [["dark", "obsidian"], ["light", "moonstone"]]) {
      await c.run(`app.changeTheme(${JSON.stringify(obsTheme)}); return 1`);
      for (const theme of [...THEMES.slice(5), "glass"]) for (const papers of ["theme", "paper"]) {
        const boxes = await c.run(B + `Object.assign(plugin.conf,${JSON.stringify({ theme, papers })}); board.render(false); board.zoom(1/board.scale); await new Promise(r=>setTimeout(r,120)); return ['.ct-center .ct-body','.ct-sticky-text'].flatMap(where=>${JSON.stringify(parts)}.map(sel=>{const e=document.querySelector(where+' '+sel); if(!e) return {where,sel}; const g=document.createRange(); g.selectNodeContents(e); const r=g.getBoundingClientRect(); return {where,sel,box:{x:r.left,y:r.top,width:r.width,height:r.height,scale:1}}}))`);
        for (const { where, sel, box } of boxes) { if (where.startsWith(".ct-center") && (theme === "glass" || papers === "paper")) continue; const cr = box ? pngContrast(await c.shot(box)) : 0; if (cr < 3) bad.push(`${mode}/${theme}/${papers} ${where} ${sel}: ${cr.toFixed(2)}`); }
      }
    }
    assert.equal(bad.length, 0, `${bad.length} text(s) hard to read:\n${bad.join("\n")}`);
  }));

  test("names stay readable in colors a person picked", (t) => withBoard("colors", { dpr: 3 }, async (c) => {
    const colors = { parent: "#996666", prerequisite: "#dd0000", related: "#0000ff", link: "#00ff22" }, bad = []; // each was hard to read once
    await c.run(B + "for(const l of app.workspace.getLeavesOfType('markdown')) l.detach(); app.workspace.leftSplit.collapse(); board.chooseLegend(true); board.show('Logic/Register.md','focus'); board.add('Logic/Sequential circuits.md'); return 1"); await sleep(300);
    for (const [mode, obsTheme] of [["dark", "obsidian"], ["light", "moonstone"]]) {
      await c.run(`app.changeTheme(${JSON.stringify(obsTheme)}); return 1`);
      for (const theme of THEMES) {
        const boxes = await c.run(B + `plugin.conf.theme=${JSON.stringify(theme)}; plugin.conf.colors=${JSON.stringify(colors)}; board.render(true); await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const box=(e,what)=>{const g=document.createRange(); g.selectNodeContents(e); const r=g.getBoundingClientRect(); return {what,x:r.left,y:r.top,width:r.width,height:r.height,scale:2}}, seen=new Set();
          return [...[...document.querySelectorAll('.ct-group > .ct-tab')].map(t=>box(t.firstElementChild,'tab '+t.parentElement.dataset.group.split(':').pop())), ...[...document.querySelectorAll('.ct-type-name')].map(e=>box(e,'list '+e.textContent)), ...[...document.querySelectorAll('.ct-deck-count')].map(e=>box(e,'stack'))].filter(b=>!seen.has(b.what)&&seen.add(b.what))`);
        assert.equal(boxes.length, 9, `expected four tabs, four names and a stack, got ${JSON.stringify(boxes.map((b) => b.what))}`);
        // Black or white text on a strong blue or purple cannot always reach 4.5.
        for (const { what, ...clip } of boxes) { const r = pngContrast(await c.shot(clip)); if (r < (what.startsWith("tab") ? 3.8 : 4.5)) bad.push(`${mode}/${theme} ${what}: ${r.toFixed(2)}`); }
      }
    }
    assert.equal(bad.length, 0, `${bad.length} name(s) hard to read:\n${bad.join("\n")}`);
  }));

  test("the settings page, pictures from the web and zen mode", (t) => withBoard("frame", {}, async (c) => {
    await t.test("the stag is drawn in the ribbon and on the tab", async () => {
      const cards = await c.run("return ['.side-dock-ribbon-action[aria-label=\"Open Cardgrove\"]','.workspace-tab-header[data-type=\"cardgrove-view\"]'].map(s=>document.querySelectorAll(s+' svg.cardgrove rect').length)");
      assert.deepEqual(cards, [4, 4], "expected the four cards on its antlers in both places");
    });
    await t.test("in a narrow pane every button is on the toolbar or in the menu behind the three dots", async () => {
      const bar = () => c.run("const p=document.querySelector('.cardgrove-view').getBoundingClientRect(); return [...document.querySelectorAll('.ct-toolbar button')].filter(e=>{const r=e.getBoundingClientRect(), hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return r.width&&r.left>=p.left&&r.right<=p.right&&(e.contains(hit)||e.disabled&&hit===e.parentElement)}).map(e=>e.getAttribute('aria-label').replace(/ \\(.*/,''))");
      const pane = (width) => c.run(`Object.assign(app.workspace.getLeavesOfType('cardgrove-view')[0].containerEl.style,{flex:${width ? "'none'" : "''"},width:'${width}'}); return 1`);
      const all = await waitFor(async () => { const now = await bar(); return now.length >= 12 && now; }, "the whole toolbar, without a notice over it", 15000);
      await pane("240px"); await c.wait("return !!document.querySelector('.ct-toolbar button.is-spare')", "a shorter toolbar"); const kept = await bar(); await c.click(await c.at(".ct-toolbar [aria-label=More]")); const menu = await c.wait("const t=[...document.querySelectorAll('.menu .menu-item-title')].map(e=>e.textContent); return t.length?t:null", "menu");
      assert.ok(kept.length >= 4 && kept.length < all.length, `expected a short toolbar at 240 pixels, got ${kept}`); assert.deepEqual(all.filter((n) => !kept.includes(n) && !menu.includes(n)), [], "expected no button to be lost");
      await c.click(await c.run("const r=[...document.querySelectorAll('.menu .menu-item')].find(e=>e.textContent==='Draw on the board').getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}")); await c.wait("return !!document.querySelector('.cardgrove-view.is-drawing')", "drawing from the menu");
      await c.run(B + "board.drawings.toggle(false); return 1"); await pane(""); await waitFor(async () => (await bar()).join() === all.join(), "the whole toolbar again", 15000);
    });
    await t.test("the settings page shows every setting and keeps what is changed there", async () => {
      await c.run("app.setting.open(); app.setting.openTabById('cardgrove'); return 1"); await c.wait("return !!app.setting.activeTab?.containerEl.querySelector('.ct-line')", "settings page");
      const page = "const el=app.setting.activeTab.containerEl, row=(n)=>[...el.querySelectorAll('.setting-item')].find(e=>e.querySelector('.setting-item-name')?.textContent===n), put=(i,v)=>{i.value=v; for(const w of ['input','change']) i.dispatchEvent(new Event(w,{bubbles:true}))}; ";
      const names = await c.run(page + "return ['Parent property','Summary property','Excerpt length','Fold groups after','Theme','Background','Card size','Sticky notes','Minimap','Properties on rich cards','Look of each link type'].filter(n=>!row(n)?.querySelector('input, select'))");
      assert.deepEqual(names, [], `settings without a field: ${names}`);
      await c.run(page + "put(row('Theme').querySelector('select'),'parchment'); put(row('Fold groups after').querySelector('input'),'7'); el.querySelector('.ct-line[data-type=prerequisite] .ct-line-dash').click(); put(el.querySelector('input[type=search]'),'PRE'); return 1");
      await c.wait("return document.querySelector('.cardgrove-view').dataset.ctTheme==='parchment'", "theme on the board"); await c.wait(B + "return !!plugin.conf.edgeStyles.prerequisite", "dashed line");
      const got = await c.run(B + page + "return {fold:plugin.conf.foldAt, dashed:plugin.conf.edgeStyles.prerequisite, found:[...el.querySelectorAll('.ct-line:not(.is-hidden)')].map(e=>e.dataset.type)}");
      assert.deepEqual(got, { fold: 7, dashed: { dashed: true }, found: ["prerequisite"] }); await c.run("app.setting.close(); return 1");
    });
    await t.test("a picture of the board shows pictures of sites that let no page read them", async () => {
      const red = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR42mP8z4APMDGMSmMBAEEsARPjH1y+AAAAAElFTkSuQmCC", "base64");
      const site = http.createServer((_, r) => r.writeHead(200, { "Content-Type": "image/png" }).end(red)).listen(0, "127.0.0.1"); await new Promise((r) => site.once("listening", r));
      try {
        await c.run(`await app.vault.create('Web.md', ${JSON.stringify(`A picture from elsewhere\n\n![|100](http://127.0.0.1:${site.address().port}/red.png)\n`)}); return 1`); await c.wait(B + "return plugin.notes.has('Web.md')", "note indexed");
        await c.run(B + "board.show('Web.md','focus'); return 1"); await c.wait("return [...document.querySelectorAll('.ct-center img')].some(i=>i.complete&&i.naturalWidth===10)", "picture on the card");
        await c.run("app.commands.executeCommandById('cardgrove:save-picture'); return 1"); const file = await c.wait("return app.vault.getFiles().find(f=>f.extension==='png')?.path ?? null", "saved picture", 8000);
        const count = await c.run(`const i=await createImageBitmap(new Blob([await app.vault.adapter.readBinary(${JSON.stringify(file)})])), x=new OffscreenCanvas(i.width,i.height).getContext('2d'); x.drawImage(i,0,0); const d=x.getImageData(0,0,i.width,i.height).data; let n=0; for(let k=0;k<d.length;k+=4) if(d[k]>220&&d[k+1]<40&&d[k+2]<40) n++; return n`);
        assert.ok(count > 30_000, `expected a red square of 200 x 200 pixels in the saved picture, got ${count} red pixels`);
      } finally { site.close(); }
    });
    await t.test("zen mode leaves only the board, and goes along when the board gets a window of its own", async () => {
      const seen = (x) => x.run("return ['.workspace-ribbon','.status-bar','.mod-left-split','.mod-root .workspace-tab-header-container','.markdown-source-view','.cardgrove-view'].filter(s=>[...document.querySelectorAll(s)].some(e=>e.getBoundingClientRect().width>0)).join(' ')");
      await c.run(B + "app.workspace.leftSplit.expand(); app.workspace.setActiveLeaf(app.workspace.getLeavesOfType('cardgrove-view')[0],{focus:true}); return 1"); await sleep(300); const before = await seen(c);
      await c.run(B + "board.toggleZen(true); return 1"); assert.equal(await seen(c), ".cardgrove-view");
      await c.key("Escape"); assert.equal(await seen(c), before, "expected everything back");
      await c.run(B + "board.toggleZen(true); app.commands.executeCommandById('workspace:move-to-new-window'); return 1"); const w = await c.popup(); await w.wait("return !!document.querySelector('.cardgrove-view .ct-card')", "board in its own window"); await sleep(600);
      assert.equal(await seen(w), ".cardgrove-view", "expected only the board in the new window"); assert.equal(await seen(c), before.replace(" .cardgrove-view", ""), "expected the first window as it was");
      await c.run(B + "board.toggleZen(false); return 1"); assert.match(await seen(w), /tab-header/); assert.equal(await c.run("return document.querySelectorAll('.cardgrove-zen').length") + await w.run("return document.querySelectorAll('.cardgrove-zen').length"), 0);
    });
    assert.deepEqual(c.errors, []);
  }));

  test("a data.json that cannot be read is kept, and said", async () => {
    const broken = '{"theme":"codex","boards":[{"name":"Three weeks of work","mode":"foc', c = await lab("broken", { bundle: built.file, data: broken });
    try {
      const said = await c.run("return [...document.querySelectorAll('.notice')].map(n=>n.textContent).filter(t=>t.includes('Cardgrove')).join()");
      await c.run(B + "await plugin.save(); return 1");
      const kept = fs.readdirSync(c.plug).filter((f) => f.startsWith("data-unreadable-")).map((f) => fs.readFileSync(path.join(c.plug, f), "utf8"));
      assert.deepEqual(kept, [broken], `expected a copy of the broken file, got ${JSON.stringify(kept)}`);
      assert.ok(said.includes("data-unreadable-"), `expected a message that names the copy, got ${JSON.stringify(said)}`);
    } finally { await c.close(); }
  });
});
