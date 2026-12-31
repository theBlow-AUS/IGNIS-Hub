import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createHubClient, createKeyPair, deviceIdFor, parsePairingLink, toBase64Url,
  type HubClient, type HubFetch, type PairingDetails, type PhotoFile,
} from "@workspace/hub-core";

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, "..", "..");
export const PASSWORD = "test-password-123";
export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** Made-up Hub data, removed when the tests end so repeated runs cannot fill the disk. */
const made: string[] = [];
process.on("exit", () => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
export const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "ignis-hub-test-"));
  made.push(dir);
  return dir;
};

/** Every address contacted by the simulated devices and the Hub process. */
export const contacted: string[] = [];
export const recordingFetch: HubFetch = (url, init) => {
  contacted.push(url);
  return fetch(url, init as RequestInit);
};

export async function startProcess(dataDir: string, ports: { port: number; adminPort: number } = { port: 0, adminPort: 0 }) {
  const child = spawn(process.execPath, ["--require", join(root, "test", "record-network.cjs"), join(here, "..", "src", "main.mjs")], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...process.env, IGNIS_HUB_DATA: dataDir, IGNIS_HUB_PASSWORD: PASSWORD, IGNIS_HUB_NO_COMMANDS: "1",
      IGNIS_HUB_PORT: String(ports.port), IGNIS_HUB_ADMIN_PORT: String(ports.adminPort),
    },
  });
  let output = "";
  child.stdout!.on("data", (d) => { output += d; });
  child.stderr!.on("data", (d) => { output += d; });
  child.on("message", (m: { contacted?: string }) => { if (m.contacted) contacted.push(m.contacted); });
  const ready = await new Promise<{ port: number; adminPort: number; startMs: number }>((done, fail) => {
    child.on("message", (m: any) => { if (m.ready) done(m); });
    child.on("exit", (code) => fail(new Error(`Hub exited ${code}: ${output}`)));
  });
  return { child, dataDir, ...ready, output: () => output };
}
export type Running = Awaited<ReturnType<typeof startProcess>>;

export function kill(child: ChildProcess, signal: NodeJS.Signals = "SIGKILL") {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((done) => { child.once("exit", () => done()); child.kill(signal); });
}

export function ask<T>(child: ChildProcess, type: string): Promise<T> {
  return new Promise((done) => {
    const listen = (m: any) => { if (!m.contacted && !m.ready) { child.off("message", listen); done(m as T); } };
    child.on("message", listen);
    child.send({ type });
  });
}

export function admin(adminPort: number, path: string, options: {
  form?: Record<string, string>; password?: string | null; headers?: Record<string, string>; host?: string;
} = {}): Promise<{ status: number; body: string; location?: string }> {
  const password = options.password === undefined ? PASSWORD : options.password;
  const body = options.form && new URLSearchParams(options.form).toString();
  return new Promise((done, fail) => {
    const req = request({
      host: options.host ?? "127.0.0.1", port: adminPort, path, method: body === undefined ? "GET" : "POST", timeout: 3000,
      headers: {
        ...(password && { authorization: `Basic ${Buffer.from(`admin:${password}`).toString("base64")}` }),
        ...(body !== undefined && { "content-type": "application/x-www-form-urlencoded", origin: `http://127.0.0.1:${adminPort}` }),
        ...options.headers,
      },
    }, (res) => {
      let text = "";
      res.on("data", (d) => { text += d; });
      res.on("end", () => done({ status: res.statusCode!, body: text, location: res.headers.location }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", fail);
    req.end(body);
  });
}

export const setupLink = async (hub: Running) => (await ask<{ link: string }>(hub.child, "setup-link")).link;

/** A pairing link pointed at loopback (or a test proxy), as if it were the LAN. */
export function atLoopback(link: string, port: number): PairingDetails {
  return { ...parsePairingLink(link), a: [`http://127.0.0.1:${port}`], t: undefined };
}

export function device(details: PairingDetails, name: string, badge: string, fetcher: HubFetch = recordingFetch, now?: () => number, key = createKeyPair()) {
  const client: HubClient = createHubClient({ device: key, hubKey: details.k, addresses: { local: details.a }, fetch: fetcher, now });
  return {
    key, client, name, badge, id: deviceIdFor(key.publicKey), publicKey: toBase64Url(key.publicKey),
    enrol: (code = details.c) => client.json<{ deviceId: string; status: string }>("POST", "/enrol",
      { setupCode: code, name, badge, deviceName: `${name}'s device` }),
  };
}
export type Device = ReturnType<typeof device>;

export async function connect(hub: Running, name: string, badge: string, fetcher?: HubFetch) {
  const joined = device(atLoopback(await setupLink(hub), hub.port), name, badge, fetcher);
  await joined.enrol();
  await admin(hub.adminPort, "/approve", { form: { device: joined.id } });
  return joined;
}

export const publish = (lead: Device, caseSnapshot: object, allowedRole = "assisting") =>
  lead.client.json<{ shareToken: string; version: number; expiresAt: number }>("POST", "/api/cases/publish",
    { caseSnapshot, leadName: lead.name, leadBadgeId: lead.badge, allowedRole });

export const join_ = (who: Device, token: string) =>
  who.client.json<any>("POST", `/api/cases/join/${token}`, { investigatorName: who.name, badgeId: who.badge, role: "assisting" });

export const decide = (lead: Device, caseId: string, deviceId: string, decision: string) =>
  lead.client.json("POST", `/api/cases/${caseId}/members/${deviceId}`, { decision });

export const pull = (who: Device, caseId: string) =>
  who.client.json<{ caseSnapshot: any; version: number }>("GET", `/api/cases/${caseId}/snapshot`);

/** The raw reply, so tests can assert on refusals. */
export async function push(who: Device, snapshot: { id: string }, baseVersion: number, operationId: string = randomUUID()) {
  const result = await who.client.send("PUT", `/api/cases/${snapshot.id}/snapshot`,
    new TextEncoder().encode(JSON.stringify({ caseSnapshot: snapshot, badgeId: who.badge, authorName: who.name })),
    { "x-ignis-operation-id": operationId, "x-ignis-base-version": String(baseVersion) });
  return { status: result.status, data: JSON.parse(new TextDecoder().decode(result.bytes)) as any };
}

export function photo(ref: string, bytes: Uint8Array) {
  return {
    ref: ref as PhotoFile["ref"], sha256: sha256(bytes), size: bytes.length, ext: "jpg",
    read: async (offset: number, length: number) => bytes.subarray(offset, offset + length),
  };
}

export async function download(who: Device, caseId: string, file: PhotoFile): Promise<Buffer> {
  const out = Buffer.alloc(file.size);
  await who.client.downloadPhoto(caseId, file, 0, async (bytes, offset) => { out.set(bytes, offset); });
  return out;
}
