export const BUILTIN_COLORS: Record<string, string> = {
  parent: "color-mix(in oklab, var(--text-normal) 78%, transparent)",
  prerequisite: "oklch(0.68 0.17 25)",
  related: "oklch(0.72 0.02 270)",
  link: "color-mix(in oklab, var(--text-normal) 40%, transparent)",
};

// Hues that end up close are 8 or 13 places apart, so three steps of lightness tell those two apart.
const LIGHTNESS = [0.72, 0.82, 0.62];

// `order` lists the types as they were first seen. The golden angle keeps neighbours in it far apart, and a type
// added at the end moves none of the others. A type that is not listed gets a hue from its name.
export function typeColor(type: string, overrides: Record<string, string>, order: string[] = []): string {
  if (overrides[type]) return overrides[type];
  if (BUILTIN_COLORS[type]) return BUILTIN_COLORS[type];
  const at = order.indexOf(type);
  if (at >= 0) return `oklch(${LIGHTNESS[at % 3]} 0.14 ${Math.round((at * 137.508 + 195) % 360)})`;
  let h = 0;
  for (const ch of type) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return `oklch(0.72 0.14 ${h % 360})`;
}

export const DASHED = new Set(["related", "link"]);
export const ARROWED = new Set(["prerequisite"]);

export interface EdgeStyle { dashed?: boolean; arrow?: boolean } // only what differs from the default
export const isDashed = (type: string, styles: Record<string, EdgeStyle>) => styles[type]?.dashed ?? DASHED.has(type);
export const isArrowed = (type: string, styles: Record<string, EdgeStyle>) => styles[type]?.arrow ?? ARROWED.has(type);

// The golden angle keeps any number of classes apart, where hues made from their names can coincide.
export const classColor = (index: number) => `oklch(0.72 0.14 ${Math.round((index * 137.508) % 360)})`;

// Color inputs only take #rrggbb, so the automatic oklch colors are converted here.
export function oklchToHex(l: number, c: number, h: number): string {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
  return "#" + rgb.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(s * 255).toString(16).padStart(2, "0");
  }).join("");
}

// Colors that need the page to resolve them (variables, color-mix) return the fallback.
export function colorToHex(css: string, fallback = "#888888"): string {
  const s = css.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return "#" + [...s.slice(1)].map((x) => x + x).join("");
  const m = s.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/);
  return m ? oklchToHex(+m[1], +m[2], +m[3]) : fallback;
}
