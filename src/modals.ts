import { App, ButtonComponent, DropdownComponent, FuzzySuggestModal, Modal, Notice, Setting, TFile, TFolder, type FuzzyMatch } from "obsidian";
import { describeBoard, freeName, nameProblem, ownLook, type OwnLook, type SavedBoard } from "./boards";
import { BACKGROUNDS, DENSITIES, PAPER_LOOKS, THEMES, capital, type NewNote } from "./main";
import type CardgrovePlugin from "./main";
import { cleanTag, fieldsIn, noteNameProblem, tagsIn } from "./write";
import { newId } from "./sticky";
import { SKIP } from "./text";
import type { Board } from "./board";
import { formatBlock } from "./block";

export class TypeModal extends Modal {
  constructor(app: App, private action: string, private done: (type: string) => void) { super(app); }
  onOpen() {
    this.titleEl.setText("New link type");
    let value = "";
    const submit = () => { const v = value.trim(); if (v) { this.close(); this.done(v); } };
    new Setting(this.contentEl).setName("Property name").setDesc("Saved in the note's properties, for example: example, uses, enemy.")
      .addText((t) => { t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && submit()); t.onChange((v) => (value = v)); window.setTimeout(() => t.inputEl.focus()); });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(this.action).setCta().onClick(submit));
  }
  onClose() { this.contentEl.empty(); }
}

// For more link types than fit in a menu. What is typed can also become a new type.
export class PickTypeModal extends FuzzySuggestModal<string> {
  constructor(app: App, private types: string[], title: string, private color: (type: string) => string, private done: (type: string | null) => void) { super(app); this.setPlaceholder(title); }
  getItems() { return this.types; }
  getItemText(type: string) { return type; }
  getSuggestions(query: string): FuzzyMatch<string>[] {
    const found = super.getSuggestions(query), name = query.trim();
    return this.types.includes(name) ? found : [...found, { item: "", match: { score: 0, matches: [] } }];
  }
  renderSuggestion(item: FuzzyMatch<string>, el: HTMLElement) {
    if (!item.item) { el.setText(this.inputEl.value.trim() ? `New type: ${this.inputEl.value.trim()}` : "New type…"); return; }
    super.renderSuggestion(item, el);
    el.addClass("ct-type-pick");
    el.style.setProperty("--ct-color", this.color(item.item));
  }
  onChooseItem(type: string) { this.done(type || this.inputEl.value.trim() || null); }
}
export class NoteModal extends FuzzySuggestModal<TFile> {
  constructor(app: App, private done: (file: TFile) => void, ask = "Add a note to the board") { super(app); this.setPlaceholder(ask); }
  getItems() { return this.app.vault.getMarkdownFiles(); }
  getItemText(file: TFile) { return file.path.replace(/\.md$/, ""); }
  onChooseItem(file: TFile) { this.done(file); }
}

export class FolderModal extends FuzzySuggestModal<string> {
  private counts = new Map<string, number>(); // notes in each folder and everything below it
  constructor(app: App, notes: string[], private done: (folder: string) => void) {
    super(app);
    this.setPlaceholder("Show a folder");
    for (const path of notes) {
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) this.counts.set(path.slice(0, i), (this.counts.get(path.slice(0, i)) ?? 0) + 1);
    }
    this.counts.set("/", notes.length);
  }
  getItems() {
    const folders = this.app.vault.getAllLoadedFiles().filter((f) => f instanceof TFolder && !f.isRoot()).map((f) => f.path);
    return ["/", ...folders.sort((a, b) => a.localeCompare(b))];
  }
  getItemText(folder: string) { return folder === "/" ? "Entire vault" : folder; }
  renderSuggestion(match: FuzzyMatch<string>, el: HTMLElement) {
    super.renderSuggestion(match, el);
    const n = this.counts.get(match.item) ?? 0;
    el.createSpan({ cls: "ct-folder-count", text: `${n} note${n === 1 ? "" : "s"}` });
  }
  onChooseItem(folder: string) { this.done(folder); }
}

export class BoardsModal extends Modal {
  private editing: string | null = null; // the name of the board whose row is being edited
  constructor(app: App, private view: Board) { super(app); }

  onOpen() { this.titleEl.setText("Boards"); this.modalEl.addClass("ct-boards"); this.draw(); }
  onClose() { this.contentEl.empty(); }

  private get conf() { return this.view.plugin.conf; }

  private async store(boards: SavedBoard[]) {
    this.conf.boards = boards;
    await this.view.plugin.store();
    this.view.plugin.syncEmbeds();
    this.editing = null;
    this.draw();
  }

  private draw() {
    const el = this.contentEl;
    el.empty();
    const now = this.view.suggestName();
    if (now) {
      const form = this.form(el.createDiv(), "Save current board", now, ownLook(this.view.look ?? {}), "Save", (name, own) => {
        const board = this.view.saveAs(name, own);
        return this.store([...this.conf.boards, board]);
      });
      form.setDesc("Keeps the notes, filters, open groups, moved cards, sticky notes and drawings. What you change on it later is saved by itself.");
    } else el.createDiv({ cls: "ct-muted", text: "Open a note or a folder first to save it as a board." });

    new Setting(el).setName("Saved boards").setHeading();
    const { boards } = this.conf;
    if (!boards.length) el.createDiv({ cls: "ct-muted", text: "No saved boards yet." });
    for (const b of boards) {
      const replace = (next: SavedBoard) => {
        const done = this.store(this.conf.boards.map((x) => (x.id === b.id ? next : x)));
        for (const v of this.view.plugin.boards) if (v !== this.view) v.adopt(next);
        return done;
      };
      if (this.editing === b.name) {
        this.form(el.createDiv(), "", b.name, ownLook(b), "Done", (name, own) => {
          const now = this.conf.boards.find((x) => x.id === b.id) ?? b, next = { ...now, ...own, name }; // it can have changed since this list was drawn
          this.view.plugin.renameBoards(new Map([[now.name, next]]));
          return replace(next);
        }, b.name);
        continue;
      }
      const open = this.view.look?.name === b.name;
      const row = new Setting(el).setName(b.name).setDesc([describeBoard(b), b.theme && capital(b.theme), b.background && (b.background === "none" ? "No background" : capital(b.background)), b.density && `${capital(b.density)} cards`, open && "open now"].filter(Boolean).join(" · "));
      row.addButton((x) => x.setButtonText("Open").onClick(() => { if (this.view.openBoard(b)) this.close(); }));
      if (now && !open) row.addButton((x) => this.twice(x, "save", "Save the current board over this one", "Replace?", () => replace({ ...this.view.saveAs(b.name, ownLook(b)), id: b.id })));
      row.addExtraButton((x) => x.setIcon("copy").setTooltip("Duplicate").onClick(() => this.store([...this.conf.boards, { ...structuredClone(b), id: newId(), name: freeName(this.conf.boards, `${b.name} copy`) }])));
      row.addExtraButton((x) => x.setIcon("code").setTooltip("Copy as a block for a note").onClick(async () => {
        await navigator.clipboard.writeText(formatBlock(b.name));
        new Notice("Copied. Paste it into a note.");
      }));
      row.addExtraButton((x) => x.setIcon("pencil").setTooltip("Change name or look").onClick(() => { this.editing = b.name; this.draw(); }));
      row.addButton((x) => this.twice(x, "trash-2", "Delete this board (the notes stay)", "Delete?", () => this.store(this.conf.boards.filter((y) => y.id !== b.id))));
    }
  }

  private form(el: HTMLElement, label: string, name: string, own: OwnLook, action: string, done: (name: string, own: OwnLook) => unknown, before?: string) {
    const submit = () => {
      const problem = nameProblem(this.conf.boards, name, before);
      if (problem) new Notice(problem);
      else done(name.trim(), own);
    };
    const row = new Setting(el).setName(label)
      .addText((t) => {
        t.setValue(name).onChange((v) => (name = v));
        t.inputEl.setAttr("aria-label", "Board name");
        t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); } });
        if (before) window.setTimeout(() => t.inputEl.focus());
      });
    const choice = <K extends keyof OwnLook>(key: K, what: string, options: readonly NonNullable<OwnLook[K]>[], names: Record<string, string> = {}) => row.addDropdown((d) => {
      d.addOption("", `General ${what}`);
      for (const o of options) d.addOption(o, key === "background" && o === "none" ? "No background" : names[o] ?? capital(o));
      d.setValue(own[key] ?? "").onChange((v) => (own = { ...own, [key]: v || undefined }));
      d.selectEl.setAttr("aria-label", `${capital(what)} of this board`);
    });
    choice("theme", "theme", THEMES);
    choice("background", "background", BACKGROUNDS);
    choice("density", "card size", DENSITIES);
    choice("papers", "sticky notes", ["theme", "paper"], PAPER_LOOKS);
    return row.addButton((b) => b.setButtonText(action).setCta().onClick(submit));
  }

  // Replacing and deleting cannot be undone, so the button asks once more.
  private twice(b: ButtonComponent, icon: string, tooltip: string, ask: string, run: () => unknown) {
    let sure = false;
    b.setIcon(icon).setTooltip(tooltip).onClick(() => {
      if (sure) { run(); return; }
      sure = true;
      b.setButtonText(ask);
      b.buttonEl.addClass("mod-warning");
    });
  }
}

const title = (path: string) => path.split("/").pop()!.replace(/\.md$/, "");

// Opened by dropping a link on an empty part of the board, or to make a note of a sticky one, which brings a name and its text.
export class CreateNoteModal extends Modal {
  constructor(private plugin: CardgrovePlugin, private from: string, private done: () => void, private start: { name: string; text?: string } = { name: "" }) { super(plugin.app); }

  onOpen() {
    this.titleEl.setText(`New note linked to ${title(this.from)}`);
    const el = this.contentEl;
    const { types, classes } = this.plugin;
    const n: NewNote = { ...this.start, folder: this.app.vault.getFileByPath(this.from)?.parent?.path ?? "/", from: this.from, type: "parent", inNew: true, cls: "", summary: "" };
    const NEW = "\0new";
    let ownType = "", busy = false;
    const submit = async () => {
      const type = n.type === NEW ? ownType.trim() : n.type;
      const problem = noteNameProblem(n.name) ?? (type ? null : "Name the new link type.");
      if (problem) { new Notice(problem); return; }
      if (busy) return; // a second Enter while the first is still writing
      busy = true;
      try {
        const failed = await this.plugin.createNote({ ...n, type });
        if (failed) new Notice(failed);
        else { this.close(); this.done(); }
      } finally { busy = false; }
    };
    const onEnter = (input: HTMLInputElement) => input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void submit(); } });

    new Setting(el).setName("Name").addText((t) => { t.setValue(n.name).onChange((v) => (n.name = v)); onEnter(t.inputEl); window.setTimeout(() => t.inputEl.select()); });

    let chosen = false; // the side was picked by hand
    const explain = () => side.setDesc(n.inNew ? `Written in the new note, pointing to ${title(this.from)}.` : `Written in ${title(this.from)}, pointing to the new note.`);
    new Setting(el).setName("Link type").addDropdown((d) => {
      for (const t of types.filter((t) => t !== "link")) d.addOption(t, t);
      d.addOption(NEW, "New type…").setValue(n.type).onChange((v) => {
        n.type = v;
        own.settingEl.toggle(v === NEW);
        // A child names its parent; every other link starts at the card it was dragged from.
        if (!chosen) { n.inNew = v === "parent"; where.setValue(n.inNew ? "new" : "source"); explain(); }
      });
    });
    const own = new Setting(el).setName("New type").setDesc("The property name, for example: uses, enemy.").addText((t) => { t.onChange((v) => (ownType = v)); onEnter(t.inputEl); });
    own.settingEl.hide();
    let where!: DropdownComponent;
    const side = new Setting(el).setName("Held by").addDropdown((d) => {
      where = d.addOption("new", "The new note").addOption("source", title(this.from)).setValue("new");
      d.onChange((v) => { chosen = true; n.inNew = v === "new"; explain(); });
    });
    explain();

    new Setting(el).setName("Folder").addDropdown((d) => {
      const folders = this.app.vault.getAllLoadedFiles().filter((f) => f instanceof TFolder && !f.isRoot()).map((f) => f.path).sort((a, b) => a.localeCompare(b));
      d.addOption("/", "Top of the vault");
      for (const f of folders) d.addOption(f, f);
      d.setValue(n.folder).onChange((v) => (n.folder = v));
    });
    if (classes.size) new Setting(el).setName("Class").setDesc("Optional").addDropdown((d) => {
      d.addOption("", "None");
      for (const p of [...classes.keys()].sort()) d.addOption(p, title(p));
      d.onChange((v) => (n.cls = v));
    });
    new Setting(el).setName("Summary").setDesc("Optional").addText((t) => { t.onChange((v) => (n.summary = v)); onEnter(t.inputEl); });
    new Setting(el).addButton((b) => b.setButtonText("Create note").setCta().onClick(submit));
  }
  onClose() { this.contentEl.empty(); }
}

// A text box that knows the tags of the vault. `add` gets a tag without its #.
function tagInput(el: HTMLElement, tags: string[], add: (tag: string) => void) {
  const input = el.createEl("input", { attr: { type: "text", placeholder: "Add a tag", "aria-label": "Add a tag", list: "ct-all-tags" } });
  const list = el.createEl("datalist", { attr: { id: "ct-all-tags" } });
  for (const t of tags) list.createEl("option", { value: t });
  // False when something is typed that cannot be a tag.
  const take = () => {
    if (!input.value.trim()) return true;
    const tag = cleanTag(input.value);
    if (!tag) { new Notice("A tag is one word without spaces or punctuation, for example: magic/fire."); return false; }
    input.value = "";
    add(tag);
    return true;
  };
  return { input, take };
}

export class TagModal extends Modal {
  constructor(app: App, private heading: string, private tags: string[], private done: (tag: string) => unknown, private where = "Added to the tags property of each note.") { super(app); }
  onOpen() {
    this.titleEl.setText(this.heading);
    const row = new Setting(this.contentEl).setName("Tag").setDesc(this.where);
    const { input, take } = tagInput(row.controlEl, this.tags, (tag) => { this.close(); this.done(tag); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); take(); } });
    row.addButton((b) => b.setButtonText("Add tag").setCta().onClick(take));
    window.setTimeout(() => input.focus());
  }
  onClose() { this.contentEl.empty(); }
}

export class EditModal extends Modal {
  constructor(private plugin: CardgrovePlugin, private path: string) { super(plugin.app); }

  onOpen() {
    const { plugin, path, contentEl: el } = this;
    const { summaryKey, badgeKeys } = plugin.conf;
    const fm = this.app.metadataCache.getCache(path)?.frontmatter;
    this.titleEl.setText(`Edit ${title(path)}`);

    const value: unknown = fm?.[summaryKey], was = typeof value === "string" ? value : "", plain = value == null || typeof value === "string";
    const area = el.createEl("textarea", { cls: "ct-summary", attr: { rows: 4, placeholder: "Summary shown on the card. Empty shows the start of the note.", "aria-label": "Summary" } });
    area.value = plain ? was : `The ${summaryKey} property is not plain text. Edit it in the note.`;
    area.disabled = !plain;

    const before = tagsIn(fm);
    let tags = [...before];
    const tagRow = new Setting(el).setName("Tags").setDesc("Click a tag to remove it. Tags in the text of the note are not listed.");
    const chips = tagRow.controlEl.createDiv("ct-chips");
    const draw = () => {
      chips.empty();
      for (const t of tags) {
        const chip = chips.createEl("button", { cls: "ct-chip", text: `#${t}`, attr: { "aria-label": `Remove #${t}` } });
        chip.onclick = () => { tags = tags.filter((x) => x !== t); draw(); tagBox.input.focus(); };
      }
    };
    const tagBox = tagInput(tagRow.controlEl, plugin.allTags(), (t) => { if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t); draw(); });
    draw();

    // A class note holds the settings of Metadata Menu, which has its own editor for them.
    const skip = new Set([...SKIP, "statblock", "atlas-template", "excalidraw-plugin", summaryKey, plugin.classAlias]);
    const fields = plugin.classes.has(path) ? [] : fieldsIn(fm, skip, badgeKeys);
    const boxes = fields.map((f) => {
      let box!: HTMLInputElement;
      new Setting(el).setName(f.key).addText((t) => { t.setValue(f.value); box = t.inputEl; box.setAttr("aria-label", f.key); if (f.number) box.inputMode = "decimal"; });
      return box;
    });

    const save = () => {
      if (!tagBox.take()) return;
      const changed = fields.map((f, i) => ({ ...f, value: boxes[i].value.trim(), old: f.value })).filter((f) => f.value !== f.old.trim());
      const bad = changed.find((f) => f.number && f.value && !Number.isFinite(Number(f.value)));
      if (bad) { new Notice(`${bad.key} is a number in this note.`); return; }
      const summary = plain && area.value.trim() !== was.trim() ? area.value : undefined;
      const edit = { summary, addTags: tags.filter((t) => !before.includes(t)), removeTags: before.filter((t) => !tags.includes(t)), fields: changed };
      this.close();
      if (summary !== undefined || edit.addTags.length || edit.removeTags.length || changed.length) void plugin.saveEdit(path, edit);
    };
    el.onkeydown = (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      if (!(e.ctrlKey || e.metaKey) && !(e.target as HTMLElement).matches("input")) return; // a new line, or a button
      e.preventDefault();
      if (e.target === tagBox.input && tagBox.input.value.trim()) tagBox.take();
      else save();
    };
    new Setting(el).setDesc("Lists and links are edited in the note or by dragging. Ctrl+Enter saves.").addButton((b) => b.setButtonText("Save").setCta().onClick(save));
    window.setTimeout(() => { if (plain) { area.focus(); area.setSelectionRange(area.value.length, area.value.length); } });
  }

  onClose() { this.contentEl.empty(); }
}
