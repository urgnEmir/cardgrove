// The start of a note for a card that has no summary property.
// Cut at a line end so lists and tables are not split mid-row.
export function excerpt(md: string, chars: number): string {
  if (md.length <= chars) return md;
  let out = "";
  for (const line of md.split("\n")) {
    if (out && out.length + line.length > chars) break;
    out += (out ? "\n" : "") + line;
  }
  return out.length > chars * 2 ? out.slice(0, chars) + "…" : out;
}

// Drops a leading "# Title" when it only repeats the card's title.
export function stripTitle(md: string, title: string): string {
  const m = md.match(/^#\s+(.+)\n?/);
  return m && m[1].trim().toLowerCase() === title.toLowerCase() ? md.slice(m[0].length).trimStart() : md;
}

const IMAGE = /\.(png|jpe?g|webp|gif|svg|avif)$/i;
export const IMAGE_KEYS = ["image", "avatar", "portrait", "cover"];

// The picture a note names in its properties, as a path to look up: "[[a.png|160]]" gives "a.png".
export function imageOf(fm: Record<string, unknown> | undefined): string | undefined {
  const paths = IMAGE_KEYS.map((k) => String([fm?.[k]].flat(2)[0] ?? "").replace(/^!?\[\[|\]\]$/g, "").split("|")[0].trim());
  return paths.find((p) => IMAGE.test(p));
}

export const SKIP = new Set(["tags", "aliases", "cssclasses", "position"]);

// For notes that live in their properties (characters, statblocks): an image if there is one,
// then the plain values. Link lists are left out because they are already drawn as groups.
export function propertiesMarkdown(fm: Record<string, unknown> | undefined, skip: string[], max = 10): string {
  if (!fm) return "";
  const lines: string[] = [];
  let image = "";
  for (const [k, v] of Object.entries(fm)) {
    if (SKIP.has(k) || skip.includes(k)) continue;
    const vals = Array.isArray(v) ? v : [v];
    if (!vals.length || vals.some((x) => x === null || typeof x === "object" || String(x).includes("[["))) continue;
    if (!image && typeof v === "string" && IMAGE.test(v)) { image = `![[${v}|160]]`; continue; }
    if (lines.length < max) lines.push(`- **${k}**: ${vals.join(", ")}`);
  }
  return [image, lines.join("\n")].filter(Boolean).join("\n\n");
}

// The same rule Atlas VTT uses to decide that a note is one of its statblocks.
export function hasAtlasStatblock(fm: Record<string, unknown> | undefined): boolean {
  const template = fm?.["atlas-template"];
  return (fm?.statblock === true || fm?.statblock === "true") && typeof template === "string" && template.trim() !== "";
}

const GENERIC = new Set(["description", "summary", "overview", "notes", "details", "açıklama", "özet", "genel bakış", "detaylar"]);

// Small cards have no room for a first heading that says nothing, like "## Description".
export function stripLeadHeading(md: string): string {
  const m = md.match(/^#{1,6}[ \t]+(.+?)[ \t]*:?[ \t]*\n+/);
  if (!m || !(GENERIC.has(m[1].toLowerCase()) || GENERIC.has(m[1].toLocaleLowerCase("tr")))) return md;
  const rest = md.slice(m[0].length);
  return rest.trim() ? rest : md;
}

// Short facts for a card: "level 4", or just the text when the value speaks for itself.
export function badgesOf(fm: Record<string, unknown> | undefined, keys: string[]): string[] {
  return keys.flatMap((k) => {
    const v = fm?.[k];
    if (typeof v === "number") return [`${k} ${v}`];
    return typeof v === "string" && v.trim() && !v.includes("[[") ? [v.trim()] : [];
  });
}

// Excalidraw marks its notes this way; their text is drawing data, not something to read.
export function isDrawing(fm: Record<string, unknown> | undefined): boolean {
  return !!fm?.["excalidraw-plugin"];
}
