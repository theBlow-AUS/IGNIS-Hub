/**
 * Two copies of the app's own Hub code against a real Hub process. The queue
 * below does what the app's sync queue does: push with a version and operation
 * ID, and mark a refused version as conflicted.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { emptyScene } from "@workspace/scene-core";
import { admin, kill, setupLink, sha256, startProcess, tempDir, type Running } from "./harness";

type App = typeof import("./app/device");
let hub: Running;
const dataDir = tempDir();
before(async () => { hub = await startProcess(dataDir); });
after(() => kill(hub.child, "SIGTERM"));

// Built separately, and loaded by a name the bundler cannot follow.
const load = async (tag: string) => await import([["./app-device", "mjs"].join("."), tag].join("?")) as App;

async function appDevice(tag: string, name: string, badge: string) {
  const app = await load(tag);
  const cases = new Map<string, any>();
  const versions = new Map<string, number>();
  let operations: any[] = [];
  let closing = false;
  const read = async (id: string) => structuredClone(cases.get(id) ?? null);
  app.registerHubCaseAccess({ read, find: app.findCasePhoto });
  const link = new URL((await setupLink(hub)).replace("ignishub://pair", "http://x"));
  const details = JSON.parse(Buffer.from(link.searchParams.get("d")!, "base64url").toString());
  const paired = await app.pairWithHub(`ignishub://pair?d=${Buffer.from(JSON.stringify({ ...details, a: [`http://127.0.0.1:${hub.port}`] })).toString("base64url")}`, name, badge, `${name}'s device`);
  await admin(hub.adminPort, "/approve", { form: { device: paired.deviceId } });

  async function push(operation: any) {
    operation.sent ??= structuredClone(cases.get(operation.caseId));
    const response = await app.caseFetch(operation.caseId, `/api/cases/${operation.caseId}/snapshot`, {
      method: "PUT",
      headers: { "X-Ignis-Operation-Id": operation.id, "X-Ignis-Base-Version": String(operation.baseVersion) },
      body: JSON.stringify({ caseSnapshot: operation.sent, badgeId: badge, authorName: name }),
    });
    const data = await response.json();
    if (response.ok) {
      versions.set(operation.caseId, Math.max(data.version, versions.get(operation.caseId) ?? 0));
      const changed = app.canonical(cases.get(operation.caseId)) !== app.canonical(operation.sent);
      operations = app.afterStored(operations, operation, data.version, changed, randomUUID(), true);
    } else if (data.code === "SYNC_CONFLICT") {
      Object.assign(operation, { id: randomUUID(), sent: undefined, state: "conflicted", conflictVersion: data.currentVersion });
    } else if (response.status === 422) {
      Object.assign(operation, { id: randomUUID(), sent: undefined, state: "failed", lastError: data.error });
    } else operation.state = "failed";
  }
  const flush = async () => {
    for (;;) {
      const next = app.nextToSend(operations, Date.now());
      let stored = false;
      for (const o of next) {
        if (dropping) loseNextReply({ app });
        const id = o.id;
        // Waits its turn again only once a sync pass retries it, as with the app's backoff.
        await push(o).catch(() => { o.state = "failed"; o.nextAttemptAt = Number.MAX_SAFE_INTEGER; });
        stored ||= !operations.some((x) => x.id === id);
      }
      if (!stored) return;
    }
  };
  let dropping = false;
  /** Every send from here reaches the Hub and none is answered. */
  const dropPushReplies = () => { dropping = true; };
  /** As after the app is closed: only what was saved with the queue remains. */
  const reopen = () => {
    operations = JSON.parse(JSON.stringify(operations)).map((o: any) => ({ ...o, state: o.state === "syncing" ? "pending" : o.state }));
  };
  const save = async (id: string, change: (c: any) => void) => {
    const copy = structuredClone(cases.get(id));
    change(copy);
    cases.set(id, copy);
    operations.push({ id: randomUUID(), caseId: id, kind: "snapshot", state: "pending", baseVersion: versions.get(id) });
    await flush();
  };
  const sync = async (id: string) => {
    await flush(); // the app sends what is waiting whenever it runs
    await app.syncHubCase(id, {
      read,
      apply: async (caseId, update) => {
        const next = update(structuredClone(cases.get(caseId)));
        if (next) cases.set(caseId, structuredClone(next));
        return !!next;
      },
      operations: () => operations,
      retry: async (opId) => { const o = operations.find((x) => x.id === opId); Object.assign(o, { state: "pending", nextAttemptAt: 0 }); await flush(); },
      keepLocal: async (opId, version?: number) => {
        const o = operations.find((x) => x.id === opId);
        Object.assign(o, { id: randomUUID(), state: "pending", sent: undefined, baseVersion: version ?? o.conflictVersion });
        await flush();
      },
      adopt: async (snapshot, version) => {
        versions.set(snapshot.id, version);
        if (closing) { closing = false; throw new Error("app closed"); }
      },
      remember: async (caseId: string, version: number) => { versions.set(caseId, version); },
      knownVersion: (caseId) => versions.get(caseId),
    });
  };
  const addPhoto = (bytes: Uint8Array, caseId = "shed-case", fileName = `media-${sha256(bytes)}.jpg`) => {
    const folder = `${app.documentDirectory}ignis-media/${caseId}`;
    mkdirSync(fileURLToPath(folder), { recursive: true });
    const uri = `${folder}/${fileName}`;
    writeFileSync(fileURLToPath(uri), bytes);
    return uri;
  };
  const queue = async (id: string) => {
    operations.push({ id: randomUUID(), caseId: id, kind: "snapshot", state: "pending", baseVersion: versions.get(id) });
    await flush();
  };
  const closeAfterNextVersion = () => { closing = true; };
  return { app, cases, versions, hubKey: paired.key, save, sync, addPhoto, queue, closeAfterNextVersion, pending: () => operations, dropPushReplies, reopen, name, badge };
}

test("the app's own code: share, approve, join, edit offline, merge, and photos both ways", async () => {
  const lead = await appDevice("lead", "Alex Lead", "100");
  const other = await appDevice("other", "Sam Colleague", "200");
  const id = "shed-case";
  const first = randomBytes(700_000), second = randomBytes(300_000), marked = randomBytes(90_000);
  lead.cases.set(id, {
    id, incidentName: "Made-up shed fire", incidentAddress: "1 Example Street", notes: "", scene: emptyScene(),
    mediaItems: [{ id: "m1", type: "photo", uri: lead.addPhoto(first) }],
    photoLog: [{ id: "p1", imageUri: lead.addPhoto(marked), originalImageUri: lead.addPhoto(first) }],
  });

  // Share, as the Ignis Hub screen does.
  await lead.app.assignCaseToHub(id, lead.hubKey);
  const share = await (await lead.app.caseFetch(id, "/api/cases/publish", {
    method: "POST", body: JSON.stringify({ caseSnapshot: lead.cases.get(id), leadName: lead.name, leadBadgeId: lead.badge, allowedRole: "assisting" }),
  })).json();
  lead.cases.get(id).shareToken = `hub:${lead.hubKey}`;
  lead.cases.get(id).shareRole = "lead";
  lead.versions.set(id, share.version);
  await lead.sync(id);
  assert.deepEqual({ ...lead.app.hubStatus(id), error: undefined }, { sent: 3, total: 3, waiting: 0, unsendable: 0, error: undefined, review: false });

  const code = lead.app.joinLink(lead.hubKey, share.shareToken);
  assert.equal((await other.app.requestJoin(code)).joined, null);
  const members = await lead.app.listMembers(lead.hubKey, id);
  await lead.app.decideMember(lead.hubKey, id, members.find((m) => m.status === "pending")!.deviceId, "approve");
  const { joined } = await other.app.requestJoin(code);
  assert.ok(!JSON.stringify(joined).includes("ignis-device-"), "no device file path leaves a device");
  await other.app.assignCaseToHub(id, other.hubKey);
  other.cases.set(id, await other.app.localizeForCase(id, joined!.caseSnapshot));
  other.versions.set(id, joined!.version);
  await other.app.writeBase(id, other.app.toPortable(joined!.caseSnapshot));
  await other.sync(id);
  for (const [uri, bytes] of [[other.cases.get(id).mediaItems[0].uri, first], [other.cases.get(id).photoLog[0].imageUri, marked]] as const) {
    assert.ok(uri.startsWith(other.app.documentDirectory), uri);
    assert.equal(sha256(readFileSync(fileURLToPath(uri))), sha256(bytes));
  }

  // A photo taken by the colleague reaches the lead, after the case details.
  await other.save(id, (c) => c.mediaItems.push({ id: "m2", type: "photo", uri: other.addPhoto(second) }));
  await other.sync(id);
  await lead.sync(id);
  const received = lead.cases.get(id).mediaItems.find((m: any) => m.id === "m2").uri;
  assert.ok(received.startsWith(lead.app.documentDirectory));
  assert.equal(sha256(readFileSync(fileURLToPath(received))), sha256(second));

  // Hub away: both edit different things, nothing is lost and nobody is asked.
  await kill(hub.child);
  await lead.save(id, (c) => { c.notes = "lead offline note"; });
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  assert.equal(lead.cases.get(id).notes, "lead offline note");
  await lead.sync(id);
  assert.equal(lead.app.hubRoute(lead.hubKey), null, "shown as Hub not reachable");
  assert.equal(lead.cases.get(id).notes, "lead offline note");
  hub = await startProcess(dataDir, { port: hub.port, adminPort: hub.adminPort });
  for (let pass = 0; pass < 3; pass++) { await lead.sync(id); await other.sync(id); }
  for (const device of [lead, other]) {
    assert.equal(device.cases.get(id).notes, "lead offline note");
    assert.equal(device.cases.get(id).incidentAddress, "2 Example Street");
    assert.equal(device.pending().length, 0);
    assert.equal(device.cases.get(id).mediaItems.length, 2);
  }

  // The same answer changed on both sides is a real conflict: held for review.
  await lead.save(id, (c) => { c.notes = "lead says A"; });
  await other.save(id, (c) => { c.notes = "colleague says B"; });
  await other.sync(id);
  assert.equal(other.app.hubStatus(id).review, true);
  assert.equal(other.pending()[0].state, "conflicted");
  assert.equal(other.cases.get(id).notes, "colleague says B", "the local answer is kept until reviewed");

  const addresses = [...lead.app.contacted, ...other.app.contacted];
  assert.ok(addresses.length > 20);
  assert.deepEqual(addresses.filter((url) => !url.startsWith(`http://127.0.0.1:${hub.port}/hub/v1`)), []);
});

test("a case marked for a Hub never falls back to the Ignis server", async () => {
  const app = await load("lost");
  app.noteCaseServers([{ id: "restored", shareToken: "hub:unknownkey" }]);
  await assert.rejects(app.caseFetch("restored", "/api/cases/restored/snapshot"), /not connected to/);
  assert.deepEqual(app.contacted, []);
});

type Simulated = Awaited<ReturnType<typeof appDevice>>;

/** A case shared by a lead with a colleague, both up to date. */
async function sharedPair(id: string, extra: object = {}, prepare: (lead: Simulated) => object = () => ({})) {
  const lead = await appDevice(`lead-${id}`, "Alex Lead", "100");
  const other = await appDevice(`other-${id}`, "Sam Colleague", "200");
  lead.cases.set(id, {
    id, incidentName: "Made-up shed fire", incidentAddress: "1 Example Street", notes: "", scene: emptyScene(),
    mediaItems: [], photoLog: [], ...extra, ...prepare(lead),
  });
  await lead.app.assignCaseToHub(id, lead.hubKey);
  const request = (allowedRole: string, content = true) => lead.app.caseFetch(id, "/api/cases/publish", {
    method: "POST",
    body: JSON.stringify(content
      ? { caseSnapshot: lead.cases.get(id), leadName: lead.name, leadBadgeId: lead.badge, allowedRole }
      : { caseId: id, allowedRole }),
  }).then((r) => r.json());
  const share = await request("assisting");
  Object.assign(lead.cases.get(id), { shareToken: `hub:${lead.hubKey}`, shareRole: "lead" });
  lead.versions.set(id, share.version);
  await lead.sync(id);
  const code = lead.app.joinLink(lead.hubKey, share.shareToken);
  await other.app.requestJoin(code);
  const waiting = (await lead.app.listMembers(lead.hubKey, id)).find((m) => m.status === "pending")!;
  await lead.app.decideMember(lead.hubKey, id, waiting.deviceId, "approve");
  const { joined } = await other.app.requestJoin(code);
  await other.app.assignCaseToHub(id, other.hubKey);
  other.cases.set(id, await other.app.localizeForCase(id, joined!.caseSnapshot));
  await other.app.writeBase(id, other.app.toPortable(joined!.caseSnapshot), joined!.version);
  other.versions.set(id, joined!.version);
  await other.sync(id);
  const settle = async () => { for (let pass = 0; pass < 3; pass++) { await lead.sync(id); await other.sync(id); } };
  return { request, lead, other, share, settle };
}

for (const [role, content] of [["assisting", true], ["view_only", true], ["assisting", false]] as const) {
  test(`making a new ${role} join code ${content ? "with" : "without"} the case keeps unsent work`, async () => {
    const id = `code-${role}-${content}`;
    const { lead, other, request, settle } = await sharedPair(id);
    await kill(hub.child);
    await lead.save(id, (c) => { c.notes = "lead offline note"; });
    hub = await startProcess(dataDir, { port: hub.port, adminPort: hub.adminPort });
    await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
    await other.sync(id);
    const reply = await request(role, content);
    assert.ok(reply.shareToken);
    assert.equal(reply.created, false);
    await settle();
    for (const device of [lead, other]) {
      assert.equal(device.cases.get(id).notes, "lead offline note");
      assert.equal(device.cases.get(id).incidentAddress, "2 Example Street");
      assert.equal(device.pending().length, 0);
      assert.equal(device.app.hubStatus(id).review, false);
    }
  });
}

test("a document added after sharing is not deleted by a later sync", async () => {
  const id = "document-case";
  const { lead, other, settle } = await sharedPair(id);
  await lead.save(id, (c) => c.mediaItems.push({ id: "d1", type: "document", uri: lead.addPhoto(randomBytes(50), id) }));
  await settle();
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  await settle();
  assert.equal(lead.cases.get(id).incidentAddress, "2 Example Street");
  assert.equal(lead.cases.get(id).mediaItems.length, 1);
});

test("closing the app between noting the version and the base asks no false question", async () => {
  const id = "closed-case";
  const { lead, other, settle } = await sharedPair(id);
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  lead.closeAfterNextVersion();
  await lead.sync(id);
  await lead.sync(id);
  await other.save(id, (c) => { c.incidentAddress = "3 Example Street"; });
  await settle();
  assert.equal(lead.app.hubStatus(id).review, false);
  assert.equal(lead.cases.get(id).incidentAddress, "3 Example Street");
});

test("a photo without a SHA-256 name is shown as not sent, never left out silently", async () => {
  const id = "unnamed-case";
  const good = randomBytes(4000), bad = randomBytes(4000);
  const { lead, other, settle } = await sharedPair(id, {}, (who) => ({
    mediaItems: [
      { id: "m1", type: "photo", uri: who.addPhoto(good, id) },
      { id: "m2", type: "photo", uri: who.addPhoto(bad, id, "IMG_0001.jpg") },
      // Named by a checksum that is not this file's SHA-256, as older imports were.
      { id: "m3", type: "photo", uri: who.addPhoto(bad, id, `media-${"a".repeat(64)}.jpg`) },
    ],
  }));
  await settle();
  assert.deepEqual([lead.app.hubStatus(id).sent, lead.app.hubStatus(id).total], [1, 3]);
  const theirs = other.app.hubStatus(id);
  assert.equal(theirs.waiting + (theirs as any).unsendable, 2, "the receiving device says two are missing");
});

test("sharing again after the first reply was lost sends the newer work", async () => {
  const id = "lost-reply-case";
  const lead = await appDevice(`lead-${id}`, "Alex Lead", "100");
  const other = await appDevice(`other-${id}`, "Sam Colleague", "200");
  lead.cases.set(id, {
    id, incidentName: "Made-up shed fire", incidentAddress: "1 Example Street", notes: "", scene: emptyScene(), mediaItems: [], photoLog: [],
  });
  const publish = async () => {
    await lead.app.assignCaseToHub(id, lead.hubKey);
    return (await lead.app.caseFetch(id, "/api/cases/publish", {
      method: "POST",
      body: JSON.stringify({ caseSnapshot: lead.cases.get(id), leadName: lead.name, leadBadgeId: lead.badge, allowedRole: "assisting" }),
    })).json();
  };
  // The Hub stores the case, but the reply never arrives: nothing here records it.
  await lead.app.sendRaw(lead.hubKey, { caseSnapshot: lead.app.toPortable(lead.cases.get(id)), allowedRole: "assisting" });
  lead.cases.get(id).notes = "lead edit after the lost reply";
  const share = await publish();
  assert.equal(share.created, false);
  Object.assign(lead.cases.get(id), { shareToken: `hub:${lead.hubKey}`, shareRole: "lead" });
  let sending: Promise<void> | undefined;
  await lead.app.sendUnsharedWork(id, {
    remember: async (version) => { lead.versions.set(id, version); },
    queue: () => { sending = lead.queue(id); },
  });
  await sending;
  await lead.sync(id);

  const code = lead.app.joinLink(lead.hubKey, share.shareToken);
  await other.app.requestJoin(code);
  const waiting = (await lead.app.listMembers(lead.hubKey, id)).find((m) => m.status === "pending")!;
  await lead.app.decideMember(lead.hubKey, id, waiting.deviceId, "approve");
  const { joined } = await other.app.requestJoin(code);
  assert.equal((joined!.caseSnapshot as any).notes, "lead edit after the lost reply");
  await other.app.assignCaseToHub(id, other.hubKey);
  other.cases.set(id, await other.app.localizeForCase(id, joined!.caseSnapshot));
  await other.app.writeBase(id, other.app.toPortable(joined!.caseSnapshot), joined!.version);
  other.versions.set(id, joined!.version);
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  for (let pass = 0; pass < 2; pass++) { await lead.sync(id); await other.sync(id); }
  for (const device of [lead, other]) {
    assert.equal(device.cases.get(id).notes, "lead edit after the lost reply");
    assert.equal(device.cases.get(id).incidentAddress, "2 Example Street");
  }
});

/** The next sealed message reaches the Hub, and its reply never comes back. */
const loseNextReply = (device: { app: App }) => {
  device.app.net.fault = (_url, init) => {
    if (init?.method !== "POST") return undefined;
    device.app.net.fault = undefined;
    return "reply";
  };
};

for (const [name, sameAnswer, colleagueWrites] of [
  ["another answer changed before the retry", false, false],
  ["the same answer changed before the retry", true, false],
  ["the colleague writes before the retry", true, true],
] as const) {
  test(`a lost reply: ${name}`, async () => {
    const id = `lost-${sameAnswer}-${colleagueWrites}`;
    const { lead, other } = await sharedPair(id);
    loseNextReply(lead);
    await lead.save(id, (c) => { c.notes = "first"; });
    assert.equal(lead.pending()[0].state, "failed");
    if (colleagueWrites) await other.save(id, (c) => { c.incidentName = "Renamed by the colleague"; });
    const expected = {
      notes: sameAnswer ? "second" : "first",
      incidentAddress: sameAnswer ? "1 Example Street" : "2 Example Street",
      incidentName: colleagueWrites ? "Renamed by the colleague" : "Made-up shed fire",
    };
    await lead.save(id, (c) => { if (sameAnswer) c.notes = "second"; else c.incidentAddress = "2 Example Street"; });
    for (let pass = 0; pass < 3; pass++) { await lead.sync(id); await other.sync(id); }
    for (const device of [lead, other]) {
      const { notes, incidentAddress, incidentName } = device.cases.get(id);
      assert.deepEqual({ notes, incidentAddress, incidentName }, expected);
      assert.deepEqual(device.pending(), []);
      assert.equal(device.app.hubStatus(id).review, false);
    }
  });
}

test("a lost reply: the app is closed before the retry", async () => {
  const id = "lost-closed";
  const { lead, other } = await sharedPair(id);
  loseNextReply(lead);
  await lead.save(id, (c) => { c.notes = "first"; });
  lead.cases.get(id).notes = "second";
  lead.reopen();
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  for (let pass = 0; pass < 3; pass++) { await lead.sync(id); await other.sync(id); }
  for (const device of [lead, other]) {
    assert.equal(device.cases.get(id).notes, "second");
    assert.equal(device.cases.get(id).incidentAddress, "2 Example Street");
    assert.deepEqual(device.pending(), []);
    assert.equal(device.app.hubStatus(id).review, false);
  }
});

test("a send that is never answered does not stop changes arriving, or look like a clash", async () => {
  const id = "never-answered";
  const { lead, other } = await sharedPair(id);
  lead.dropPushReplies();
  await lead.save(id, (c) => { c.notes = "first"; });
  lead.cases.get(id).notes = "second";
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  await other.sync(id); // merges with what the Hub stored from the lead, then sends
  for (let pass = 0; pass < 2; pass++) await lead.sync(id);
  assert.equal(lead.cases.get(id).incidentAddress, "2 Example Street");
  assert.equal(lead.cases.get(id).notes, "second");
  assert.equal(lead.app.hubStatus(id).review, false);
  assert.equal(lead.pending()[0].state, "failed", "still shown");
});

test("a refused send is shown and does not stop changes or photos arriving", async () => {
  const id = "refused-send";
  const { lead, other } = await sharedPair(id, {}, (device) => {
    const uri = device.addPhoto(randomBytes(4000), id);
    return { photoLog: [{ id: "p1", imageUri: uri, originalImageUri: uri }] };
  });
  await lead.save(id, (c) => { c.photoLog[0].originalImageUri = lead.addPhoto(randomBytes(4000), id); });
  assert.equal(lead.pending()[0].state, "failed");
  const added = randomBytes(5000);
  await other.save(id, (c) => c.mediaItems.push({ id: "m9", type: "photo", uri: other.addPhoto(added, id) }));
  await other.sync(id);
  for (let pass = 0; pass < 3; pass++) await lead.sync(id);
  const received = lead.cases.get(id).mediaItems.find((m: any) => m.id === "m9")?.uri;
  assert.ok(received?.startsWith(lead.app.documentDirectory), "the colleague's photo arrived");
  assert.equal(sha256(readFileSync(fileURLToPath(received))), sha256(added));
  assert.ok(lead.pending().some((o) => o.state === "failed"));
  assert.match(lead.app.hubStatus(id).error ?? "", /original photo/);
});

test("a lost request behind out-of-date edits is settled in one sync pass", async () => {
  const id = "stale-and-lost";
  const { lead, other } = await sharedPair(id);
  await other.save(id, (c) => { c.incidentAddress = "2 Example Street"; });
  for (const notes of ["a", "b", "c"]) await lead.save(id, (c) => { c.notes = notes; });
  lead.app.net.fault = (_url, init) => (init?.method === "POST" ? "request" : undefined);
  await lead.save(id, (c) => { c.notes = "d"; });
  lead.app.net.fault = undefined;
  assert.deepEqual(lead.pending().map((o) => o.state), ["conflicted", "conflicted", "conflicted", "failed"]);
  await lead.sync(id);
  assert.deepEqual(lead.pending(), []);
  await other.sync(id);
  assert.equal(other.cases.get(id).notes, "d");
  assert.equal(lead.cases.get(id).incidentAddress, "2 Example Street");
});

/** Repeatable from the seed, so a failure can be run again. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, below: (n: number) => Math.floor(next() * n) };
}

test("random edits while a quarter of requests and replies are lost and the Hub crashes", async () => {
  const seed = Number(process.env.IGNIS_HUB_SEED ?? randomBytes(4).readUInt32LE());
  const steps = Number(process.env.IGNIS_HUB_STEPS ?? 600);
  const pick = random(seed), faults = random(seed ^ 0x5a5a5a5a);
  const done = { edits: 0, crashes: 0, lost: 0, codes: 0 };
  try {
    const id = "random-case";
    const { lead, other, request } = await sharedPair(id, { witnesses: [] });
    const devices = [lead, other];
    const answers: Record<string, string> = {};
    const list = new Map<string, string>();
    for (const device of devices) {
      device.app.net.fault = (_url, init) => {
        if (init?.method !== "POST" || faults.next() >= 0.25) return undefined;
        done.lost++;
        return faults.next() < 0.5 ? "request" : "reply";
      };
    }
    const noReview = (step: number) => devices.forEach((d) =>
      assert.ok(!d.app.hubStatus(id).review, `a review was shown to ${d.name} at step ${step}`));
    const restart = async () => {
      await kill(hub.child);
      hub = await startProcess(dataDir, { port: hub.port, adminPort: hub.adminPort });
      done.crashes++;
    };
    for (let step = 0; step < steps; step++) {
      const who = pick.below(2), device = devices[who], action = pick.below(100);
      const own = [...list.keys()].filter((key) => key.startsWith(`${who}-`));
      if (action < 30) {
        // Each device has its own answers, so nothing here is a real clash.
        const key = `answer${who}_${pick.below(3)}`;
        answers[key] = `value ${step}`;
        done.edits++;
        await device.save(id, (c) => { c[key] = answers[key]; });
      } else if (action < 45) {
        const item = `${who}-${step}`;
        list.set(item, `witness ${step}`);
        done.edits++;
        await device.save(id, (c) => c.witnesses.push({ id: item, text: list.get(item) }));
      } else if (action < 55 && own.length) {
        const item = own[pick.below(own.length)];
        list.delete(item);
        done.edits++;
        await device.save(id, (c) => { c.witnesses = c.witnesses.filter((w: any) => w.id !== item); });
      } else if (action < 90) {
        await device.sync(id);
      } else if (action < 93) {
        done.codes++;
        await request("assisting", false).catch(() => {}); // the reply may be lost
      } else if (action < 95) {
        device.reopen();
      } else if (action < 97) {
        // Crashes while a sync is under way.
        const under = device.sync(id);
        await new Promise((wait) => setTimeout(wait, pick.below(30)));
        await restart();
        await under;
      } else await device.sync(id);
      noReview(step);
    }
    devices.forEach((d) => { d.app.net.fault = undefined; });
    for (let pass = 0; pass < 4; pass++) { await lead.sync(id); await other.sync(id); noReview(steps + pass); }
    for (const device of devices) {
      const case_ = device.cases.get(id);
      for (const [key, value] of Object.entries(answers)) assert.equal(case_[key], value, `${device.name} has ${key}`);
      assert.deepEqual(Object.fromEntries(case_.witnesses.map((w: any) => [w.id, w.text])), Object.fromEntries(list));
      assert.deepEqual(device.pending(), []);
    }
    console.log(`RANDOM seed=${seed} steps=${steps} edits=${done.edits} lost=${done.lost} crashes=${done.crashes} codes=${done.codes}`);
  } catch (error) {
    console.error(`RANDOM failed with seed ${seed}. Run again with IGNIS_HUB_SEED=${seed} IGNIS_HUB_STEPS=${steps}.`);
    throw error;
  }
});
