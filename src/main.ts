/** `pnpm --filter @workspace/ignis-hub start` */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { startHub } from "./hub";
import { assertOutsideRepository, isInitialised } from "./store";

const REMEMBERED = join(homedir(), ".ignis-hub.json");
const DEFAULT_DIR = join(homedir(), "IgnisHubData");

async function ask(question: string, hidden = false): Promise<string> {
  let muted = false;
  const output = new Writable({ write(chunk, _encoding, done) { if (!muted) process.stdout.write(chunk); done(); } });
  const lines = createInterface({ input: process.stdin, output, terminal: !!process.stdin.isTTY });
  const answer = new Promise<string>((done) => lines.question(question, done));
  muted = hidden;
  const value = await answer;
  lines.close();
  if (hidden) process.stdout.write("\n");
  return value.trim();
}

async function main() {
  const remembered = existsSync(REMEMBERED) ? (JSON.parse(readFileSync(REMEMBERED, "utf8")) as { dataDir?: string }).dataDir : undefined;
  let dataDir = process.env.IGNIS_HUB_DATA ?? remembered;
  if (!dataDir) dataDir = await ask(`Data folder [${DEFAULT_DIR}]: `) || DEFAULT_DIR;
  dataDir = resolve(dataDir.replace(/^~(?=$|[\\/])/, homedir()));
  assertOutsideRepository(dataDir);
  let password = process.env.IGNIS_HUB_PASSWORD;
  if (!isInitialised(dataDir) && !password) {
    password = await ask("Choose an administrator password (8 or more characters): ", true);
    if (await ask("Type it again: ", true) !== password) throw new Error("The two passwords did not match. Start again.");
  }
  const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));
  const started = performance.now();
  const hub = await startHub({
    dataDir, password, migrationsFolder: join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations"),
    port: number(process.env.IGNIS_HUB_PORT), adminPort: number(process.env.IGNIS_HUB_ADMIN_PORT),
  });
  if (!process.env.IGNIS_HUB_DATA) writeFileSync(REMEMBERED, JSON.stringify({ dataDir }));
  console.log(`Ignis Hub is running. Devices connect to port ${hub.port}.`);
  console.log(`Admin page (this computer only): http://127.0.0.1:${hub.adminPort}  (user name: admin)`);
  console.log(`Data folder: ${dataDir}`);
  process.send?.({ ready: true, port: hub.port, adminPort: hub.adminPort, startMs: Math.round(performance.now() - started) });
  void hub.admin.check().catch(() => {});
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
