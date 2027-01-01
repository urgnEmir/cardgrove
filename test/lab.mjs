// Isolated headless Obsidian driver over CDP, plus PNG pixel contrast measurement.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const B = "const plugin=app.plugins.plugins.cardgrove, board=app.workspace.getLeavesOfType('cardgrove-view')[0]?.view.board;";
export const card = (p) => `.ct-card[data-path="${p}"]`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tempDirs = new Set(), pids = new Set();
process.on("exit", () => {
  for (const pid of pids) try { process.kill(-pid, "SIGKILL"); } catch {}
  for (const d of tempDirs) try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
});
// Ctrl+C ends a process without that.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => process.exit(1));

export async function waitFor(fn, label = "condition", timeout = 5000, interval = 40) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) { if ((last = await fn())) return last; await sleep(interval); }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

// Bundles from src/ straight into a temp folder so the checkout's main.js is never touched.
export function buildBundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cardgrove-build-"));
  tempDirs.add(dir);
  const file = path.join(dir, "main.js");
  execFileSync(process.execPath, [path.join(ROOT, "esbuild.config.mjs"), `--outfile=${file}`], { cwd: ROOT, stdio: "pipe" });
  return { file, cleanup() { fs.rmSync(dir, { recursive: true, force: true }); tempDirs.delete(dir); } };
}

const CODES = { " ": ["Space", 32], "-": ["Minus", 189], "[": ["BracketLeft", 219], "]": ["BracketRight", 221], Enter: ["Enter", 13], Escape: ["Escape", 27], ArrowLeft: ["ArrowLeft", 37], ArrowUp: ["ArrowUp", 38], ArrowRight: ["ArrowRight", 39], ArrowDown: ["ArrowDown", 40], Delete: ["Delete", 46] };

// `data`: what the plugin finds in its data.json when it starts.
export async function lab(name, { bundle, size = [1500, 950], dpr = 1, data } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cardgrove-${name}-`));
  tempDirs.add(dir);
  const vault = path.join(dir, "vault"), plug = path.join(vault, ".obsidian/plugins/cardgrove");
  fs.cpSync(path.join(ROOT, "test/vault"), vault, { recursive: true });
  fs.mkdirSync(plug, { recursive: true });
  fs.copyFileSync(bundle, path.join(plug, "main.js"));
  for (const f of ["manifest.json", "styles.css"]) fs.copyFileSync(path.join(ROOT, f), path.join(plug, f));
  if (data !== undefined) fs.writeFileSync(path.join(plug, "data.json"), data);
  const cfg = JSON.stringify({ vaults: { lab0000000000001: { path: vault, ts: Date.now(), open: true } }, updateDisabled: true });
  for (const d of ["profile", "xdg/obsidian"]) { fs.mkdirSync(path.join(dir, d), { recursive: true }); fs.writeFileSync(path.join(dir, d, "obsidian.json"), cfg); }
  const cfgDir = path.join(os.homedir(), ".config/obsidian");
  const newest = fs.existsSync(cfgDir) && fs.readdirSync(cfgDir).filter((f) => /^obsidian-[\d.]+\.asar$/.test(f)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  if (newest) fs.copyFileSync(path.join(cfgDir, newest), path.join(dir, "profile", newest));

  const env = { ...process.env, XDG_CONFIG_HOME: `${dir}/xdg` };
  delete env.ELECTRON_RUN_AS_NODE; // Electron-based editors export this, which breaks launching Obsidian
  // The shell waits on a pipe that closes when this process ends, however it ends. A hidden Obsidian must never outlive its checks.
  const p = spawn("sh", ["-c", 'obsidian "$@" & read -r _; kill -KILL 0', "sh", `--user-data-dir=${dir}/profile`, "--ozone-platform=headless", "--remote-debugging-port=0", "--remote-allow-origins=*", "--disable-gpu"], { cwd: dir, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  pids.add(p.pid);
  let log = "";
  p.stdout.on("data", (d) => (log += d));
  p.stderr.on("data", (d) => (log += d));
  const sockets = [], exited = new Promise((r) => p.once("exit", r));
  const close = async () => {
    for (const ws of sockets) try { ws.close(); } catch {}
    try { process.kill(-p.pid, "SIGKILL"); } catch {}
    pids.delete(p.pid);
    await Promise.race([exited, sleep(1500)]);
    fs.rmSync(dir, { recursive: true, force: true }); tempDirs.delete(dir);
  };

  let port;
  try { port = await waitFor(() => log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1], "DevTools port", 15000, 80); }
  catch { await close(); throw new Error(`Obsidian did not expose a debugging port: ${log.slice(-600)}`); }

  const targets = async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === "page"); } catch { return []; } };
  const connect = async (t) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    sockets.push(ws);
    await new Promise((r, f) => { ws.onopen = r; ws.onerror = f; });
    let id = 0;
    const pending = new Map(), errors = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
      else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
      else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map((a) => a.value ?? a.description).join(" "));
    };
    const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: size[0], height: size[1], deviceScaleFactor: dpr, mobile: false });
    const run = async (code) => {
      const r = await send("Runtime.evaluate", { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? "eval failed");
      return r.result?.result?.value;
    };
    const wait = (code, label, timeout = 5000) => waitFor(() => run(code), label, timeout);
    const at = (sel, n = 0) => run(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.getBoundingClientRect().width)[${n}]; if(!e) return null; const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,l:r.left,t:r.top,w:r.width,h:r.height}`);
    const ev = (type, q, extra = {}) => send("Input.dispatchMouseEvent", { type, x: q.x, y: q.y, button: "left", clickCount: 1, ...extra });
    // `to` may be a selector so dragging near the pane edge follows the target while the board pans.
    const drag = async (a, to, mods = 0, step = 12) => {
      let q = { x: a.x, y: a.y };
      await ev("mouseMoved", q, { button: "none" }); await sleep(25); await ev("mousePressed", q, { buttons: 1, modifiers: mods });
      for (let i = 0; i < 140; i++) {
        const b = typeof to === "string" ? await at(to) : to, dx = b.x - q.x, dy = b.y - q.y, d = Math.hypot(dx, dy);
        if (d < 1.5) break;
        const s = Math.min(d, step);
        q = { x: q.x + (dx / d) * s, y: q.y + (dy / d) * s };
        await ev("mouseMoved", q, { buttons: 1, modifiers: mods }); await sleep(6);
      }
      await sleep(25); await ev("mouseReleased", q, { modifiers: mods });
    };
    const click = async (q, n = 1, extra = {}) => { await ev("mouseMoved", q, { button: "none" }); for (let i = 1; i <= n; i++) { await ev("mousePressed", q, { buttons: 1, clickCount: i, ...extra }); await ev("mouseReleased", q, { clickCount: i, ...extra }); } };
    const key = async (k, mods = 0) => {
      const [code, vk] = CODES[k] ?? (/^[a-z]$/i.test(k) ? [`Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0)] : /^\d$/.test(k) ? [`Digit${k}`, k.charCodeAt(0)] : [k, k.charCodeAt(0)]);
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(k.length === 1 && !(mods & 7) && { text: k }) });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers: mods }); await sleep(15);
    };
    const type = async (s) => { for (const ch of s) await key(ch); };
    const shot = async (clip) => { const r = await send("Page.captureScreenshot", { format: "png", ...(clip && { clip }) }); if (!r.result?.data) throw new Error(`screenshot failed: ${JSON.stringify(r.error)}`); return Buffer.from(r.result.data, "base64"); };
    const spots = (n = 1) => run(`const v=document.querySelector('.ct-viewport').getBoundingClientRect(), out=[]; for(let fy=0.14;fy<0.9;fy+=0.06) for(let fx=0.06;fx<0.94;fx+=0.04){const p={x:v.left+v.width*fx,y:v.top+v.height*fy}; const ok=[[0,0],[-135,-95],[135,95],[-135,95],[135,-95]].every(([a,b])=>document.elementFromPoint(p.x+a,p.y+b)?.classList?.contains('ct-viewport')); if(ok&&out.every(q=>Math.hypot(q.x-p.x,q.y-p.y)>280)) out.push(p); if(out.length>=${n}) return out;} return out;`);
    // A new window gets its size a moment later, and the board fits itself to it.
    const steady = async () => { for (let same = 0, last = ""; same < 5; await sleep(50)) { const now = await run("return innerWidth + document.querySelector('.ct-world')?.style.transform"); same = now === last && now.startsWith(size[0]) ? same + 1 : 0; last = now; } };
    return { send, run, wait, at, ev, drag, click, key, type, shot, spots, steady, errors };
  };

  try {
    const t = await waitFor(async () => (await targets()).find((x) => x.url.startsWith("app://obsidian.md/index")), "main window", 15000, 100);
    const c = await connect(t);
    await c.wait("return !!window.app?.workspace?.layoutReady", "layoutReady", 15000);
    const base = await c.run("return app.vault.adapter.getBasePath()");
    if (base !== vault) throw new Error(`Safety stop: Obsidian opened "${base}" instead of "${vault}"`);
    await c.run("await app.plugins.setEnable(true); await app.plugins.enablePluginAndSave('cardgrove'); return 1");
    for (let i = 0; i < 12 && await c.run("return document.querySelectorAll('.modal-container').length"); i++) { await c.key("Escape"); await sleep(120); }
    await c.wait("return (app.plugins.plugins.cardgrove?.notes?.size ?? 0) >= 20", "vault indexed", 10000);
    const popup = async () => connect(await waitFor(async () => (await targets()).find((x) => x.id !== t.id), "pop-out window", 8000, 80));
    const dataFile = path.join(plug, "data.json");
    return { ...c, dir, vault, plug, close, popup, read: (f) => fs.readFileSync(path.join(vault, f), "utf8"), data: () => JSON.parse(fs.readFileSync(dataFile, "utf8")), dataFile };
  } catch (e) { await close(); throw e; }
}

const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };

// Decodes an 8-bit non-interlaced RGB/RGBA PNG of a clipped text box and returns its WCAG contrast.
export function pngContrast(buf) {
  let w = 0, h = 0, ct = 6;
  const idat = [];
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i), type = buf.toString("ascii", i + 4, i + 8);
    if (type === "IHDR") { w = buf.readUInt32BE(i + 8); h = buf.readUInt32BE(i + 12); ct = buf[i + 17]; }
    else if (type === "IDAT") idat.push(buf.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(h * stride);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], s = y * (stride + 1) + 1, d = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[d + x - bpp] : 0, b = y ? out[d - stride + x] : 0, c = x >= bpp && y ? out[d - stride + x - bpp] : 0;
      out[d + x] = (raw[s + x] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0)) & 255;
    }
  }
  const lums = [];
  for (let i = 0; i < out.length; i += bpp) lums.push(0.2126 * lin(out[i]) + 0.7152 * lin(out[i + 1]) + 0.0722 * lin(out[i + 2]));
  lums.sort((a, b) => a - b);
  // Background fills most of a tight text box; the 2nd/98th percentiles sit inside solid glyph strokes at 3x scale.
  const n = lums.length, bg = lums[Math.floor(n * 0.5)], lo = lums[Math.floor(n * 0.02)], hi = lums[Math.floor(n * 0.98)];
  return Math.max((bg + 0.05) / (lo + 0.05), (hi + 0.05) / (bg + 0.05));
}
