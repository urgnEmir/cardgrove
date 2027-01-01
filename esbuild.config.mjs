import esbuild from "esbuild";
const watch = process.argv.includes("--watch");
const outfile = process.argv.find((a) => a.startsWith("--outfile="))?.slice(10) || "main.js";
const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  format: "cjs",
  target: "es2022",
  outfile,
  sourcemap: watch ? "inline" : false,
  logLevel: "info",
});
if (watch) await ctx.watch(); else { await ctx.rebuild(); await ctx.dispose(); }
