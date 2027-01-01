import { bounds, type Rect } from "./layout.ts";

export const MINIMAPS = ["auto", "always", "off"] as const;
export type MinimapMode = (typeof MINIMAPS)[number];

const W = 176, H = 116, MIN_H = 44;
const AUTO_FROM = 0.1; // "auto" shows the map once more than this share of the board is off screen

export interface Transform { scale: number; x: number; y: number }

// Fits the board into the map, centered, with some room around it.
export function minimapTransform(content: Rect, mapW: number, mapH: number, pad = 8): Transform {
  const w = Math.max(1, content.w), h = Math.max(1, content.h);
  const scale = Math.min((mapW - 2 * pad) / w, (mapH - 2 * pad) / h);
  return { scale, x: mapW / 2 - (content.x + content.w / 2) * scale, y: mapH / 2 - (content.y + content.h / 2) * scale };
}

export function minimapHitToWorld(px: number, py: number, t: Transform): [number, number] {
  return [(px - t.x) / t.scale, (py - t.y) / t.scale];
}

export function outsideShare(content: Rect, view: Rect): number {
  const area = content.w * content.h;
  if (!area) return 0;
  const w = Math.min(content.x + content.w, view.x + view.w) - Math.max(content.x, view.x);
  const h = Math.min(content.y + content.h, view.y + view.h) - Math.max(content.y, view.y);
  return 1 - (Math.max(0, w) * Math.max(0, h)) / area;
}

// The cards are painted once per drawing of the board; moving around only moves the frame.
export class Minimap {
  private el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private frame: HTMLElement;
  private content: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private transform: Transform = { scale: 1, x: 0, y: 0 };
  private count = 0;
  private dragging = false;

  constructor(root: HTMLElement, moveTo: (x: number, y: number) => void) {
    this.el = root.createDiv({ cls: "ct-minimap is-off", attr: { role: "img", "aria-label": "Map of the board: click or drag to move around" } });
    this.canvas = this.el.createEl("canvas");
    this.frame = this.el.createDiv("ct-minimap-view");
    const go = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      const [x, y] = minimapHitToWorld(e.clientX - r.left, e.clientY - r.top, this.transform);
      const c = this.content; // a drag can leave the map, but not the board
      moveTo(Math.min(c.x + c.w, Math.max(c.x, x)), Math.min(c.y + c.h, Math.max(c.y, y)));
    };
    this.el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.dragging = true;
      this.el.setPointerCapture(e.pointerId);
      go(e);
    });
    this.el.addEventListener("pointermove", (e) => { if (this.dragging) go(e); });
    for (const end of ["pointerup", "pointercancel"] as const) this.el.addEventListener(end, () => { this.dragging = false; });
  }

  draw(cards: { rect: Rect; main: boolean; paper?: string; frame?: boolean }[]) {
    this.count = cards.length;
    if (!cards.length) return;
    this.content = bounds(cards.map((c) => c.rect));
    const { w, h } = this.content;
    const height = Math.round(Math.min(H, Math.max(MIN_H, (W * h) / w))); // a wide board gets a low map
    const t = (this.transform = minimapTransform(this.content, W, height));
    this.canvas.style.height = `${height}px`;
    const dpr = this.el.win.devicePixelRatio || 1;
    this.canvas.width = W * dpr;
    this.canvas.height = height * dpr;
    const ctx = this.canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    const plain = getComputedStyle(this.el).color, accent = getComputedStyle(this.frame).borderTopColor;
    for (const { rect: r, main, paper, frame } of [...cards].sort((a, b) => Number(a.main) - Number(b.main))) {
      ctx.fillStyle = paper ?? (main ? accent : plain);
      ctx.globalAlpha = main ? 1 : frame ? 0.25 : paper ? 0.8 : 0.55;
      ctx.fillRect(r.x * t.scale + t.x, r.y * t.scale + t.y, Math.max(2, r.w * t.scale), Math.max(2, r.h * t.scale));
    }
  }

  sync(view: Rect, mode: MinimapMode) {
    // While it is dragged the map stays, even when the whole board comes into view.
    const on = this.dragging || (this.count > 1 && (mode === "always" || (mode === "auto" && outsideShare(this.content, view) > AUTO_FROM)));
    this.el.toggleClass("is-off", !on);
    if (!on) return;
    const t = this.transform;
    Object.assign(this.frame.style, { left: `${view.x * t.scale + t.x}px`, top: `${view.y * t.scale + t.y}px`, width: `${view.w * t.scale}px`, height: `${view.h * t.scale}px` });
  }
}
