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

if (tests) {
  // The app's Hub code with the phone's parts replaced, for end-to-end tests.
  const stub = (name) => join(root, "test", "stubs", `${name}.ts`);
  const app = join(root, "..", "artifacts", "ignis-app");
  const replaced = {
    "react-native": "react-native", "@react-native-async-storage/async-storage": "async-storage",
    "@/lib/secureStorage": "secure-storage", "expo-secure-store": "expo-secure-store", "expo-crypto": "expo-crypto",
    "expo/fetch": "expo-fetch", "@/lib/apiClientConfig": "api-config", "@/lib/exportManifest": "export-manifest",
    "expo-file-system/legacy": "file-system", "expo-file-system": "file-system",
  };
  await bundle({
    entryPoints: [join(root, "test", "app", "device.ts")], outfile: join(root, "dist", "test", "app-device.mjs"),
    bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "silent",
    // The phone app is not installed where only the Hub is tested.
    nodePaths: [join(root, "node_modules")],
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    plugins: [{
      name: "app-on-node",
      setup(build) {
        build.onResolve({ filter: /^(react-native|@react-native-async-storage\/async-storage|expo|expo-|@\/)/ }, (args) => {
          if (replaced[args.path]) return { path: stub(replaced[args.path]) };
          if (args.path.startsWith("@/")) return { path: join(app, `${args.path.slice(2)}.ts`) };
          return undefined;
        });
      },
    }],
  });
}
