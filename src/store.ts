/** The data folder: single-process lock, settings, Hub key and embedded database. */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { createServer, connect, type Server } from "node:net";
import { dirname, join, resolve, sep } from "node:path";
import { createKeyPair, fromBase64Url, keyPairFromSecret, toBase64Url, type HubPolicy, type KeyPair } from "@workspace/hub-core";
import type { Logo } from "./organisation";
import * as schema from "./schema";

/** `passwordHash` is absent until setup has made one; nothing connects before then. */
export type HubSettings = {
  name: string; passwordSalt?: string; passwordHash?: string; adminName?: string;
  /** The address devices use from elsewhere, whichever provider gives it. */
  tailscaleUrl?: string; policy?: HubPolicy; logo?: Logo;
  internetCheck?: { address: string; at: number; reached: boolean };
  setup?: {
    step: number; finished?: boolean; skipped: number[]; connection?: "wifi" | "tailscale" | "cloudflare" | "vpn" | "netbird";
    running?: { sleep?: boolean; disk?: boolean };
  };
};
export type HubDatabase = ReturnType<typeof drizzle<typeof schema>>;
export type HubStore = {
  dir: string; db: HubDatabase; key: KeyPair; settings: HubSettings;
  saveSettings(): void; close(): Promise<void>;
};

/** Refuses a folder inside a source checkout, where case data could be committed. */
export function assertOutsideRepository(dir: string): void {
  let current = resolve(dir);
  while (!existsSync(current)) current = dirname(current);
  current = realpathSync(current);
  for (;;) {
    if (existsSync(join(current, ".git")) || existsSync(join(current, "pnpm-workspace.yaml"))) {
      throw new Error("Choose a data folder outside the source code folder.");
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

const alive = (port: number, token: string) => new Promise<boolean>((done) => {
  let reply = "";
  const socket = connect({ port, host: "127.0.0.1" });
  const finish = (value: boolean) => { socket.destroy(); done(value); };
  socket.setTimeout(2000, () => finish(false));
  socket.on("data", (data) => { reply += data; if (reply.length >= token.length) finish(reply === token); });
  socket.on("error", () => finish(false));
  socket.on("close", () => done(reply === token));
});

/**
 * One Hub per data folder. The holder answers on a loopback port named in the
 * lock file, so a lock left by a crash is recognised without trusting a PID.
 */
async function lockFolder(dir: string): Promise<() => void> {
  const file = join(dir, "hub.lock");
  const token = toBase64Url(randomBytes(18));
  const server: Server = createServer((socket) => { socket.on("error", () => {}); socket.end(token); });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  server.unref();
  const port = (server.address() as { port: number }).port;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ port, token }), { flag: "wx", mode: 0o600 });
      return () => { server.close(); try { unlinkSync(file); } catch { /* already gone */ } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let holder: { port: number; token: string } | undefined;
      try { holder = JSON.parse(readFileSync(file, "utf8")); } catch { /* half-written lock */ }
      if (holder && await alive(holder.port, holder.token)) break;
      try { renameSync(file, `${file}.stale`); } catch { /* another starter moved it */ }
    }
  }
  server.close();
  throw new Error("Another Ignis Hub is already using this data folder.");
}

function writeAtomically(file: string, value: string): void {
  writeFileSync(`${file}.tmp`, value, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

const hashPassword = (password: string, salt: string) => scryptSync(password, salt, 32);
export function setPassword(settings: HubSettings, password: string): void {
  if (password.length < 8) throw new Error("Choose an administrator password of at least 8 characters.");
  settings.passwordSalt = toBase64Url(randomBytes(16));
  settings.passwordHash = hashPassword(password, settings.passwordSalt).toString("base64");
}
export function passwordMatches(settings: HubSettings, password: string): boolean {
  if (!settings.passwordHash || !settings.passwordSalt) return false;
  return timingSafeEqual(hashPassword(password, settings.passwordSalt), Buffer.from(settings.passwordHash, "base64"));
}

export function isInitialised(dir: string): boolean {
  const file = join(dir, "settings.json");
  return existsSync(file) && !!(JSON.parse(readFileSync(file, "utf8")) as HubSettings).passwordHash;
}

/** `firstRun.password` sets a new Hub up at once; `setup` leaves that to the wizard. */
export async function openStore(dir: string, migrationsFolder: string, firstRun?: { password?: string; name?: string; setup?: boolean }): Promise<HubStore> {
  assertOutsideRepository(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const unlock = await lockFolder(dir);
  try {
    const settingsFile = join(dir, "settings.json");
    const keyFile = join(dir, "hub.key");
    if (!existsSync(keyFile)) writeAtomically(keyFile, toBase64Url(createKeyPair().secretKey));
    const fresh = !existsSync(settingsFile);
    const settings: HubSettings = fresh ? { name: firstRun?.name ?? "Ignis Hub" } : JSON.parse(readFileSync(settingsFile, "utf8"));
    if (!settings.passwordHash) {
      if (firstRun?.password) setPassword(settings, firstRun.password);
      else if (!firstRun?.setup) throw new Error("Choose an administrator password of at least 8 characters.");
      else settings.setup ??= { step: 1, skipped: [] };
      writeAtomically(settingsFile, JSON.stringify(settings));
    }
    const key = keyPairFromSecret(fromBase64Url(readFileSync(keyFile, "utf8").trim()));
    const client = new PGlite(join(dir, "database"));
    await client.waitReady;
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder });
    return {
      dir, db, key, settings,
      saveSettings: () => writeAtomically(settingsFile, JSON.stringify(settings)),
      close: async () => { await client.close(); unlock(); },
    };
  } catch (error) {
    unlock();
    throw error;
  }
}
