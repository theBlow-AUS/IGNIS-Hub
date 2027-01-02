/** The organisation's name and logo, and the rules for the Hub's own pages. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { after, before, test } from "node:test";
import { startHub, type Hub } from "../src/hub";
import { admin, atLoopback, device, PASSWORD, root, tempDir } from "./harness";

let hub: Hub;
before(async () => {
  hub = await startHub({ dataDir: tempDir(), migrationsFolder: join(root, "migrations"), password: PASSWORD, port: 0, adminPort: 0, host: "127.0.0.1" });
});
after(() => hub.close());

function png(width: number, height: number, padding = 0): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    ...(padding ? [chunk("teXt", Buffer.alloc(padding))] : []), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND", Buffer.alloc(0))]);
}
/** The smallest header a JPEG's size can be read from. */
const jpeg = (width: number, height: number) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9]);

const url = (path: string) => `http://127.0.0.1:${hub.adminPort}${path}`;
const auth = { authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}` };
async function upload(bytes: Buffer | null, fields: Record<string, string> = {}, name = "North Depot", type = "image/png") {
  const form = new FormData();
  form.set("name", name);
  if (bytes) form.set("logo", new Blob([new Uint8Array(bytes)], { type }), "logo.png");
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const response = await fetch(url("/organisation"), { method: "POST", body: form, redirect: "manual", headers: { ...auth, origin: url("") } });
  return { status: response.status, body: await response.text() };
}

test("a logo is a small PNG or JPEG by its content, never SVG", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  for (const [bytes, reason] of [
    [svg, /PNG or JPEG/], [Buffer.from("GIF89a-not-really"), /PNG or JPEG/], [png(8, 8).subarray(0, 30), /PNG or JPEG/],
    [png(1025, 4), /1025 by 4/], [jpeg(4, 3000), /4 by 3000/], [png(4, 4, 512 * 1024), /512 KB/], [png(4, 4, 700 * 1024), /512 KB/],
  ] as const) {
    const refused = await upload(bytes, {}, "Changed", "image/png");
    assert.equal(refused.status, 400);
    assert.match(refused.body, reason);
    assert.equal(hub.store.settings.logo, undefined);
  }
  assert.equal(hub.store.settings.name, "Ignis Hub", "a refused form changes nothing");
  assert.equal((await upload(jpeg(16, 16))).status, 303);
  assert.equal(hub.store.settings.logo!.type, "image/jpeg");
  assert.equal((await upload(png(64, 64))).status, 303);
  assert.equal(hub.store.settings.logo!.type, "image/png");
  assert.equal((await upload(null, {}, "   ")).status, 400);
});

test("only connected devices can fetch the name and logo, over the sealed channel", async () => {
  await upload(png(32, 32));
  const phone = device(atLoopback(await hub.admin.newSetupLink(), hub.port), "Alex", "1");
  await phone.enrol();
  await assert.rejects(phone.client.json("GET", "/api/hub/organisation"), { code: "DEVICE_PENDING" });
  await admin(hub.adminPort, "/approve", { form: { device: phone.id } });
  const found = await phone.client.json<any>("GET", "/api/hub/organisation");
  assert.equal(found.name, "North Depot");
  assert.equal(found.logo.type, "image/png");
  assert.deepEqual(Buffer.from(found.logo.data, "base64"), png(32, 32));
  const again = await phone.client.json<any>("GET", `/api/hub/organisation?logo=${found.logo.sha256}`);
  assert.equal(again.logo.data, undefined);
  const stranger = device(atLoopback(await hub.admin.newSetupLink(), hub.port), "Nobody", "2");
  await assert.rejects(stranger.client.json("GET", "/api/hub/organisation"), { code: "DEVICE_UNKNOWN" });
  assert.equal((await admin(hub.adminPort, "/organisation-logo", { password: null })).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${hub.port}/organisation-logo`)).status, 404);
});

test("pages use only the Hub's own files, with a strict policy", async () => {
  for (const path of ["/", "/devices", "/invites", "/cases", "/connection", "/settings"]) {
    const response = await fetch(url(path), { headers: auth });
    const html = await response.text();
    const csp = response.headers.get("content-security-policy")!;
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /img-src 'self';/);
    assert.ok(!/unsafe|https?:/.test(csp), csp);
    assert.ok(!/ style="| on[a-z]+="|<style|<script>/.test(html), `${path} has inline style or script`);
    // The source is a deliberate outbound navigation, never a resource.
    const source = '<a rel="noreferrer" href="https://github.com/theBlow-AUS/IGNIS-Hub">Source code</a>';
    assert.ok(html.includes(source));
    assert.match(html, /Ignis Hub v\d+\.\d+\.\d+ · AGPL-3.0-only/);
    for (const found of html.replace(source, "").matchAll(/(?:src|href)="([^"]*)"/g)) assert.match(found[1], /^[/#]/, `${path}: ${found[1]}`);
    assert.match(html, /aria-current="page"/);
    assert.match(html, /North Depot/);
  }
  for (const file of ["hub.css", "hub.js", "logo.png", "inter-400.ttf", "inter-600.ttf"]) assert.equal((await fetch(url(`/assets/${file}`))).status, 200, file);
  assert.equal((await fetch(url("/assets/../settings.json"), { headers: auth })).status, 404);
  assert.equal((await admin(hub.adminPort, "/assets/hub.css", { headers: { "x-forwarded-for": "203.0.113.5" } })).status, 403);
  assert.equal((await upload(null, { removeLogo: "yes" })).status, 303);
  assert.equal(hub.store.settings.logo, undefined);
});
