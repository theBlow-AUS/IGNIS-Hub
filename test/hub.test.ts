import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { CHUNK_BYTES, createHubClient, createKeyPair, HubKeyMismatchError, HubUnreachableError, parsePairingLink, toBase64Url } from "@workspace/hub-core";
import { addArea, addCustody, addEvidence, emptyScene, receiveScene, type SceneContext, type SceneData } from "@workspace/scene-core";
import { startHub } from "../src/hub";
import {
  admin, atLoopback, connect, contacted, decide, device, download, join_, kill, photo, publish, pull, push,
  recordingFetch, root, setupLink, sha256, startProcess, tempDir, type Device, type Running,
} from "./harness";

const context = (who: Device): SceneContext => ({
  actor: { id: `badge:${who.badge}`, name: who.name, badgeId: who.badge, deviceId: who.id },
  now: Date.now(), newId: () => randomUUID(),
});

/** The bytes each made-up case names, so uploads can match them. */
const photosOf = new Map<string, { media: Buffer; marked: Buffer; original: Buffer }>();
const named = (bytes: Uint8Array) => `missing-media:media-${sha256(bytes)}.jpg`;

function madeUpCase(who: Device, id: string = randomUUID()) {
  const photos = { media: randomBytes(CHUNK_BYTES * 4), marked: randomBytes(5000), original: randomBytes(CHUNK_BYTES) };
  photosOf.set(id, photos);
  let scene: SceneData = addArea(emptyScene(), context(who), { kind: "structure", label: "Made-up shed" }).scene;
  const added = addEvidence(scene, context(who), { description: "Made-up heater" });
  scene = addCustody(added.scene, context(who), added.id, {
    from: who.name, to: "Store", when: "2026-12-30T10:00", purpose: "Storage", place: "Depot", sealCondition: "Intact", notes: "",
  });
  return {
    id, incidentName: "Made-up shed fire", scene,
    mediaItems: [{ id: "m1", type: "photo", uri: named(photos.media) }],
    photoLog: [{ id: "p1", imageUri: named(photos.marked), originalImageUri: named(photos.original) }],
    notes: "",
  };
}

let hub: Running, lead: Device, colleague: Device;
const dataDir = tempDir();
let hubKey = "";

before(async () => {
  hub = await startProcess(dataDir);
  hubKey = parsePairingLink(await setupLink(hub)).k;
  lead = await connect(hub, "Alex Lead", "100");
  colleague = await connect(hub, "Sam Colleague", "200");
});
after(() => kill(hub.child, "SIGTERM"));

const restart = async () => { await kill(hub.child); hub = await startProcess(dataDir, { port: hub.port, adminPort: hub.adminPort }); };

/** Shares a fresh case from the lead to the colleague and approves them. */
async function sharedCase(role = "assisting") {
  const case_ = madeUpCase(lead);
  const share = await publish(lead, case_, role);
  await join_(colleague, share.shareToken);
  await decide(lead, case_.id, colleague.id, "approve");
  return { case_, share };
}

describe("sharing and syncing", () => {
  test("share, approve, join, edit both ways and photos both ways", async () => {
    const case_ = madeUpCase(lead);
    const share = await publish(lead, case_);
    assert.ok(share.expiresAt - Date.now() > 71 * 3_600_000 && share.expiresAt - Date.now() <= 72 * 3_600_000);

    const waiting = await join_(colleague, share.shareToken);
    assert.deepEqual(Object.keys(waiting).sort(), ["leadName", "pending"], "nothing about the case before approval");
    await assert.rejects(pull(colleague, case_.id), { status: 403 });
    await assert.rejects(colleague.client.listPhotos(case_.id), { status: 403 });

    const { members } = await lead.client.json<any>("GET", `/api/cases/${case_.id}/members`);
    const request = members.find((m: any) => m.status === "pending");
    assert.deepEqual([request.name, request.badgeId, request.deviceName], ["Sam Colleague", "200", "Sam Colleague's device"]);
    await decide(lead, case_.id, colleague.id, "approve");

    const joined = await join_(colleague, share.shareToken);
    assert.equal(joined.role, "assisting");
    assert.equal(joined.caseSnapshot.incidentName, "Made-up shed fire");
    assert.equal(joined.caseSnapshot.mediaItems[0].addedByDeviceId, lead.id);
    assert.equal(joined.caseSnapshot.scene.evidence[0].custody[0].by.deviceId, lead.id);

    const first = await push(colleague, { ...joined.caseSnapshot, notes: "from colleague" }, joined.version);
    assert.equal(first.status, 200);
    const atLead = await pull(lead, case_.id);
    assert.equal(atLead.caseSnapshot.notes, "from colleague");
    assert.equal((await push(lead, { ...atLead.caseSnapshot, notes: "from lead" }, atLead.version)).status, 200);
    assert.equal((await pull(colleague, case_.id)).caseSnapshot.notes, "from lead");

    const { media, marked, original } = photosOf.get(case_.id)!;
    const progress: string[] = [];
    assert.deepEqual(await lead.client.uploadPhotos(case_.id, [photo("media:m1", media), photo("photo:p1:marked", marked)],
      (sent, total) => progress.push(`${sent}/${total}`)), { sent: 2, total: 2 });
    assert.deepEqual(progress, ["0/2", "1/2", "2/2"]);
    await colleague.client.uploadPhotos(case_.id, [photo("photo:p1:original", original)]);

    for (const who of [lead, colleague]) {
      const files = await who.client.listPhotos(case_.id);
      assert.equal(files.length, 3);
      for (const [ref, bytes] of [["media:m1", media], ["photo:p1:marked", marked], ["photo:p1:original", original]] as const) {
        const found = files.find((f) => f.ref === ref)!;
        assert.equal(sha256(await download(who, case_.id, found)), sha256(bytes));
      }
    }
    const view = await admin(hub.adminPort, `/case?id=${case_.id}`);
    assert.equal(view.status, 200);
    assert.ok(view.body.includes("Made-up shed fire") && !view.body.includes("<form"), "the administrator view cannot edit");
  });

  test("a photo is not accepted before the case mentions it", async () => {
    const { case_ } = await sharedCase();
    const result = await lead.client.uploadPhotos(case_.id, [photo("media:unknown", randomBytes(10))]);
    assert.deepEqual(result, { sent: 0, total: 1 });
    assert.equal((await lead.client.listPhotos(case_.id)).length, 0);
  });

  test("both devices edit offline, then reconnect: nothing lost and conflicts shown", async () => {
    const { case_ } = await sharedCase();
    const base = await pull(lead, case_.id);
    const edit = (who: Device, label: string, note: string) => {
      const scene = addArea(base.caseSnapshot.scene, context(who), { kind: "structure", label }).scene;
      scene.areas[0] = { ...scene.areas[0], values: { note }, authors: { note: who.badge } };
      return { ...base.caseSnapshot, scene };
    };
    const mine = edit(lead, "Lead's area", "lead saw this");
    // The colleague's edit may only change their own answers, so theirs is an addition.
    const theirs = { ...base.caseSnapshot, scene: addArea(base.caseSnapshot.scene, context(colleague), { kind: "structure", label: "Colleague's area" }).scene };
    assert.equal((await push(colleague, theirs, base.version)).status, 200);
    const refused = await push(lead, mine, base.version);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, "SYNC_CONFLICT");

    const merged = receiveScene(mine.scene, { base: base.caseSnapshot.scene, conflicts: [] }, refused.data.currentSnapshot.scene);
    assert.equal((await push(lead, { ...mine, scene: merged.scene! }, refused.data.currentVersion)).status, 200);
    const final = (await pull(colleague, case_.id)).caseSnapshot.scene as SceneData;
    const labels = final.areas.map((a) => a.label);
    assert.ok(labels.includes("Lead's area") && labels.includes("Colleague's area"));
    assert.equal(final.evidence![0].custody.length, 1);
    assert.equal(final.areas[0].values.note, "lead saw this");

    // Two different answers to the same question are listed for review.
    const local = structuredClone(final), remote = structuredClone(final);
    local.areas[0].values.note = "answer A";
    remote.areas[0].values.note = "answer B";
    assert.equal(receiveScene(local, { base: final, conflicts: [] }, remote).sceneSync!.conflicts.length, 1);
  });
});

describe("restarts", () => {
  test("stopped halfway through a photo, then resumes from what it holds", async () => {
    const { case_ } = await sharedCase();
    const bytes = photosOf.get(case_.id)!.media;
    let reads = 0;
    const file = photo("media:m1", bytes);
    await assert.rejects(lead.client.uploadPhotos(case_.id, [{
      ...file, read: async (offset, length) => { if (++reads === 3) await kill(hub.child); return file.read(offset, length); },
    }]), HubUnreachableError);
    await restart();
    assert.equal((await lead.client.listPhotos(case_.id)).length, 0, "never listed before it is whole");
    lead.client.forgetRoute();
    const { files } = await lead.client.json<any>("POST", `/api/cases/${case_.id}/photos/status`, { files: [{ ...file, read: undefined }] });
    assert.equal(files[0].received, CHUNK_BYTES * 2);
    assert.equal(files[0].complete, false);
    const offsets: number[] = [];
    await lead.client.uploadPhotos(case_.id, [{ ...file, read: (o, l) => { offsets.push(o); return file.read(o, l); } }]);
    assert.deepEqual(offsets, [CHUNK_BYTES * 2, CHUNK_BYTES * 3]);
    assert.equal(sha256(await download(colleague, case_.id, file)), sha256(bytes));
    assert.deepEqual(readdirSync(join(dataDir, "incoming")), []);
  });

  test("stopped during a save, then the same operation applies exactly once", async () => {
    const { case_ } = await sharedCase();
    let { caseSnapshot, version } = await pull(lead, case_.id);
    for (const delay of [0, 5, 15, 30, 60]) {
      const next = { ...caseSnapshot, notes: `saved with delay ${delay} ${"x".repeat(200_000)}` };
      const operation = randomUUID();
      lead.client.forgetRoute();
      await pull(lead, case_.id);
      const attempt = push(lead, next, version, operation).catch(() => null);
      await new Promise((done) => setTimeout(done, delay));
      await restart();
      await attempt;
      lead.client.forgetRoute();
      const retried = await push(lead, next, version, operation);
      assert.equal(retried.status, 200);
      assert.equal(retried.data.version, version + 1);
      const stored = await pull(lead, case_.id);
      assert.equal(stored.version, version + 1);
      assert.equal(stored.caseSnapshot.notes, next.notes);
      ({ caseSnapshot, version } = stored);
    }
  });

  test("only one Hub may open a data folder", async () => {
    await assert.rejects(startProcess(dataDir), /already using this data folder/);
    assert.ok(existsSync(join(dataDir, "hub.lock")));
    assert.ok((await pull(lead, (await sharedCase()).case_.id)).caseSnapshot);
  });
});

describe("refused", () => {
  test("an altered or deleted custody entry", async () => {
    const { case_ } = await sharedCase();
    const { caseSnapshot, version } = await pull(lead, case_.id);
    for (const who of [lead, colleague]) {
      const altered = structuredClone(caseSnapshot);
      altered.scene.evidence[0].custody[0].to = "Somewhere else";
      const deleted = structuredClone(caseSnapshot);
      deleted.scene.evidence[0].custody = [];
      const removed = structuredClone(caseSnapshot);
      removed.scene.evidence = [];
      for (const bad of [altered, deleted, removed]) assert.equal((await push(who, bad, version)).status, 422);
    }
    assert.equal((await pull(lead, case_.id)).version, version);
  });

  test("a replayed, altered, out-of-date or wrongly addressed request", async () => {
    let wire: Uint8Array | undefined;
    const spy = await connect(hub, "Riley Spy", "300", (url, init) => { if (init?.body) wire = init.body; return recordingFetch(url, init); });
    await spy.client.json("GET", "/me");
    const post = (body: Uint8Array) => fetch(`http://127.0.0.1:${hub.port}/hub/v1`, { method: "POST", body: body as BodyInit });
    const replay = await post(wire!);
    assert.equal(replay.status, 200);
    const { openResponse } = await import("@workspace/hub-core");
    const sealed = new Uint8Array(await replay.arrayBuffer());
    assert.throws(() => openResponse(spy.key, lead.key.publicKey, sealed, "x"), "only the Hub and that device can open a reply");
    const replaying = createHubClient({
      device: spy.key, hubKey, addresses: { local: [`http://127.0.0.1:${hub.port}`] },
      fetch: async (url, init) => {
        if (!init?.body) return recordingFetch(url, init);
        const first = await recordingFetch(url, init);
        await first.arrayBuffer();
        const second = await recordingFetch(url, init);
        const copy = await second.arrayBuffer();
        return { status: second.status, arrayBuffer: async () => copy };
      },
    });
    assert.equal((await replaying.send("GET", "/me")).status, 409, "the second copy of one message is refused");
    await restart();
    replaying.forgetRoute();
    const altered = Uint8Array.from(wire!);
    altered[altered.length - 1] ^= 1;
    assert.equal((await post(altered)).status, 400);
    const otherHub = Uint8Array.from(wire!);
    otherHub.set(createKeyPair().publicKey, 4);
    assert.equal((await post(otherHub)).status, 400);
    const late = createHubClient({
      device: spy.key, hubKey, addresses: { local: [`http://127.0.0.1:${hub.port}`] },
      fetch: recordingFetch, now: () => Date.now() - 3_600_000,
    });
    assert.equal((await late.send("GET", "/me")).status, 401);
  });

  test("a wrong Hub key stops everything before anything is sent", async () => {
    let posts = 0;
    const client = createHubClient({
      device: lead.key, hubKey: toBase64Url(createKeyPair().publicKey), addresses: { local: [`http://127.0.0.1:${hub.port}`] },
      fetch: (url, init) => { if (init?.method === "POST") posts++; return recordingFetch(url, init); },
    });
    await assert.rejects(client.json("GET", "/me"), HubKeyMismatchError);
    assert.equal(posts, 0);
  });

  test("a used setup code, a used join code and an unapproved device", async () => {
    const link = await setupLink(hub);
    const first = device(atLoopback(link, hub.port), "Jo", "400");
    await first.enrol();
    await assert.rejects(device(atLoopback(link, hub.port), "Mal", "401").enrol(), { code: "CODE_INVALID" });
    await assert.rejects(publish(first, madeUpCase(first)), { code: "DEVICE_PENDING" });
    const stranger = device(atLoopback(link, hub.port), "Nobody", "402");
    await assert.rejects(stranger.client.json("GET", "/api/collaboration/status"), { code: "DEVICE_UNKNOWN" });

    const { case_, share } = await sharedCase();
    await admin(hub.adminPort, "/approve", { form: { device: first.id } });
    await assert.rejects(join_(first, share.shareToken), { code: "CODE_USED" });
    await assert.rejects(pull(first, case_.id), { status: 403 });
    await assert.rejects(first.client.json("GET", `/api/cases/${case_.id}/members`), { status: 403 });
  });

  test("a declined device and a second member with the same badge number", async () => {
    const case_ = madeUpCase(lead);
    const twin = await connect(hub, "Twin", "100");
    const one = await publish(lead, case_);
    await join_(twin, one.shareToken);
    await assert.rejects(decide(lead, case_.id, twin.id, "approve"), { code: "BADGE_IN_USE" });
    await decide(lead, case_.id, twin.id, "decline");
    await assert.rejects(join_(twin, one.shareToken), { code: "JOIN_DECLINED" });
    await assert.rejects(pull(twin, case_.id), { status: 403 });
  });

  test("a view-only edit", async () => {
    const { case_ } = await sharedCase("view_only");
    const { caseSnapshot, version } = await pull(colleague, case_.id);
    assert.equal((await push(colleague, { ...caseSnapshot, notes: "nope" }, version)).status, 403);
    await assert.rejects(colleague.client.uploadPhotos(case_.id, [photo("media:m1", randomBytes(10))]), { status: 403 });
    assert.equal((await pull(lead, case_.id)).caseSnapshot.notes, "");
  });

  test("a removed device", async () => {
    const extra = await connect(hub, "Kim", "500");
    const case_ = madeUpCase(lead);
    const share = await publish(lead, case_);
    await join_(extra, share.shareToken);
    await decide(lead, case_.id, extra.id, "approve");
    assert.ok(await pull(extra, case_.id));
    await admin(hub.adminPort, "/remove", { form: { device: extra.id } });
    await assert.rejects(pull(extra, case_.id), { code: "DEVICE_REMOVED" });
    await assert.rejects(extra.client.listPhotos(case_.id), { code: "DEVICE_REMOVED" });
    await admin(hub.adminPort, "/approve", { form: { device: extra.id } });
    await assert.rejects(pull(extra, case_.id), { code: "DEVICE_REMOVED" });
  });

  test("a removed device can be allowed again, or ask again with a new code", async () => {
    const page = async () => (await admin(hub.adminPort, "/devices")).body;
    const case_ = { id: `again-${Date.now()}`, scene: emptyScene(), mediaItems: [], photoLog: [] };
    const owner = await connect(hub, "Owner", "again-1");
    await publish(owner, case_);
    const remove = () => admin(hub.adminPort, "/remove", { form: { device: owner.id } });
    const status = async () => (await owner.client.json<{ status: string }>("GET", "/me")).status;

    // Remove asks first, and asking changes nothing.
    assert.match((await admin(hub.adminPort, "/remove-ask", { form: { device: owner.id } })).body, /Remove this device\?/);
    assert.equal(await status(), "approved");
    await remove();
    await assert.rejects(pull(owner, case_.id), { code: "DEVICE_REMOVED" });
    assert.match(await page(), /Allow again/);

    await admin(hub.adminPort, "/allow", { form: { device: owner.id } });
    assert.equal((await pull(owner, case_.id)).caseSnapshot.id, case_.id);

    // The code it first used does not bring it back; a new one does, once approved.
    await remove();
    await assert.rejects(owner.enrol(), { code: "DEVICE_REMOVED" });
    const { c: setupCode } = atLoopback(await setupLink(hub), hub.port);
    await owner.client.json("POST", "/enrol", { setupCode, name: owner.name, badge: owner.badge, deviceName: "Again" });
    assert.equal(await status(), "pending");
    await assert.rejects(pull(owner, case_.id), { code: "DEVICE_PENDING" });
    await admin(hub.adminPort, "/approve", { form: { device: owner.id } });
    assert.equal((await pull(owner, case_.id)).caseSnapshot.id, case_.id);
  });

  test("the admin page from another computer", async () => {
    assert.equal((await admin(hub.adminPort, "/")).status, 200);
    assert.equal((await admin(hub.adminPort, "/", { password: null })).status, 401);
    assert.equal((await admin(hub.adminPort, "/", { password: "wrong" })).status, 401);
    assert.equal((await admin(hub.adminPort, "/", { headers: { "x-forwarded-for": "203.0.113.5" } })).status, 403);
    assert.equal((await admin(hub.adminPort, "/", { headers: { "tailscale-user-login": "a@b" } })).status, 403);
    assert.equal((await admin(hub.adminPort, "/", { headers: { host: "hub.tailnet.ts.net" } })).status, 403);
    assert.equal((await admin(hub.adminPort, "/remove", { form: { device: lead.id }, headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${hub.port}/`)).status, 404);
    const outside = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === "IPv4")?.address;
    if (outside) await assert.rejects(admin(hub.adminPort, "/", { host: outside }));
  });
});

test("expired setup and join codes", async () => {
  const local = await startHub({ dataDir: tempDir(), migrationsFolder: join(root, "migrations"), password: "test-password-123", port: 0, adminPort: 0, host: "127.0.0.1" });
  try {
    const link = await local.admin.newSetupLink();
    const who = device(atLoopback(link, local.port), "Alex", "1");
    const sql = (text: string) => (local.store.db as any).$client.query(text);
    await sql("update hub_setup_codes set expires_at = 1");
    await assert.rejects(who.enrol(), { code: "CODE_INVALID" });
    await sql("update hub_setup_codes set expires_at = 9999999999999");
    await who.enrol();
    const other = device(atLoopback(await local.admin.newSetupLink(), local.port), "Sam", "2");
    await other.enrol();
    await sql("update hub_devices set status = 'approved'");
    const share = await publish(who, madeUpCase(who));
    await sql("update hub_join_codes set expires_at = 1");
    await assert.rejects(join_(other, share.shareToken), { code: "CODE_EXPIRED" });
  } finally {
    await local.close();
  }
});

test("no request was made to any Ignis-hosted address", () => {
  const hosted = /replit|ignis[a-z-]*\.(app|com|dev|io)|googleapis|microsoft|apple\.com/i;
  assert.ok(contacted.length > 50);
  assert.deepEqual(contacted.filter((url) => hosted.test(url)), []);
  const own = new Set(Object.values(networkInterfaces()).flat().map((i) => i?.address));
  const elsewhere = contacted.map((value) => value.replace(/^http:\/\//, "").replace(/^dns:/, "").split(/[:/]/)[0])
    .filter((host) => host !== "127.0.0.1" && host !== "localhost" && host !== "0.0.0.0" && !host.endsWith(".local") && !own.has(host) && host !== "1.1.1.1" && host !== "8.8.8.8");
  // With no Funnel address configured, nothing outside this computer is contacted.
  assert.deepEqual([...new Set(elsewhere)], []);
});
