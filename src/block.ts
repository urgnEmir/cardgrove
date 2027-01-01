// The text of a ```cardgrove block, without Obsidian imports so it can be tested with node --test.
import type { By, Mode, OwnLook, SavedBoard } from "./boards";

export interface Block {
  board?: string; // a saved board; of the other lines only the look and the height still count
  mode: Mode;
  notes: string[]; // link texts, empty for the note the block is in
  folder: string;
  by: By | null;
  tags: string;
  hidden: string[];
  extra: string[];
  look: { theme?: string; background?: string; density?: string };
  height: number;
  problem?: string;
}

const MODES = ["focus", "branch", "folder", "path"];

// "[[A]], [[B|b]]" or "A, B"
function linksOf(text: string): string[] {
  const links = [...text.matchAll(/\[\[([^\]|#]+)[^\]]*\]\]/g)].map((m) => m[1].trim());
  return links.length ? links : text.split(",").map((s) => s.trim()).filter(Boolean);
}

export function parseBlock(source: string): Block {
  const b: Block = { mode: "focus", notes: [], folder: "", by: null, tags: "", hidden: [], extra: [], look: {}, height: 420 };
  let mode = "", to: string[] = [];
  for (const line of source.split("\n").map((l) => l.trim())) {
    if (!line || line.startsWith("#")) continue;
    const at = line.indexOf(":");
    const key = line.slice(0, at).trim().toLowerCase(), value = line.slice(at + 1).trim();
    const list = () => value.split(",").map((s) => s.trim()).filter(Boolean);
    if (at < 0) b.problem ??= `"${line}" needs a colon, for example: board: My board`;
    else if (!value) continue;
    else if (key === "board") b.board = value;
    else if (key === "mode") mode = value.toLowerCase();
    else if (key === "note" || key === "notes" || key === "root") b.notes = linksOf(value);
    else if (key === "to") to = linksOf(value).slice(0, 1);
    else if (key === "folder") b.folder = value.replace(/(.)\/+$/, "$1");
    else if (key === "by") {
      const m = value.match(/^(<-|←)?\s*(.+)$/)!;
      b.by = m[2] === "parent" && m[1] ? null : { type: m[2], dir: m[1] ? "in" : "out" };
      mode ||= "branch";
    }
    else if (key === "tags") b.tags = value;
    else if (key === "hide") b.hidden = list();
    else if (key === "extra") b.extra = list();
    else if (key === "theme" || key === "background") b.look[key] = value.toLowerCase();
    else if (key === "size" || key === "density") b.look.density = value.toLowerCase();
    else if (key === "height") b.height = Math.min(1200, Math.max(200, parseInt(value) || b.height));
    else b.problem ??= `"${key}" is not a setting of this block.`;
  }
  if (mode && !MODES.includes(mode)) b.problem ??= `The mode is one of: ${MODES.join(", ")}.`;
  b.mode = (mode || (to.length ? "path" : b.folder ? "folder" : "focus")) as Mode;
  if (b.mode === "path") {
    b.notes = [...b.notes, ...to];
    if (!to.length && b.notes.length < 2) b.problem ??= "A path needs a line with its end, for example: to: [[Note]]";
  }
  return b;
}

// A copy of a saved board with the look a block asks for; what the block leaves out stays as saved.
export function withLook(saved: SavedBoard, look: OwnLook): SavedBoard {
  return { ...saved, theme: look.theme ?? saved.theme, background: look.background ?? saved.background, density: look.density ?? saved.density };
}

// A saved board by name, or all of `board` written out.
export function formatBlock(board: string | SavedBoard, link: (path: string) => string = (p) => p): string {
  const lines: string[] = [];
  const put = (key: string, value: string | undefined) => { if (value) lines.push(`${key}: ${value}`); };
  if (typeof board === "string") put("board", board);
  else {
    const links = board.notes.map((p) => `[[${link(p)}]]`);
    put("mode", board.mode);
    if (board.mode === "folder") put("folder", board.folder);
    else if (board.mode === "path") { put("note", links[0]); put("to", links[1]); }
    else put(links.length > 1 ? "notes" : "note", links.join(", "));
    if (board.by) put("by", `${board.by.dir === "in" ? "<-" : ""}${board.by.type}`);
    put("tags", board.tags.trim());
    put("hide", board.hidden.join(", "));
    put("extra", board.extra.join(", "));
    put("theme", board.theme);
    put("background", board.background);
    put("size", board.density);
  }
  return `\`\`\`cardgrove\n${lines.join("\n")}\n\`\`\`\n`;
}
