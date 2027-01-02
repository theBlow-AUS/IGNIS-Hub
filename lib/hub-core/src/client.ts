/** A device's side of the Hub protocol. Used by the app and by the Hub's tests. */
import { fromBase64Url, toBase64Url } from "./encoding";
import { CHUNK_BYTES, HUB_PATH, parseHubAddressUpdate, type PhotoFile } from "./protocol";
import { openResponse, randomBytes, sealRequest, type KeyPair } from "./secure";

export type HubFetch = (url: string, init?: {
  method?: string; headers?: Record<string, string>; body?: Uint8Array; signal?: AbortSignal;
}) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export type HubRoute = "local" | "internet";
export type HubAddresses = { local: string[]; internet?: string };

export class HubUnreachableError extends Error {
  override readonly name = "HubUnreachableError";
  constructor() { super("Hub not reachable. Your work is saved on this device"); }
}
export class HubKeyMismatchError extends Error {
  override readonly name = "HubKeyMismatchError";
  constructor() { super("Warning: the Hub's key is not the one you scanned. Nothing was sent. Check with your administrator."); }
}
export class HubRequestError extends Error {
  override readonly name = "HubRequestError";
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export type HubResult = { status: number; bytes: Uint8Array };

export type HubClientOptions = {
  device: KeyPair;
  hubKey: string;
  addresses: HubAddresses;
  fetch: HubFetch;
  onRoute?: (route: HubRoute | null) => void;
  /** Called only after a reply is authenticated with the already-trusted Hub key. */
  onAddresses?: (addresses: HubAddresses) => void | Promise<void>;
  /** The words shown for a refusal, by its code. */
  describe?: (code: string, error: string) => string;
  now?: () => number;
};

const PROBE_MS = 3000;
const INTERNET_PROBE_MS = 10_000;
/** How long a local address has to answer before a working internet one is used. */
const PREFER_LOCAL_MS = 1500;
const REQUEST_MS = 90_000;
/** How long a working address is used before the local one is tried again. */
const ROUTE_MS = 30_000;

export function createHubClient(options: HubClientOptions) {
  const hubKey = fromBase64Url(options.hubKey);
  const now = options.now ?? Date.now;
  let addresses: HubAddresses = { local: [...options.addresses.local], ...(options.addresses.internet && { internet: options.addresses.internet }) };
  let chosen: { url: string; route: HubRoute; at: number } | null = null;

  async function timed<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), ms);
    try { return await work(abort.signal); } finally { clearTimeout(timer); }
  }

  async function identity(url: string, ms: number): Promise<string | undefined> {
    try {
      return await timed(ms, async (signal) => {
        const response = await options.fetch(`${url}${HUB_PATH}/identity`, { signal });
        if (response.status !== 200) return undefined;
        const text = new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));
        return (JSON.parse(text) as { publicKey?: string }).publicKey;
      });
    } catch { return undefined; }
  }

  type Target = { url: string; route: HubRoute };

  /**
   * Tries every address at once. One with another Hub's key is passed over and
   * never sent anything but the question of which key it holds.
   */
  function probe(): Promise<Target> {
    const candidates: Target[] = [
      ...addresses.local.map((url) => ({ url, route: "local" as const })),
      ...(addresses.internet ? [{ url: addresses.internet, route: "internet" as const }] : []),
    ];
    return new Promise((done, fail) => {
      let internet: Target | undefined, wrongKey = false, settled = false, patient = true;
      let waiting = candidates.length, locals = addresses.local.length;
      const finish = (target?: Target) => {
        if (settled) return;
        settled = true;
        clearTimeout(preference);
        if (target) done(target);
        else fail(wrongKey ? new HubKeyMismatchError() : new HubUnreachableError());
      };
      const preference = setTimeout(() => { patient = false; if (internet) finish(internet); }, PREFER_LOCAL_MS);
      if (!candidates.length) finish();
      for (const candidate of candidates) {
        void identity(candidate.url, candidate.route === "local" ? PROBE_MS : INTERNET_PROBE_MS).then((key) => {
          waiting--;
          if (candidate.route === "local") locals--;
          if (key === options.hubKey) {
            if (candidate.route === "local") finish(candidate);
            else internet = candidate;
          } else if (key !== undefined) wrongKey = true;
          if (internet && (!patient || !locals)) finish(internet);
          else if (!waiting) finish();
        });
      }
    });
  }

  let looking: Promise<Target> | null = null;
  function look(): Promise<Target> {
    looking ??= probe().then((target) => {
      chosen = { ...target, at: now() };
      options.onRoute?.(target.route);
      return target;
    }, (error) => {
      chosen = null;
      options.onRoute?.(null);
      throw error;
    }).finally(() => { looking = null; });
    return looking;
  }

  async function address(): Promise<Target> {
    if (!chosen) return look();
    if (now() - chosen.at < ROUTE_MS) return chosen;
    if (chosen.route === "local") return look();
    // The internet address is working: look for the local one without waiting.
    chosen.at = now();
    void look().catch(() => {});
    return chosen;
  }

  async function send(method: string, path: string, body: Uint8Array = new Uint8Array(0), headers?: Record<string, string>): Promise<HubResult> {
    const target = await address();
    const id = toBase64Url(randomBytes(18));
    const wire = sealRequest(options.device, hubKey, { id, ts: now(), method, path, headers }, body);
    let status: number, reply: Uint8Array;
    try {
      ({ status, reply } = await timed(REQUEST_MS, async (signal) => {
        const response = await options.fetch(`${target.url}${HUB_PATH}`, {
          method: "POST", headers: { "content-type": "application/octet-stream" }, body: wire, signal,
        });
        return { status: response.status, reply: new Uint8Array(await response.arrayBuffer()) };
      }));
    } catch {
      chosen = null;
      options.onRoute?.(null);
      throw new HubUnreachableError();
    }
    if (status !== 200) { chosen = null; throw new HubUnreachableError(); }
    let opened: ReturnType<typeof openResponse>;
    try { opened = openResponse(options.device, hubKey, reply, id); }
    catch { chosen = null; throw new HubKeyMismatchError(); }
    if (opened.addresses !== undefined) {
      try {
        const update = parseHubAddressUpdate(opened.addresses);
        addresses = {
          // Loopback pairing is local to this computer; LAN discovery cannot replace it.
          local: addresses.local.length === 1 && addresses.local[0].startsWith("http://127.0.0.1:")
            ? addresses.local : update.local.length ? update.local : addresses.local,
          ...(Object.hasOwn(update, "internet")
            ? update.internet ? { internet: update.internet } : {}
            : addresses.internet ? { internet: addresses.internet } : {}),
        };
        await options.onAddresses?.({ local: [...addresses.local], internet: addresses.internet });
      } catch {
        // A malformed update never replaces a working address. The authenticated
        // response itself remains usable for this request.
      }
    }
    return { status: opened.status, bytes: opened.body };
  }

  const readJson = <T>(result: HubResult): T => JSON.parse(new TextDecoder().decode(result.bytes)) as T;

  const refusal = (status: number, code = "", error = "") =>
    new HubRequestError(status, code, options.describe?.(code, error) ?? error);

  async function json<T>(method: string, path: string, value?: unknown): Promise<T> {
    const result = await send(method, path, value === undefined ? undefined : new TextEncoder().encode(JSON.stringify(value)));
    const data = readJson<T & { code?: string; error?: string }>(result);
    if (result.status >= 400) throw refusal(result.status, data.code, data.error ?? "The Hub refused this request.");
    return data;
  }

  const casePath = (caseId: string) => `/api/cases/${encodeURIComponent(caseId)}`;

  /**
   * Sends whatever the Hub does not yet hold, a piece at a time, resuming from
   * what it already has. A photo counts as sent only when the Hub confirms it.
   */
  async function uploadPhotos(
    caseId: string,
    files: (PhotoFile & { read(offset: number, length: number): Promise<Uint8Array> })[],
    onProgress?: (sent: number, total: number) => void,
  ): Promise<{ sent: number; total: number }> {
    const total = files.length;
    const held = new Map<string, { received: number; complete: boolean; code?: string }>();
    for (let at = 0; at < files.length; at += 200) {
      const { files: found } = await json<{ files: { ref: string; received: number; complete: boolean; code?: string }[] }>(
        "POST", `${casePath(caseId)}/photos/status`,
        { files: files.slice(at, at + 200).map(({ ref, sha256, size, ext }) => ({ ref, sha256, size, ext })) });
      for (const entry of found) held.set(entry.ref, entry);
    }
    let sent = files.filter((f) => held.get(f.ref)?.complete).length;
    onProgress?.(sent, total);
    for (const file of files) {
      const state = held.get(file.ref);
      // Refused: the Hub's copy of the case does not name this content yet.
      if (!state || state.code || state.complete) continue;
      let offset = state.received, restarts = 0;
      for (;;) {
        const bytes = await file.read(offset, Math.min(CHUNK_BYTES, file.size - offset));
        const query = `ref=${encodeURIComponent(file.ref)}&sha256=${file.sha256}&size=${file.size}&ext=${file.ext}&offset=${offset}`;
        const result = await send("PUT", `${casePath(caseId)}/photos/chunk?${query}`, bytes);
        const data = readJson<{ received: number; complete: boolean; code?: string; error?: string }>(result);
        if (data.code === "PHOTO_DAMAGED" && restarts++ < 2) { offset = 0; continue; }
        // Left unsent: the case changed, or the file does not match its name.
        if (data.code === "CASE_FIRST" || data.code === "PHOTO_DAMAGED") break;
        if (result.status >= 400) throw refusal(result.status, data.code, data.error ?? "A photo was refused.");
        if (data.complete) {
          sent++;
          onProgress?.(sent, total);
          break;
        }
        if (data.received === offset && ++restarts > 3) throw new Error("A photo could not be sent. It will be tried again.");
        offset = data.received;
      }
    }
    return { sent, total };
  }

  /** Fetches one photo from `have` bytes onwards. The caller checks the SHA-256. */
  async function downloadPhoto(caseId: string, file: PhotoFile, have: number, write: (bytes: Uint8Array, offset: number) => Promise<void>) {
    let offset = have;
    while (offset < file.size) {
      const result = await send("GET", `${casePath(caseId)}/photos/chunk?ref=${encodeURIComponent(file.ref)}&sha256=${file.sha256}&offset=${offset}`);
      if (result.status !== 200 || !result.bytes.length) throw new HubRequestError(result.status, "PHOTO", "A photo could not be fetched.");
      await write(result.bytes, offset);
      offset += result.bytes.length;
    }
  }

  return {
    send, json, uploadPhotos, downloadPhoto,
    resolveRoute: () => address().then((target) => target.route),
    route: () => chosen?.route ?? null,
    listPhotos: (caseId: string) => json<{ photos: PhotoFile[] }>("GET", `${casePath(caseId)}/photos`).then((r) => r.photos),
    forgetRoute: () => { chosen = null; },
  };
}
export type HubClient = ReturnType<typeof createHubClient>;
