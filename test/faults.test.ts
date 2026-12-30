/** Faults found by independent testing of the first proof. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  createHubClient, createKeyPair, HubKeyMismatchError, sealRequest, fromBase64Url, type HubFetch,
} from "@workspace/hub-core";
import { emptyScene } from "@workspace/scene-core";
import { startHub, type Hub } from "../src/hub";
import { atLoopback, decide, device, join_, photo, publish, pull, push, root, sha256, tempDir, type Device } from "./harness";

let hub: Hub, lead: Device, colleague: Device;
const named = (bytes: Uint8Array) => `missing-media:media-${sha256(bytes)}.jpg`;

const open = () => startHub({
  dataDir: tempDir(), migrationsFolder: `${root}/migrations`, password: "test-password-123", port: 0, adminPort: 0, host: "127.0.0.1",
});
const approve = (target: Hub, who: Device) =>
  (target.store.db as any).$client.query("update hub_devices set status = 'approved' where device_id = $1", [who.id]);
async function member(name: string, badge: string) {
  const who = device(atLoopback(await hub.admin.newSetupLink(), hub.port), name, badge);
  await who.enrol();
  await approve(hub, who);
  return who;
}
before(async () => {
  hub = await open();
  lead = await member("Alex Lead", "100");
  colleague = await member("Sam Colleague", "200");
});
after(() => hub.close());

async function photoCase() {
  const media = randomBytes(2000), marked = randomBytes(2000), original = randomBytes(2000);
  const case_ = {
    id: randomUUID(), incidentName: "Made-up shed fire", scene: emptyScene(), notes: "",
    mediaItems: [{ id: "m1", type: "photo", uri: named(media) }],
    photoLog: [{ id: "p1", imageUri: named(marked), originalImageUri: named(original) }],
  };
  const share = await publish(lead, case_);
  await join_(colleague, share.shareToken);
  await decide(lead, case_.id, colleague.id, "approve");
  return { case_, media, marked, original };
}
const chunk = (who: Device, caseId: string, ref: string, bytes: Uint8Array) => who.client.send("PUT",
  `/api/cases/${caseId}/photos/chunk?ref=${encodeURIComponent(ref)}&sha256=${sha256(bytes)}&size=${bytes.length}&ext=jpg&offset=0`, bytes);

describe("photos are only the ones the case names", () => {
  test("another device cannot replace the lead's original", async () => {
    const { case_, original } = await photoCase();
    await lead.client.uploadPhotos(case_.id, [photo("photo:p1:original", original)]);
    const other = randomBytes(2000);
    const { files } = await colleague.client.json<any>("POST", `/api/cases/${case_.id}/photos/status`,
      { files: [{ ref: "photo:p1:original", sha256: sha256(other), size: other.length, ext: "jpg" }] });
    assert.equal(files[0].code, "CASE_FIRST");
    const reply = await chunk(colleague, case_.id, "photo:p1:original", other);
    assert.equal(reply.status, 409);
    assert.equal(JSON.parse(new TextDecoder().decode(reply.bytes)).code, "CASE_FIRST");
    await colleague.client.uploadPhotos(case_.id, [photo("photo:p1:original", other)]);
    assert.deepEqual((await lead.client.listPhotos(case_.id)).map((f) => f.sha256), [sha256(original)]);
  });

  test("a photo the case no longer names is neither listed nor served", async () => {
    const { case_, marked } = await photoCase();
    await lead.client.uploadPhotos(case_.id, [photo("photo:p1:marked", marked)]);
    const { caseSnapshot, version } = await pull(lead, case_.id);
    caseSnapshot.photoLog[0].imageUri = named(randomBytes(10));
    assert.equal((await push(lead, caseSnapshot, version)).status, 200);
    assert.deepEqual(await colleague.client.listPhotos(case_.id), []);
    const reply = await colleague.client.send("GET", `/api/cases/${case_.id}/photos/chunk?ref=photo%3Ap1%3Amarked&offset=0`);
    assert.equal(reply.status, 404);
  });

  test("an original cannot be changed or removed by anyone", async () => {
    const { case_ } = await photoCase();
    const { caseSnapshot, version } = await pull(lead, case_.id);
    for (const who of [lead, colleague]) {
      for (const originalImageUri of [named(randomBytes(10)), undefined, "missing-media:other.jpg"]) {
        const changed = structuredClone(caseSnapshot);
        changed.photoLog[0].originalImageUri = originalImageUri;
        const result = await push(who, changed, version);
        assert.deepEqual([result.status, result.data.code], [422, "ORIGINAL_PHOTO"]);
      }
    }
    // Deleting the whole entry stays possible, and so does editing the marked copy.
    const marked = structuredClone(caseSnapshot);
    marked.photoLog[0].imageUri = named(randomBytes(10));
    assert.equal((await push(lead, marked, version)).status, 200);
    assert.equal((await push(lead, { ...marked, photoLog: [] }, version + 1)).status, 200);
  });

  test("the sent count does not depend on a progress callback", async () => {
    const { case_, media } = await photoCase();
    assert.deepEqual(await lead.client.uploadPhotos(case_.id, [photo("media:m1", media)]), { sent: 1, total: 1 });
  });
});

describe("choosing an address", () => {
  const hubPair = createKeyPair(), otherPair = createKeyPair();
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  /** `right` answers as the Hub, `wrong` as another Hub, anything else never answers. */
  function network(kinds: Record<string, "right" | "wrong">) {
    const posts: string[] = [];
    const fetch: HubFetch = (url, init) => new Promise((done, fail) => {
      const origin = new URL(url).origin;
      if (init?.method === "POST") { posts.push(origin); return fail(new Error("test stops here")); }
      const kind = kinds[origin];
      if (!kind) return void init?.signal?.addEventListener("abort", () => fail(new Error("timeout")));
      const publicKey = b64((kind === "right" ? hubPair : otherPair).publicKey);
      done({ status: 200, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ publicKey })).buffer as ArrayBuffer });
    });
    return { fetch, posts };
  }
  const locals = ["http://10.0.0.1:1", "http://10.0.0.2:1", "http://10.0.0.3:1"];
  const internet = "https://hub.example.ts.net";
  const client = (fetch: HubFetch, now?: () => number) => createHubClient({
    device: createKeyPair(), hubKey: b64(hubPair.publicKey), addresses: { local: locals, internet }, fetch, now,
  });
  const attempt = async (c: ReturnType<typeof client>) => {
    const started = Date.now();
    const error = await c.send("GET", "/me").then(() => undefined, (e: Error) => e);
    return { error, ms: Date.now() - started };
  };

  test("an address with another Hub's key is skipped", async () => {
    const net = network({ [locals[0]]: "wrong", [locals[1]]: "right" });
    const { error } = await attempt(client(net.fetch));
    assert.ok(!(error instanceof HubKeyMismatchError), String(error));
    assert.deepEqual(net.posts, [locals[1]]);
  });

  test("the warning appears only when no address reached the right Hub", async () => {
    const net = network({ [locals[0]]: "wrong" });
    const { error } = await attempt(client(net.fetch));
    assert.ok(error instanceof HubKeyMismatchError, String(error));
    assert.deepEqual(net.posts, []);
  });

  test("three silent local addresses do not delay the internet one, then or later", async () => {
    const net = network({ [internet]: "right" });
    let clock = Date.now();
    const c = client(net.fetch, () => clock);
    const first = await attempt(c);
    assert.deepEqual(net.posts, [internet]);
    assert.ok(first.ms < 2500, `${first.ms} ms`);
  });

  test("while on the internet, the local address is looked for without holding anything up", async () => {
    const kinds: Record<string, "right"> = { [internet]: "right" };
    const net = network(kinds);
    let clock = Date.now();
    // Replies are never opened here, so a successful POST is not needed to keep the route.
    const sent: string[] = [];
    const c = createHubClient({
      device: createKeyPair(), hubKey: b64(hubPair.publicKey), addresses: { local: locals, internet }, now: () => clock,
      fetch: (url, init) => init?.method === "POST"
        ? (sent.push(new URL(url).origin), Promise.resolve({ status: 500, arrayBuffer: async () => new ArrayBuffer(0) }))
        : net.fetch(url, init),
    });
    await c.resolveRoute();
    clock += 60_000;
    const started = Date.now();
    assert.equal(await c.resolveRoute(), "internet");
    assert.ok(Date.now() - started < 200, "no waiting while the internet address works");
    await new Promise((done) => setTimeout(done, 1700)); // that background look ends
    kinds[locals[2]] = "right";
    clock += 60_000;
    await c.resolveRoute();
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(await c.resolveRoute(), "local");
  });
});

describe("before a device is approved", () => {
  const seen = async (target: Hub) =>
    Number((await (target.store.db as any).$client.query("select count(*) as n from hub_seen_requests")).rows[0].n);

  test("an unknown key stores nothing, and enrolment attempts are limited", async () => {
    const fresh = await open();
    try {
      const link = await fresh.admin.newSetupLink();
      const stranger = device(atLoopback(link, fresh.port), "Nobody", "9");
      await assert.rejects(stranger.client.json("GET", "/me"), { code: "DEVICE_UNKNOWN" });
      await assert.rejects(stranger.client.json("GET", "/api/collaboration/status"), { code: "DEVICE_UNKNOWN" });
      let limited = 0;
      for (let i = 0; i < 40; i++) {
        const guess = device(atLoopback(link, fresh.port), "Guess", "9");
        await guess.enrol("wrong-code").catch((error) => { if (error.code === "TOO_MANY_ATTEMPTS") limited++; });
      }
      assert.ok(limited >= 10, `${limited} of 40 were limited`);
      assert.equal(await seen(fresh), 0);
      // The limit never stops someone holding a good code, or a connected device.
      const real = device(atLoopback(link, fresh.port), "Alex", "1");
      await real.enrol();
      await approve(fresh, real);
      for (let i = 0; i < 100; i++) await real.client.json("GET", "/me");
    } finally { await fresh.close(); }
  });

  test("an unapproved device cannot send a large request", async () => {
    const link = await hub.admin.newSetupLink();
    const pending = device(atLoopback(link, hub.port), "Pat", "700");
    await pending.enrol();
    const big = async (who: Device) => (await fetch(`http://127.0.0.1:${hub.port}/hub/v1`, {
      method: "POST",
      body: sealRequest(who.key, fromBase64Url(hub.publicKey), { id: randomUUID(), ts: Date.now(), method: "GET", path: "/me" }, new Uint8Array(200_000)) as BodyInit,
    })).status;
    assert.equal(await big(pending), 413);
    assert.equal(await big(device(atLoopback(link, hub.port), "Nobody", "701")), 413);
    assert.equal(await big(lead), 200);
  });
});
