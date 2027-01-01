// Turns the board on screen into a PNG, with the styles Obsidian itself uses. No Obsidian imports.
const PAD = 32;
const MAX_SIDE = 16384; // what a canvas can hold
const MAX_AREA = 1e8; // pixels, about 400 MB while drawing

// Twice the normal size, or less when the picture would not fit in a canvas.
export function imageScale(w: number, h: number): number {
  return Math.min(2, MAX_SIDE / Math.max(w, h, 1), Math.sqrt(MAX_AREA / Math.max(w * h, 1)));
}

export function imageName(title: string): string {
  return `${title.replace(/[\\/:*?"<>|#^[\]]+/g, "-").replace(/^[.\s-]+|[.\s-]+$/g, "").slice(0, 100) || "Cardgrove"}.png`;
}

export type Load = (url: string) => Promise<Blob>; // reads a file the board shows, from this computer or from the web

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(r.result as string);
    r.onerror = () => fail(new Error("A picture could not be read"));
    r.readAsDataURL(blob);
  });
}

const fonts = new Map<string, Promise<string | null>>(); // font files never change while Obsidian runs, so each is read once

// Every style sheet as it was written; the browser's own copy of a rule can lose borders that use variables.
async function styles(doc: Document, load: Load): Promise<string> {
  const sheets = await Promise.all([...doc.styleSheets].filter((s) => !s.disabled).map(async (s) => {
    const own = s.ownerNode?.nodeName === "STYLE" ? s.ownerNode.textContent : "";
    if (own || !s.href) return { css: own ?? "", base: doc.baseURI };
    return { css: await (await load(s.href)).text(), base: s.href };
  }));
  // A picture cannot load files, so the fonts in use travel inside it.
  const used = new Set([...doc.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/["']/g, "")));
  return (await Promise.all(sheets.map(async ({ css, base }) => {
    for (const [face] of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
      const family = face.match(/font-family:\s*["']?([^;"'}]+)/)?.[1].trim();
      const url = face.match(/url\(\s*["']?(?!data:)([^"')]+)/)?.[1];
      if (!family || !url || !used.has(family)) continue;
      const href = new URL(url, base).href;
      if (!fonts.has(href)) fonts.set(href, load(href).then(dataUrl).catch(() => { fonts.delete(href); return null; }));
      const data = await fonts.get(href);
      if (data) css = css.replace(face, () => face.replace(/src:[^;}]+/, () => `src: url("${data}")`));
    }
    return css;
  }))).join("\n");
}

async function inlinePictures(from: HTMLElement, to: HTMLElement, load: Load) {
  const drawn = from.querySelectorAll("canvas");
  to.querySelectorAll("canvas").forEach((c, i) => {
    const img = createEl("img");
    img.className = c.className;
    for (const name of c.style) img.style.setProperty(name, c.style.getPropertyValue(name));
    Object.assign(img.style, { width: `${drawn[i].clientWidth}px`, height: `${drawn[i].clientHeight}px` });
    try { img.src = drawn[i].toDataURL(); } catch { return; } // a canvas with foreign pictures cannot be read
    c.replaceWith(img);
  });
  await Promise.all([...to.querySelectorAll("img, image")].map(async (el) => {
    const key = el.localName === "img" ? "src" : "href";
    const src = el.getAttribute(key) ?? el.getAttribute("xlink:href");
    el.removeAttribute("loading");
    el.removeAttribute("srcset");
    if (!src || src.startsWith("data:")) return;
    const data = await load(src).then(dataUrl).catch(() => null);
    if (data) el.setAttribute(key, data);
  }));
}

export async function drawBoard(viewport: HTMLElement, world: HTMLElement, zoom: number, load: Load): Promise<Blob> {
  const doc = viewport.ownerDocument; // a pop-out window has its own
  const zero = world.getBoundingClientRect();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const el of world.querySelectorAll(":scope > .ct-node:not(.ct-hint), :scope > .ct-edges path, :scope > .ct-ink path")) {
    const r = el.getBoundingClientRect();
    x0 = Math.min(x0, (r.left - zero.left) / zoom); x1 = Math.max(x1, (r.right - zero.left) / zoom);
    y0 = Math.min(y0, (r.top - zero.top) / zoom); y1 = Math.max(y1, (r.bottom - zero.top) / zoom);
  }
  const w = Math.ceil(x1 - x0 + 2 * PAD), h = Math.ceil(y1 - y0 + 2 * PAD);

  const copy = world.cloneNode(true) as HTMLElement;
  await inlinePictures(world, copy, load);
  copy.className = "ct-world";
  copy.style.setProperty("--ct-zoom", "1"); // the picture is drawn at full size
  copy.style.transform = `translate(${PAD - x0}px, ${PAD - y0}px)`;
  copy.querySelectorAll(".is-selected, .ct-find-active, .is-hi").forEach((n) => n.classList.remove("is-selected", "ct-find-active", "is-hi"));

  // The same elements around the board as on screen, so every rule still finds it. Only their own boxes are gone.
  let tree = viewport.cloneNode(false) as HTMLElement;
  tree.className = "ct-viewport ct-shot";
  tree.removeAttribute("style");
  tree.append(copy);
  for (let el = viewport.parentElement; el && el !== doc.documentElement; el = el.parentElement) {
    const shell = el.cloneNode(false) as HTMLElement;
    shell.classList.add("ct-shot-frame");
    shell.append(tree);
    tree = shell;
  }
  // ":not(#_)" weighs more than any class a theme may use.
  const size = `width: ${w}px !important; height: ${h}px !important;`;
  const css = `${await styles(doc, load)}
    .ct-shot:not(#_) { position: relative !important; ${size} }
    .ct-shot-frame:not(#_) { display: block !important; position: static !important; ${size} min-width: 0 !important; max-width: none !important; min-height: 0 !important; max-height: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important; transform: none !important; opacity: 1 !important; filter: none !important; overflow: hidden !important; contain: none !important; border-radius: 0 !important; box-shadow: none !important; }
    body.ct-shot-frame:not(#_) { background: var(--background-primary) !important; }
    *, *::before, *::after { animation: none !important; transition: none !important; }
    ::-webkit-scrollbar { display: none !important; }
    .ct-handle, .ct-hint, .ct-sticky-bar, .ct-sticky-size, .ct-sticky-dot, .ct-sgroup button, .ct-body button, .ct-fold-btn[aria-expanded="true"] { display: none !important; }`;

  const s = imageScale(w, h);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><style>${css.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</style><foreignObject width="${w}" height="${h}">${new XMLSerializer().serializeToString(tree)}</foreignObject></svg>`
    .replace(/[^\P{Cc}\t\n\r]/gu, ""); // control characters, which an SVG must not have
  const img = new Image();
  img.src = await dataUrl(new Blob([svg], { type: "image/svg+xml;charset=utf-8" })); // a blob: address would lock the canvas
  await img.decode();
  const canvas = createEl("canvas");
  canvas.width = Math.round(w * s);
  canvas.height = Math.round(h * s);
  const c = canvas.getContext("2d")!;
  c.fillStyle = doc.body.classList.contains("theme-light") ? "#fff" : "#111"; // under themes that let the window shine through
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("The picture is too large"))), "image/png"));
}
