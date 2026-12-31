/** `pnpm start` */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, toBase64Url } from "@workspace/hub-core";
import pkg from "../package.json";
import type { SetupSession } from "./admin";
import { startHub, type Hub } from "./hub";
import { openBrowser, type Platform } from "./providers";
import { assertOutsideRepository } from "./store";

const REMEMBERED = join(homedir(), ".ignis-hub.json");
const DEFAULT_DIR = join(homedir(), "IgnisHubData");

async function main() {
  const fixed = process.env.IGNIS_HUB_DATA;
  const remembered = existsSync(REMEMBERED) ? (JSON.parse(readFileSync(REMEMBERED, "utf8")) as { dataDir?: string }).dataDir : undefined;
  const dataDir = resolve((fixed ?? remembered ?? DEFAULT_DIR).replace(/^~(?=$|[\\/])/, homedir()));
  assertOutsideRepository(dataDir);
  const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));
  const session: SetupSession = { token: toBase64Url(randomBytes(18)) };
  const started = performance.now();
  let hub: Hub;
  /** True while this run made the folder and nothing has been set up in it. */
  let madeHere = false;

  async function start(folder: string, ports?: { port: number; adminPort: number }) {
    const made = !existsSync(folder);
    hub = await startHub({
      dataDir: folder, password: process.env.IGNIS_HUB_PASSWORD, setup: session,
      migrationsFolder: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations"),
      port: ports?.port ?? number(process.env.IGNIS_HUB_PORT), adminPort: ports?.adminPort ?? number(process.env.IGNIS_HUB_ADMIN_PORT),
      // Tests, and anyone who prefers it, can stop the buttons running any program.
      ...(process.env.IGNIS_HUB_NO_COMMANDS && { tools: {} }),
      ...(!fixed && { moveTo: (next: string) => void move(next) }),
    });
    madeHere = made;
    if (!fixed) writeFileSync(REMEMBERED, JSON.stringify({ dataDir: folder }));
  }

  async function move(folder: string) {
    const from = hub.store.dir;
    const ports = { port: hub.port, adminPort: hub.adminPort };
    const unused = madeHere && !hub.store.settings.passwordHash;
    await hub.close();
    try {
      await start(folder, ports);
      // Only ever the folder this run made a moment ago and nobody set up.
      if (unused) rmSync(from, { recursive: true, force: true });
      console.log(`Data folder changed to: ${folder}`);
    } catch (error) {
      console.error(`Could not use that folder: ${(error as Error).message}`);
      await start(from, ports);
    }
  }

  await start(dataDir);
  const settings = hub!.store.settings;
  const unfinished = !settings.passwordHash || (!!settings.setup && !settings.setup.finished);
  const admin = `http://127.0.0.1:${hub!.adminPort}`;
  const setupUrl = settings.passwordHash ? `${admin}/setup` : `${admin}/setup?t=${session.token}`;
  const state = !settings.passwordHash ? "Waiting to be set up. Devices cannot connect yet"
    : unfinished ? "Running. Setup is not finished" : "Running";
  console.log([
    "", `  Ignis Hub ${pkg.version} (preview: made-up cases only)`, "",
    `  Organisation  ${settings.name}`, `  State         ${state}`, `  Devices       port ${hub!.port}`,
    `  Admin page    ${admin}  (this computer only)`, `  Data folder   ${hub!.store.dir}`,
    ...(unfinished ? ["", "  To set up, open this address in a browser on this computer:", `  ${setupUrl}`] : []),
    "", "  Stop with Ctrl+C.", "",
  ].join("\n"));
  if (unfinished && !process.env.IGNIS_HUB_NO_COMMANDS && !process.env.IGNIS_HUB_NO_BROWSER) openBrowser(setupUrl, process.platform as Platform);
  process.send?.({ ready: true, port: hub!.port, adminPort: hub!.adminPort, startMs: Math.round(performance.now() - started), ...(unfinished && { setupUrl }) });
  void hub!.admin.check().catch(() => {});
  // Test harnesses ask for measurements and setup links over the process channel.
  process.on("message", (message: { type?: string }) => {
    if (message.type === "setup-link") void hub.admin.newSetupLink().then((link) => process.send?.({ link }));
    if (message.type === "memory") process.send?.({ rss: process.memoryUsage().rss, maxRss: process.resourceUsage().maxRSS * 1024 });
    if (message.type === "stop") void stop();
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await hub.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
