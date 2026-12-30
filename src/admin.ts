/** The administrator page. Loopback only; it can look at cases but never edit them. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { eq, inArray } from "drizzle-orm";
import QRCode from "qrcode";
import { pairingLink, SETUP_CODE_TTL_MS, toBase64Url, randomBytes } from "@workspace/hub-core";
import { sha256Hex, type PhotoStore } from "./files";
import { checkAddress, localAddresses, type Reachability } from "./reach";
import { caseVersionsTable, hubDevicesTable, hubMembersTable, hubPhotosTable, hubSetupCodesTable } from "./schema";
import { passwordMatches, type HubStore } from "./store";

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (title: string, content: string) => `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px system-ui,sans-serif;max-width:860px;margin:24px auto;padding:0 16px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}form{display:inline}
pre{white-space:pre-wrap;word-break:break-all;background:#f4f4f4;padding:10px}svg{max-width:320px}</style><h1>${escape(title)}</h1>${content}`;

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** Refuses anything that did not come straight from a browser on this computer. */
export function isLocalAdminRequest(req: IncomingMessage, port: number): boolean {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  return LOOPBACK.has(req.socket.remoteAddress ?? "") && hosts.includes(req.headers.host ?? "")
    && !Object.keys(req.headers).some((h) => h.startsWith("x-forwarded-") || h.startsWith("tailscale-") || h === "forwarded");
}

export function createAdmin(store: HubStore, photos: PhotoStore, options: { adminPort: () => number; devicePort: () => number }) {
  const publicKey = toBase64Url(store.key.publicKey);
  let reach: Reachability[] = [];
  let link: { url: string; expires: number } | undefined;

  async function check() {
    const addresses = localAddresses(options.devicePort());
    reach = await Promise.all([
      ...addresses.map((a) => checkAddress(a, publicKey, false)),
      ...(store.settings.tailscaleUrl ? [checkAddress(store.settings.tailscaleUrl, publicKey, true)] : []),
    ]);
  }

  async function newSetupLink(): Promise<string> {
    const code = toBase64Url(randomBytes(18));
    const expires = Date.now() + SETUP_CODE_TTL_MS;
    await store.db.insert(hubSetupCodesTable).values({ digest: sha256Hex(code), expiresAt: expires });
    const url = pairingLink({
      v: 1, k: publicKey, a: localAddresses(options.devicePort()).slice(0, 8), c: code, n: store.settings.name,
      ...(store.settings.tailscaleUrl && { t: store.settings.tailscaleUrl }),
    });
    link = { url, expires };
    return url;
  }

  const button = (action: string, label: string, fields: Record<string, string> = {}) =>
    `<form method="post" action="${action}">${Object.entries(fields).map(([k, v]) =>
      `<input type="hidden" name="${k}" value="${escape(v)}">`).join("")}<button>${label}</button></form>`;

  async function home(): Promise<string> {
    const devices = await store.db.select().from(hubDevicesTable);
    const cases = await store.db.select().from(caseVersionsTable);
    const files = await store.db.select().from(hubPhotosTable);
    const used = await photos.bytesUsed();
    const qr = link && link.expires > Date.now()
      ? `${await QRCode.toString(link.url, { type: "svg", errorCorrectionLevel: "L" })}<p>Valid until ${escape(new Date(link.expires).toLocaleTimeString())}. One device only. Or paste this link into the app:</p><pre>${escape(link.url)}</pre>` : "";
    return page(store.settings.name, `
<h2>Connect a device</h2><p>In the app: Settings &gt; Ignis Hub (preview) &gt; Scan QR code.</p>${button("/setup-code", "Show a new QR code")}${qr}
<h2>Devices</h2><table><tr><th>Name (as typed, not verified)</th><th>Badge</th><th>Device</th><th>Status</th><th>Last seen</th><th></th></tr>
${devices.map((d) => `<tr><td>${escape(d.name)}</td><td>${escape(d.badgeId)}</td><td>${escape(d.deviceName)}<br><small>${escape(d.deviceId)}</small></td><td>${escape(d.status)}</td><td>${escape(new Date(d.lastSeenAt).toLocaleString())}</td><td>${
  d.status === "pending" ? button("/approve", "Approve", { device: d.deviceId }) : ""}${
  d.status !== "removed" ? button("/remove-ask", "Remove", { device: d.deviceId }) : button("/allow", "Allow again", { device: d.deviceId })}</td></tr>`).join("") || "<tr><td colspan=6>No devices yet.</td></tr>"}</table>
<p>Removing a device stops all further access straight away. Copies already on that device stay there. &ldquo;Allow again&rdquo; brings a removed device back with the cases it had, unless a lead has since removed it from one.</p>
<h2>Cases</h2><table><tr><th>Case</th><th>Lead</th><th>Changes</th><th>Photos held</th></tr>${cases.map((c) => {
  const snapshot = c.caseSnapshot as Record<string, unknown>;
  return `<tr><td><a href="/case?id=${encodeURIComponent(c.caseId)}">${escape(snapshot.incidentName || snapshot.title || c.caseId)}</a></td><td>${escape(c.leadName)}</td><td>${c.version}</td><td>${files.filter((f) => f.caseId === c.caseId).length}</td></tr>`;
}).join("") || "<tr><td colspan=4>No cases yet.</td></tr>"}</table>
<p>Storage used: ${(used / 1024 / 1024).toFixed(1)} MB</p>
<h2>Addresses</h2><form method="post" action="/tailscale"><label>Tailscale Funnel address <input name="url" size="45" placeholder="https://name.tailnet.ts.net" value="${escape(store.settings.tailscaleUrl)}"></label> <button>Save</button></form>
<table>${reach.map((r) => `<tr><td>${escape(r.address)}</td><td>${r.ok ? "Reachable" : "Not reachable"}</td><td>${escape(r.explanation)}</td></tr>`).join("") || "<tr><td>Not checked yet, or no network.</td></tr>"}</table>${button("/check", "Check addresses")}`);
  }

  async function viewCase(id: string): Promise<string | null> {
    const [found] = await store.db.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, id));
    if (!found) return null;
    const members = await store.db.select().from(hubMembersTable).where(eq(hubMembersTable.caseId, id));
    const devices = members.length ? await store.db.select().from(hubDevicesTable)
      .where(inArray(hubDevicesTable.deviceId, members.map((m) => m.deviceId))) : [];
    return page("Case (read only)", `<p><a href="/">Back</a></p><h2>Who has it</h2><ul>${members.map((m) =>
      `<li>${escape(devices.find((d) => d.deviceId === m.deviceId)?.name)}: ${escape(m.role)} (${escape(m.status)})</li>`).join("")}</ul>
<h2>Case details</h2><pre>${escape(JSON.stringify(found.caseSnapshot, null, 2))}</pre>`);
  }

  const readForm = async (req: IncomingMessage) => {
    let text = "";
    for await (const chunk of req) { text += chunk; if (text.length > 4096) throw new Error("too large"); }
    return new URLSearchParams(text);
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const port = options.adminPort();
    const send = (status: number, html: string, headers: Record<string, string> = {}) => res.writeHead(status, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", ...headers,
    }).end(html);
    if (!isLocalAdminRequest(req, port)) return send(403, "This page opens only on the Hub computer.");
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const password = basic ? Buffer.from(basic, "base64").toString().replace(/^[^:]*:/, "") : "";
    if (!password || !passwordMatches(store.settings, password)) {
      return send(401, "Administrator password required.", { "www-authenticate": 'Basic realm="Ignis Hub"' });
    }
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (req.method === "GET") {
      if (url.pathname === "/") return send(200, await home());
      if (url.pathname === "/case") {
        const html = await viewCase(url.searchParams.get("id") ?? "");
        return html ? send(200, html) : send(404, "Not found");
      }
      return send(404, "Not found");
    }
    // Another website must not be able to submit these forms using a saved password.
    if (req.method !== "POST" || req.headers.origin !== `http://${req.headers.host}`) return send(403, "Refused");
    const form = await readForm(req);
    const device = form.get("device") ?? "";
    if (url.pathname === "/setup-code") await newSetupLink();
    else if (url.pathname === "/approve") await setDevice(device, "approved");
    else if (url.pathname === "/remove-ask") {
      const [found] = await store.db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, device));
      return found ? send(200, page("Remove this device?", `<p><strong>${escape(found.name)}</strong>, badge ${escape(found.badgeId)}, ${escape(found.deviceName)}<br><small>${escape(found.deviceId)}</small></p>
<p>It will stop syncing straight away. You can allow it again later.</p>${button("/remove", "Yes, remove it", { device })} <a href="/">Cancel</a>`)) : send(404, "Not found");
    }
    else if (url.pathname === "/remove") await setDevice(device, "removed");
    else if (url.pathname === "/allow") await setDevice(device, "approved", true);
    else if (url.pathname === "/check") await check();
    else if (url.pathname === "/tailscale") {
      const value = (form.get("url") ?? "").trim().replace(/\/+$/, "");
      if (value && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(value)) return send(400, "Enter an address starting with https://");
      store.settings.tailscaleUrl = value || undefined;
      store.saveSettings();
      await check();
    } else return send(404, "Not found");
    return send(303, "", { location: "/" });
  }

  /** Only "Allow again" brings back a removed device, never a stale Approve button. */
  async function setDevice(deviceId: string, status: "approved" | "removed", again = false) {
    const [found] = await store.db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceId));
    if (!found || (found.status === "removed") !== again) return;
    await store.db.update(hubDevicesTable).set({ status }).where(eq(hubDevicesTable.deviceId, deviceId));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end("Something went wrong."); });
  });
  return { server, newSetupLink, check, reachability: () => reach };
}
