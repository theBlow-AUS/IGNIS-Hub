/** The setup wizard's refusals, resuming, and the only commands it may run. */
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { startHub, type Hub } from "../src/hub";
import { addressProblem, exposesAdmin, installedTools, turnOnFunnel } from "../src/providers";
import { kill, root, startProcess, tempDir } from "./harness";
import { standIn } from "./stand-in";

const open: Hub[] = [];
after(async () => { for (const hub of open) await hub.close(); });
const PASSWORD = "wizard-password-1";

async function start(dataDir = tempDir(), extra: Partial<Parameters<typeof startHub>[0]> = {}) {
  const session = { token: "one-time-token-for-this-test" };
  const hub = await startHub({
    dataDir, migrationsFolder: join(root, "migrations"), port: 0, adminPort: 0, host: "127.0.0.1",
    setup: session, tools: {}, platform: "darwin", ...extra,
  });
  open.push(hub);
  return { hub, session, dataDir };
}
const close = async (hub: Hub) => { open.splice(open.indexOf(hub), 1); await hub.close(); };

function browser(hub: Hub) {
  const base = `http://127.0.0.1:${hub.adminPort}`;
  const jar: Record<string, string> = {};
  const request = async (path: string, form?: Record<string, string>, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, {
      method: form ? "POST" : "GET", redirect: "manual", ...(form && { body: new URLSearchParams(form) }),
      headers: { ...jar, ...(form && { origin: base }), ...headers },
    });
    const cookie = response.headers.get("set-cookie");
    if (cookie) jar.cookie = cookie.split(";")[0];
    return { status: response.status, location: response.headers.get("location"), body: await response.text() };
  };
  return Object.assign(request, { signIn: (password = PASSWORD) => { jar.authorization = `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`; } });
}

test("before a password, only the browser holding the one-time token gets in, and no device connects", async () => {
  const { hub, session } = await start();
  const admin = browser(hub);
  for (const path of ["/", "/setup", "/settings", "/setup?t=wrong"]) assert.equal((await admin(path)).status, 403, path);
  const device = `http://127.0.0.1:${hub.port}`;
  assert.equal((await fetch(`${device}/hub/v1/identity`)).status, 503);
  assert.equal((await fetch(`${device}/hub/v1`, { method: "POST", body: new Uint8Array(100) })).status, 503);

  // Forwarded requests are refused even with the token.
  assert.equal((await admin(`/setup?t=${session.token}`, undefined, { "x-forwarded-for": "203.0.113.9" })).status, 403);
  assert.equal((await admin(`/setup?t=${session.token}`)).location, "/setup");
  assert.equal((await browser(hub)(`/setup?t=${session.token}`)).status, 403, "the token works once");
  assert.equal((await admin("/setup")).status, 200);
  assert.equal((await admin("/settings")).location, "/setup");
  assert.equal((await admin("/setup/tailscale-on", {})).location, "/setup", "nothing is run before a password");
  assert.equal((await admin("/setup?step=7")).body.includes("Enter your name and badge"), false);
  assert.equal((await admin("/setup/skip", { step: "2" }, { origin: "https://elsewhere.example" })).status, 403);

  assert.equal((await admin("/setup/skip", { step: "3" })).status, 400, "the password cannot be skipped");
  assert.equal((await admin("/setup/administrator", { admin: "Sam", password: "short", again: "short" })).status, 400);
  assert.equal((await admin("/setup/administrator", { admin: "Sam", password: PASSWORD, again: "different-one" })).status, 400);
  assert.equal(hub.store.settings.passwordHash, undefined);
  assert.equal((await admin("/setup/administrator", { admin: "Sam", password: PASSWORD, again: PASSWORD })).location, "/setup?step=4");
  assert.equal((await admin("/setup")).status, 401, "the cookie is not a way round the password");
  assert.equal((await fetch(`${device}/hub/v1/identity`)).status, 200);
});

test("setup is left and resumed across a restart, and a set-up Hub is not shown it", async () => {
  const first = await start();
  const admin = browser(first.hub);
  await admin(`/setup?t=${first.session.token}`);
  await admin("/setup?step=2");
  await close(first.hub);

  const again = await start(first.dataDir);
  const second = browser(again.hub);
  assert.equal((await second("/setup")).status, 403, "a restart needs the new address");
  await second(`/setup?t=${again.session.token}`);
  assert.match((await second("/setup")).body, /2\. Organisation/);
  await second("/setup/administrator", { admin: "Sam", password: PASSWORD, again: PASSWORD });
  second.signIn();
  assert.equal((await second("/setup/connection", { choice: "netbird" })).location, "/setup?step=5");
  await second("/setup?step=5");
  assert.match((await second("/setup")).body, /5\. Set up the connection/);
  assert.match((await second("/")).body, /Not done yet/);
  await second("/setup/finish", {});
  assert.equal(again.hub.store.settings.setup!.finished, true);
  // Run again: nothing is lost, and the password boxes may stay empty.
  const hash = again.hub.store.settings.passwordHash;
  await second("/setup/administrator", { admin: "Sam B", password: "", again: "" });
  assert.equal(again.hub.store.settings.passwordHash, hash);
  assert.equal(again.hub.store.settings.setup!.connection, "netbird");
  assert.equal((await second("/setup/folder", { folder: tempDir() })).status, 400, "the folder is fixed once set up");
});

test("environment variables still start a Hub with no wizard", async () => {
  const dir = tempDir();
  const running = await startProcess(dir);
  assert.equal((running as { setupUrl?: string }).setupUrl, undefined);
  assert.doesNotMatch(running.output(), /setup\?t=/);
  assert.match(running.output(), /Ignis Hub 0\.1\.0/);
  assert.match(running.output(), /State +Running/);
  assert.match(running.output(), new RegExp(`Admin page +http://127\\.0\\.0\\.1:${running.adminPort}`));
  await kill(running.child, "SIGTERM");
});

test("the data folder can be changed only before a password, and only to a usable one", async () => {
  let moved: string | undefined;
  const { hub, session } = await start(tempDir(), { moveTo: (folder) => { moved = folder; } });
  const admin = browser(hub);
  await admin(`/setup?t=${session.token}`);
  assert.equal((await admin("/setup/folder", { folder: "relative/place" })).status, 400);
  assert.equal((await admin("/setup/folder", { folder: join(root, "data") })).status, 400, "not inside the source code");
  assert.equal(existsSync(join(root, "data")), false);
  assert.equal((await admin("/setup/folder", { folder: hub.store.dir })).location, "/setup?step=2");
  const next = join(tempDir(), "Hub data");
  assert.equal((await admin("/setup/folder", { folder: next })).status, 200);
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(moved, next);
});

async function setUp(tools: ReturnType<typeof standIn>["tools"], choice: string) {
  const { hub } = await start(tempDir(), { password: PASSWORD, tools });
  const admin = browser(hub);
  admin.signIn();
  await admin("/setup/connection", { choice });
  return { hub, admin };
}

test("commands run only when a button is pressed, and only the listed ones", async () => {
  const fake = standIn({ signedIn: true, https: true, funnel: false });
  const { hub, admin } = await setUp(fake.tools, "tailscale");
  for (const path of ["/", "/connection", "/setup?step=5", "/setup?step=6", "/setup?step=8"]) await admin(path);
  assert.deepEqual(fake.calls(), [], "looking at pages runs nothing");

  await admin("/setup/check-provider", { extra: "; rm -rf /" });
  let page = (await admin("/setup?step=5")).body;
  assert.match(page, /Funnel is allowed/);
  assert.ok(page.includes(`tailscale funnel --bg ${hub.port}`) || page.includes(`Tailscale funnel --bg ${hub.port}`), "the exact command is shown first");

  await admin("/setup/tailscale-on", {});
  page = (await admin("/setup?step=5")).body;
  assert.match(page, /href="https:\/\/login\.tailscale\.com\/f\/funnel\?node=abc"/);
  assert.equal(hub.store.settings.tailscaleUrl, undefined);

  fake.set({ funnel: true });
  await admin("/setup/tailscale-on", {});
  assert.equal(hub.store.settings.tailscaleUrl, "https://hub.example.ts.net", "nobody types the address");
  await admin("/setup/check-computer", {});
  assert.match((await admin("/setup?step=6")).body, /FileVault is on/);

  const allowed = [["tailscale", "status", "--json"], ["tailscale", "funnel", "status", "--json"], ["tailscale", "funnel", "--bg", String(hub.port)], ["pmset", "-g"], ["fdesetup", "status"]]
    .map((c) => JSON.stringify(c));
  for (const call of fake.calls()) assert.ok(allowed.includes(JSON.stringify(call)), JSON.stringify(call));
});

test("the admin page's port is never shared, and sharing it is reported", async () => {
  const fake = standIn({ signedIn: true, https: true, funnel: true, serving: "http://127.0.0.1:8788" });
  const { admin } = await setUp(fake.tools, "tailscale");
  assert.equal((await admin("/setup/tailscale-on", {})).status, 400);
  assert.ok(!fake.calls().some((c) => c.includes("--bg")));
  await admin("/check", {});
  for (const path of ["/", "/connection"]) assert.match((await admin(path)).body, /sharing the Hub’s ADMIN page/);
  await assert.rejects(turnOnFunnel(fake.tools, 8788, 9000), /admin page/);
  await assert.rejects(turnOnFunnel(fake.tools, 9000, 9000), /admin page/);
  assert.equal(exposesAdmin({ TCP: { 443: { TCPForward: "127.0.0.1:8788" } } }, 9100), true);
  assert.equal(exposesAdmin({ Web: { x: { Handlers: { "/": { Proxy: "http://127.0.0.1:87880" } } } } }, 9100), false);
});

test("an address the app cannot use is refused with the reason", async () => {
  for (const [value, reason] of [
    ["http://10.8.0.5:8787", /Android blocks/], ["http://hub.agency.example", /Android blocks/], ["https://hub.example.org:8788", /admin page/],
    ["https://user:pw@hub.example.org", /Enter only/], ["https://hub.example.org/path", /Enter only/], ["ftp://hub.example.org", /Enter only/], ["hub.example.org", /full address/],
  ] as const) assert.match(addressProblem(value, 8788)!, reason, value);
  for (const value of ["https://hub.example.org", "https://hub.agency.example:8443", "http://station-mac.local:8787"]) assert.equal(addressProblem(value, 8788), null, value);
  const { hub, admin } = await setUp({}, "vpn");
  assert.equal((await admin("/setup/address", { url: "http://10.8.0.5:8787" })).status, 400);
  assert.equal(hub.store.settings.tailscaleUrl, undefined);
  assert.equal((await admin("/setup/address", { url: "http://station.local:8787" })).status, 303);
  assert.match((await admin("/setup?step=5")).body, /VPNs do not carry it/);
  await admin("/setup/check-provider", {});
});

test("a missing program reads as not installed, and every system has instructions", async () => {
  assert.deepEqual(Object.keys(installedTools(process.platform === "win32" ? "darwin" : "win32")), []);
  for (const platform of ["darwin", "win32", "linux"] as const) {
    const { hub } = await start(tempDir(), { password: PASSWORD, platform });
    const admin = browser(hub);
    admin.signIn();
    for (const choice of ["wifi", "tailscale", "cloudflare", "vpn", "netbird"]) {
      await admin("/setup/connection", { choice });
      assert.equal((await admin("/setup?step=5")).status, 200, `${platform} ${choice}`);
    }
    await admin("/setup/connection", { choice: "cloudflare" });
    await admin("/setup/check-provider", {});
    assert.match((await admin("/setup?step=5")).body, /cloudflared is installed[\s\S]*It was not found/);
    assert.equal((await admin("/setup?step=6")).status, 200);
    await close(hub);
  }
  assert.ok(readdirSync(root).includes("assets"));
});
