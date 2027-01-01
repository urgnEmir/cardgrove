// Pure edits on a frontmatter object, as handed over by app.fileManager.processFrontMatter.
// Only the one key is touched; every other property is left exactly as it is.

// "[[Folder/Note|Alias]]" -> "Folder/Note"
export function linkpathOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = value.match(/^\s*\[\[([^\]|#]+)/);
  return m ? m[1].trim() : null;
}

export function addLinkTo(fm: Record<string, unknown>, key: string, link: string, same: (linkpath: string) => boolean): boolean {
  const cur = fm[key];
  const has = (v: unknown) => { const p = linkpathOf(v); return p !== null && same(p); };
  if (cur === undefined || cur === null || cur === "") fm[key] = [link];
  else if (Array.isArray(cur)) { if (cur.some(has)) return false; cur.push(link); }
  else { if (has(cur)) return false; fm[key] = [cur, link]; }
  return true;
}

// keepEmpty: an emptied list stays when another plugin (Metadata Menu) owns the field.
export function removeLinkFrom(fm: Record<string, unknown>, key: string, same: (linkpath: string) => boolean, keepEmpty = false): boolean {
  const cur = fm[key];
  const has = (v: unknown) => { const p = linkpathOf(v); return p !== null && same(p); };
  if (Array.isArray(cur)) {
    const kept = cur.filter((v) => !has(v));
    if (kept.length === cur.length) return false;
    if (kept.length || keepEmpty) fm[key] = kept;
    else delete fm[key];
    return true;
  }
  if (has(cur)) { delete fm[key]; return true; }
  return false;
}

// Moves a link to another property in one go. Nothing changes when the old property does not hold it.
export function changeLinkKey(fm: Record<string, unknown>, oldKey: string, newKey: string, link: string, same: (linkpath: string) => boolean, keepEmptyOld = false): boolean {
  if (oldKey === newKey || !removeLinkFrom(fm, oldKey, same, keepEmptyOld)) return false;
  addLinkTo(fm, newKey, link, same);
  return true;
}

// keepEmpty: the property stays, without text, when another plugin (Metadata Menu) owns it.
export function setSummaryIn(fm: Record<string, unknown>, key: string, value: string, keepEmpty = false) {
  const text = value.trim();
  if (text) fm[key] = text;
  else if (!keepEmpty) delete fm[key];
  else if (key in fm) fm[key] = "";
}

// Why a new note cannot have this name, or null. Links break on the second half of the list, file systems on the first.
export function noteNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Give the note a name.";
  if (n.startsWith(".")) return "A note name cannot start with a dot.";
  const bad = n.match(/[\\/:*?"<>|#^[\]]/);
  return bad ? `A note name cannot contain ${bad[0]}` : null;
}

// "#Magic/Fire " -> "Magic/Fire", or null for what Obsidian does not take as a tag.
export function cleanTag(raw: string): string | null {
  const t = raw.trim().replace(/^#+/, "");
  return t && !/^\d+$/.test(t) && !/[\s#,.:;!?"'`()[\]{}<>|\\@$%^&*+=~]/.test(t) ? t : null;
}

// Only the tags property; tags in the text of a note are not in here.
export function tagsIn(fm: Record<string, unknown> | undefined): string[] {
  const v = fm?.tags;
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : [];
  return list.filter((t) => t != null).map((t) => String(t).replace(/^#/, "")).filter(Boolean);
}

export function changeTagsIn(fm: Record<string, unknown>, add: string[], remove: string[], keepEmpty = false): boolean {
  const key = (t: string) => t.toLowerCase();
  const before = tagsIn(fm), gone = new Set(remove.map(key));
  const after = before.filter((t) => !gone.has(key(t)));
  for (const t of add) if (!after.some((x) => key(x) === key(t))) after.push(t);
  if (after.length === before.length && after.every((t, i) => t === before[i])) return false;
  if (after.length || keepEmpty) fm.tags = after;
  else delete fm.tags;
  return true;
}

export interface Field { key: string; value: string; number: boolean }

// The properties that are one short text or number. Lists, links, switches and anything longer stay with the note.
// `wanted` are offered even when the note does not have them yet.
export function fieldsIn(fm: Record<string, unknown> | undefined, skip: Set<string>, wanted: string[]): Field[] {
  const own = Object.entries(fm ?? {}).filter(([k, v]) => !skip.has(k) && (Number.isFinite(v) || (typeof v === "string" && !/\[\[|\n/.test(v))));
  const missing = wanted.filter((k) => !skip.has(k) && !(k in (fm ?? {})));
  return [...own.map(([key, v]) => ({ key, value: String(v), number: typeof v === "number" })), ...missing.map((key) => ({ key, value: "", number: false }))];
}

// A number stays a number and a text stays a text, also one like "2.10". A new property takes the kind it looks like.
export function setFieldIn(fm: Record<string, unknown>, key: string, value: string, keepEmpty = false) {
  const text = value.trim();
  if (!text) { if (keepEmpty) fm[key] = null; else delete fm[key]; }
  else fm[key] = typeof fm[key] !== "string" && Number.isFinite(Number(text)) ? Number(text) : text;
}
