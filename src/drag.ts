// Moving cards by hand: where they end up, and following the pointer. No Obsidian imports, so it can be tested with node --test.
import type { Rect, Side } from "./layout";
import type { Point } from "./boards";

export function snapPoint(x: number, y: number, step = 20): Point {
  return [Math.round(x / step) * step, Math.round(y / step) * step];
}

// A card belongs to its group again as soon as its middle is over the frame.
export function insideFrame(card: Rect, frame: Rect): boolean {
  const x = card.x + card.w / 2, y = card.y + card.h / 2;
  return x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h;
}

// The side of `from` on which a box lies, judged by the wider of the two gaps.
export function sideOf(box: Rect, from: Rect): Side {
  const dx = box.x + box.w / 2 - from.x - from.w / 2, dy = box.y + box.h / 2 - from.y - from.h / 2;
  return Math.abs(dx) - from.w / 2 >= Math.abs(dy) - from.h / 2 ? (dx < 0 ? "left" : "right") : dy < 0 ? "top" : "bottom";
}

// How far something held by one point swings while it is carried: into the movement, and back past the middle when that stops.
export class Sway {
  angle = 0; // degrees
  private speed = 0;
  private pull = 0; // px per second, smoothed
  private readonly max: number;
  constructor(max: number) { this.max = max; }

  // `dx` px sideways in `dt` seconds.
  step(dx: number, dt: number): number {
    dt = Math.min(dt, 1 / 30); // after a pause it must not jump
    if (dt <= 0) return this.angle;
    this.pull += (dx / dt - this.pull) * Math.min(1, dt * 12);
    const to = Math.max(-this.max, Math.min(this.max, (this.pull / 1000) * this.max));
    this.speed += (180 * (to - this.angle) - 14 * this.speed) * dt;
    return (this.angle += this.speed * dt);
  }
}

const START = 5; // px before a press becomes a drag, so clicks and double clicks still work

// `end` always comes last, also after a press that never moved.
export interface DragSteps { start(): void; move(e: PointerEvent): void; frame(): void; drop(): void; cancel(): void; end(): void }

// Follows the pointer until it is let go. Returns how to break the drag off.
export function trackDrag(e: PointerEvent, on: DragSteps): () => void {
  const win = e.view ?? window; // a board in a pop-out window: only that window hears of the pointer
  let going = false, frame = 0;
  // Letting go would also count as a click on the card.
  const noClick = () => {
    const eat = (ev: MouseEvent) => { ev.preventDefault(); ev.stopPropagation(); };
    win.addEventListener("click", eat, { capture: true, once: true });
    win.setTimeout(() => win.removeEventListener("click", eat, true), 50);
  };
  const tick = () => { on.frame(); frame = win.requestAnimationFrame(tick); };
  const stop = () => {
    win.cancelAnimationFrame(frame);
    win.removeEventListener("pointermove", move);
    win.removeEventListener("pointerup", up);
    win.removeEventListener("pointercancel", cancel);
    win.removeEventListener("keydown", key, true);
  };
  const move = (ev: PointerEvent) => {
    if (!going) {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < START) return;
      going = true;
      on.start();
      frame = win.requestAnimationFrame(tick);
    }
    on.move(ev);
  };
  const up = () => { stop(); if (going) { noClick(); on.drop(); } on.end(); };
  const cancel = () => {
    stop();
    if (going) {
      on.cancel();
      // The button may still be held. Where it is not, as when the system took over a finger, the next press is a new one.
      win.addEventListener("pointerup", noClick, { once: true });
      win.addEventListener("pointerdown", () => win.removeEventListener("pointerup", noClick), { once: true, capture: true });
    }
    on.end();
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !going) return;
    ev.preventDefault();
    ev.stopPropagation();
    cancel();
  };
  win.addEventListener("pointermove", move);
  win.addEventListener("pointerup", up);
  win.addEventListener("pointercancel", cancel);
  win.addEventListener("keydown", key, true);
  return cancel;
}
