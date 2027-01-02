/** Starts the device listener and the loopback-only administrator page. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { eq, lt } from "drizzle-orm";
import {
  CLOCK_WINDOW_MS, DEFAULT_ADMIN_PORT, DEFAULT_PORT, HUB_PATH, openRequest, sealResponse, toBase64Url,
} from "@workspace/hub-core";
import { createAdmin, type SetupSession } from "./admin";
import { installedTools, type Platform, type Tools } from "./providers";
import { createApi, type HubReply } from "./api";
import { photoStore } from "./files";
import { localAddresses } from "./reach";
import { hubSeenRequestsTable } from "./schema";
import { openStore } from "./store";

const MAX_BODY = 24 * 1024 * 1024;
/** Enough to enrol or ask whether approval has been given. */
const UNAPPROVED_MAX_BODY = 16 * 1024;

export type HubOptions = {
  dataDir: string; migrationsFolder: string; password?: string; name?: string;
  /** The Hub's own pages: style, fonts and logo. Beside the migrations unless given. */
  assetsFolder?: string;
  port?: number; adminPort?: number; host?: string;
  /** Run the setup wizard if there is no password yet, opened with this one-time token. */
  setup?: SetupSession;
  /** Programs the administrator's buttons may run. Those installed, unless given. */
  tools?: Tools; platform?: Platform;
  /** Start again with another data folder, before setup has a password. */
  moveTo?: (dataDir: string) => void;
};

/**
 * `null` if the request is too large for whoever sent it. The device's public
 * key is in the clear at bytes 4 to 36, so the limit is known before the rest
 * is held in memory; opening the message then proves the sender has that key.
 */
async function readBody(req: IncomingMessage, isApproved: (deviceKey: Uint8Array) => Promise<boolean>) {
  let chunks: Buffer[] = [], size = 0, limit: number | undefined, tooLarge = false;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("too large");
    if (tooLarge) continue;
    chunks.push(chunk as Buffer);
    if (limit === undefined && size >= 36) {
      limit = await isApproved(Buffer.concat(chunks).subarray(4, 36)) ? MAX_BODY : UNAPPROVED_MAX_BODY;
    }
    if (size > (limit ?? UNAPPROVED_MAX_BODY)) { tooLarge = true; chunks = []; }
  }
  return tooLarge ? null : Buffer.concat(chunks);
}

const listen = (server: Server, port: number, host: string) => new Promise<number>((done, fail) => {
  server.once("error", fail).listen(port, host, () => done((server.address() as AddressInfo).port));
});

export async function startHub(options: HubOptions) {
  const store = await openStore(options.dataDir, options.migrationsFolder,
    { password: options.password, name: options.name, setup: !!options.setup });
  const photos = photoStore(store.dir);
  const api = createApi(store, photos);
  const publicKey = toBase64Url(store.key.publicKey);
  let port = 0, adminPort = 0;

  /** True the first time an ID is seen inside the clock window. */
  async function fresh(id: string): Promise<boolean> {
    const now = Date.now();
    const added = await store.db.insert(hubSeenRequestsTable).values({ id, at: now }).onConflictDoNothing().returning();
    return added.length === 1;
  }
  const prune = setInterval(() => {
    void store.db.delete(hubSeenRequestsTable).where(lt(hubSeenRequestsTable.at, Date.now() - 3 * CLOCK_WINDOW_MS)).catch(() => {});
  }, 60_000);
  prune.unref();

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    const plain = (status: number, value: unknown) =>
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
    // Devices cannot connect until setup has a password.
    if (!store.settings.passwordHash) return plain(503, { error: "This Hub is not set up yet." });
    if (req.method === "GET" && req.url === `${HUB_PATH}/identity`) return plain(200, { name: store.settings.name, publicKey });
    if (req.method !== "POST" || req.url !== HUB_PATH) return plain(404, { error: "Not found" });
    let opened: ReturnType<typeof openRequest>;
    try {
      const wire = await readBody(req, api.isApproved);
      if (!wire) return plain(413, { error: "too large" });
      opened = openRequest(store.key, wire);
    } catch { return plain(400, { error: "refused" }); }
    const { deviceKey, header, body, expired } = opened;
    let result: HubReply;
    if (expired) result = { status: 401, json: { code: "CLOCK", error: "Check the date and time on this device.", hubTime: Date.now() } };
    else {
      try {
        const request = { method: header.method, path: header.path, headers: header.headers ?? {}, body };
        result = await api.refuseUnknown(deviceKey, request)
          ?? (await fresh(header.id) ? await api.handle(deviceKey, request)
            : { status: 409, json: { code: "REPLAYED", error: "This request was already received." } });
      } catch (error) {
        // The error type only: messages can quote case content.
        console.error(`Request failed (${(error as Error).name}).`);
        result = { status: 500, json: { error: "The Hub could not complete this. Your work is saved on your device." } };
      }
    }
    const payload = result.bytes ?? new TextEncoder().encode(JSON.stringify(result.json ?? {}));
    const addresses = await api.isApproved(deviceKey)
      ? { local: localAddresses(port), internet: store.settings.tailscaleUrl ?? null }
      : undefined;
    const sealed = sealResponse(store.key, deviceKey, {
      id: header.id, ts: Date.now(), status: result.status, ...(addresses && { addresses }),
    }, payload);
    return res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" }).end(Buffer.from(sealed));
  }

  const server = createServer((req, res) => {
    serve(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  server.requestTimeout = 120_000;
  const platform = options.platform ?? (process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux");
  const admin = createAdmin(store, photos, {
    adminPort: () => adminPort, devicePort: () => port, assetsFolder: options.assetsFolder ?? join(options.migrationsFolder, "..", "assets"),
    setup: options.setup, platform, tools: options.tools ?? installedTools(platform), moveTo: options.moveTo,
  });
  try {
    port = await listen(server, options.port ?? DEFAULT_PORT, options.host ?? "0.0.0.0");
    adminPort = await listen(admin.server, options.adminPort ?? DEFAULT_ADMIN_PORT, "127.0.0.1");
  } catch (error) {
    server.close();
    await store.close();
    throw error;
  }

  return {
    store, port, adminPort, publicKey, admin,
    async close() {
      clearInterval(prune);
      for (const s of [server, admin.server]) { s.closeAllConnections(); s.close(); }
      await store.close();
    },
  };
}
export type Hub = Awaited<ReturnType<typeof startHub>>;
