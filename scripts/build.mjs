// Bundles with the WebAssembly build of esbuild, so nothing is compiled per system.
import * as esbuild from "esbuild-wasm";
import { readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The WebAssembly bundler crashes printing to a file, so messages are printed here.
async function bundle(options) {
  const { warnings } = await esbuild.build(options);
  for (const warning of warnings) console.warn(`${warning.text} (${warning.location?.file}:${warning.location?.line})`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tests = process.argv.includes("--tests");
const entryPoints = tests
  ? readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.ts")).map((f) => join(root, "test", f))
  : [];
rmSync(join(root, "dist"), { recursive: true, force: true });
await bundle({
  entryPoints: [join(root, "src", "main.ts"), ...entryPoints],
  outdir: join(root, "dist"), outbase: root, entryNames: "[dir]/[name]", outExtension: { ".js": ".mjs" },
  bundle: true, platform: "node", format: "esm", target: "node22", sourcemap: tests,
  external: ["@electric-sql/pglite"],
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: "silent",
});
