/** Team invites, group join codes and the rules that refuse them. Runs the Hub in this process, with its clock moved. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { emptyScene } from "@workspace/scene-core";
import { LIFETIME_HOURS } from "@workspace/hub-core";
import { startHub, type Hub } from "../src/hub";
import { admin, atLoopback, decide, device, join_, PASSWORD, publish, pull, root, tempDir, type Device } from "./harness";

const HOUR = 3_600_000;
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;

const options = (dataDir: string) => ({ dataDir, migrationsFolder: join(root, "migrations"), password: PASSWORD, port: 0, adminPort: 0, host: "127.0.0.1" });
const dataDir = tempDir();
let hub: Hub;
before(async () => { hub = await startHub(options(dataDir)); });
after(async () => { Date.now = realNow; await hub.close(); });

const post = (path: string, form: Record<string, string>) => admin(hub.adminPort, path, { form });
const sql = async (text: string) => (await (hub.store.db as any).$client.query(text)).rows as any[];
const policy = (changes: { groupCodes?: boolean; maxHours?: number; leadApproval?: boolean } = {}) => {
  const next = { groupCodes: true, maxHours: 504, leadApproval: true, ...changes };
  return post("/policy", { maxHours: String(next.maxHours), ...(next.groupCodes && { groupCodes: "yes" }), ...(next.leadApproval && { leadApproval: "yes" }) });
};

async function invite(form: Record<string, string> = {}) {
  const made = await post("/invite", { label: "Crew", hours: "24", max: "", ...form });
  assert.equal(made.status, 303, made.body);
  const sheet = await admin(hub.adminPort, made.location!);
  const link = /<pre>(ignishub:\/\/pair[^<]+)<\/pre>/.exec(sheet.body)![1];
  return { details: atLoopback(link, hub.port), sheet: sheet.body, location: made.location! };
}
type Invite = Awaited<ReturnType<typeof invite>>;
let badges = 0;
const phone = (made: Invite) => device(made.details, `Person ${++badges}`, `B${badges}`);
async function approved(badge?: string) {
  const made = await invite();
  const who = badge ? device(made.details, badge, badge) : phone(made);
  await who.enrol();
  await post("/approve", { device: who.id });
  return who;
}
const statusOf = async (who: Device) => (await who.client.json<{ status: string }>("GET", "/me")).status;

let cases = 0;
async function caseFor(lead: Device) {
  const snapshot = { id: `group-${++cases}`, scene: emptyScene(), mediaItems: [], photoLog: [] };
  await publish(lead, snapshot);
  return snapshot.id;
}
const code = (lead: Device, caseId: string, extra: object = { kind: "group", lifetimeHours: 24 }) =>
  lead.client.json<{ shareToken: string; expiresAt: number; kind: string }>("POST", "/api/cases/publish", { caseId, allowedRole: "assisting", ...extra });
const codes = (lead: Device, caseId: string) => lead.client.json<{ codes: any[] }>("GET", `/api/cases/${caseId}/invite-codes`).then((r) => r.codes);
const members = (lead: Device, caseId: string) => lead.client.json<{ members: any[] }>("GET", `/api/cases/${caseId}/members`).then((r) => r.members);

test("only the listed lifetimes are accepted, by the Hub itself", async () => {
  for (const hours of ["0", "5", "48", "100000", "x"]) {
    assert.equal((await post("/invite", { label: "No", hours, max: "" })).status, 400, hours);
  }
  for (const max of ["0", "-1", "1.5", "1001"]) assert.equal((await post("/invite", { label: "No", hours: "24", max })).status, 400, max);
  const lead = await approved();
  const caseId = await caseFor(lead);
  for (const lifetimeHours of [0, 5, 48, "24", 100000]) {
    await assert.rejects(code(lead, caseId, { kind: "group", lifetimeHours }), { code: "INVALID" });
    await assert.rejects(code(lead, caseId, { kind: "one", lifetimeHours }), { code: "INVALID" });
  }
  const before = Date.now();
  const usual = await code(lead, caseId, {});
  assert.equal(usual.kind, "one");
  assert.ok(Math.abs(usual.expiresAt - before - 72 * HOUR) < 60_000, "one person, 3 days, when nothing is chosen");
});

test("team invites and group codes expire at each lifetime", async () => {
  const lead = await approved();
  const caseId = await caseFor(lead);
  for (const hours of LIFETIME_HOURS) {
    const made = await invite({ hours: String(hours) });
    const group = await code(lead, caseId, { kind: "group", lifetimeHours: hours });
    const early = await approved(), late = await approved();
    offset += hours * HOUR - 60_000;
    await phone(made).enrol();
    assert.equal((await join_(early, group.shareToken)).pending, true, `${hours} h, just before`);
    offset += 120_000;
    await assert.rejects(phone(made).enrol(), { code: "INVITE_EXPIRED", message: /expired/ });
    await assert.rejects(join_(late, group.shareToken), { code: "CODE_EXPIRED", message: /expired/ });
  }
});

test("devices at once: the last place goes to one, and no device counts twice", async () => {
  const made = await invite({ max: "3" });
  const crowd = Array.from({ length: 8 }, () => phone(made));
  const results = await Promise.allSettled(crowd.map((who) => who.enrol()));
  const inside = crowd.filter((_, i) => results[i].status === "fulfilled");
  assert.equal(inside.length, 3);
  for (const result of results) if (result.status === "rejected") assert.equal((result.reason as { code: string }).code, "INVITE_FULL");
  // A lost reply is repeated safely, even though the invite is now full.
  assert.equal((await inside[0].enrol()).status, "pending");
  assert.equal((await inside[0].enrol()).status, "pending");
  assert.match((await admin(hub.adminPort, "/invites")).body, /3 of 3/);

  const two = await invite({ max: "2" });
  const first = phone(two);
  await Promise.all([first.enrol(), first.enrol()]);
  await phone(two).enrol();
  await assert.rejects(phone(two).enrol(), { code: "INVITE_FULL", message: /limit/ });
});

test("cancelling stops new devices only, and the list shows which invite each used", async () => {
  const made = await invite({ label: "Night shift" });
  const inside = phone(made);
  await inside.enrol();
  await post("/approve", { device: inside.id });
  const [row] = await sql("select digest from hub_setup_codes where label = 'Night shift'");
  await post("/invite-cancel", { invite: row.digest });
  await assert.rejects(phone(made).enrol(), { code: "INVITE_CANCELLED", message: /cancelled/ });
  assert.equal(await statusOf(inside), "approved");
  assert.equal((await inside.enrol()).status, "approved");
  assert.match((await admin(hub.adminPort, "/devices")).body, /<td data-label="Invite">Night shift<\/td><td data-label="Status"><span class="badge ok">Approved<\/span>/);
  assert.match((await admin(hub.adminPort, "/invites")).body, /Cancelled/);
});

test("a dead invite explains itself only to a real code, stores nothing, and keeps only a hash", async () => {
  const made = await invite();
  assert.match(made.sheet, /shown once/);
  assert.match(made.sheet, /No internet address is set/);
  assert.equal((await admin(hub.adminPort, made.location)).status, 404, "the sheet is shown once");
  const stored = JSON.stringify([await sql("select * from hub_setup_codes"), await sql("select * from hub_code_uses")]);
  assert.ok(!stored.includes(made.details.c));
  offset += 25 * HOUR;
  const guess = device({ ...made.details, c: "not-the-code" }, "Guess", "g");
  await assert.rejects(guess.enrol(), { code: "CODE_INVALID", message: /not valid/ });
  const before = await sql("select (select count(*) from hub_devices) d, (select count(*) from hub_code_uses) u, (select count(*) from hub_seen_requests) s");
  await assert.rejects(phone(made).enrol(), { code: "INVITE_EXPIRED" });
  const after_ = await sql("select (select count(*) from hub_devices) d, (select count(*) from hub_code_uses) u, (select count(*) from hub_seen_requests) s");
  assert.deepEqual(after_, before);
  for (let i = 0; i < 12; i++) await guess.enrol().catch(() => {});
  await assert.rejects(guess.enrol(), { code: "TOO_MANY_ATTEMPTS" });
  offset += 61_000;
});

test("automatic approval is off unless chosen, and one approval always remains", async () => {
  const usual = await invite();
  assert.equal((await phone(usual).enrol()).status, "pending");
  const open = await invite({ auto: "yes" });
  const unseen = phone(open);
  assert.equal((await unseen.enrol()).status, "approved");

  // Turning lead approval off also turns automatic approval off on invites already made.
  await policy({ leadApproval: false });
  assert.equal((await phone(open).enrol()).status, "pending");
  assert.equal((await post("/invite", { label: "No", hours: "24", max: "", auto: "yes" })).status, 400);

  const lead = await approved(), seen = await approved();
  const caseId = await caseFor(lead);
  const group = await code(lead, caseId);
  // A device nobody looked at still needs the lead.
  assert.equal((await join_(unseen, group.shareToken)).pending, true);
  await assert.rejects(pull(unseen, caseId), { status: 403 });
  assert.equal((await join_(seen, group.shareToken)).role, "assisting");
  await pull(seen, caseId);
  // Never a second device with a badge already on the case, without the lead.
  const twin = await approved(seen.badge);
  assert.equal((await join_(twin, group.shareToken)).pending, true);
  // A person the lead removed is not let back in by the setting.
  await decide(lead, caseId, seen.id, "remove");
  await assert.rejects(join_(seen, group.shareToken), { code: "JOIN_DECLINED" });
  assert.equal((await join_(seen, (await code(lead, caseId)).shareToken)).pending, true);
  // A one-person code always needs the lead.
  const other = await approved();
  assert.equal((await join_(other, (await code(lead, caseId, { kind: "one" })).shareToken)).pending, true);
  await policy();
});

test("a removed device waits for the administrator even with an automatic invite", async () => {
  const open = await invite({ auto: "yes" });
  const who = phone(open);
  await who.enrol();
  await post("/remove", { device: who.id });
  await assert.rejects(who.enrol(), { code: "DEVICE_REMOVED" });
  const again = await invite({ auto: "yes" });
  await who.client.json("POST", "/enrol", { setupCode: again.details.c, name: who.name, badge: who.badge, deviceName: "Again" });
  assert.equal(await statusOf(who), "pending");
});

test("many people on one group code: counted once each, the lead approves, and can cancel", async () => {
  const lead = await approved();
  const caseId = await caseFor(lead);
  const group = await code(lead, caseId);
  const crew = [];
  for (let i = 0; i < 6; i++) crew.push(await approved());
  const asked = await Promise.all(crew.map((who) => join_(who, group.shareToken)));
  assert.ok(asked.every((a) => a.pending));
  await join_(crew[0], group.shareToken);
  for (const who of crew.slice(0, 2)) await decide(lead, caseId, who.id, "approve");
  const find = async () => (await codes(lead, caseId)).find((c) => c.kind === "group");
  assert.deepEqual([(await find()).joined, (await find()).waiting, (await find()).state], [2, 4, "open"]);
  await assert.rejects(codes(crew[0], caseId), { status: 403 });
  await assert.rejects(crew[0].client.json("POST", `/api/cases/${caseId}/invite-codes/${(await find()).id}`, { decision: "cancel" }), { status: 403 });
  await lead.client.json("POST", `/api/cases/${caseId}/invite-codes/${(await find()).id}`, { decision: "cancel" });
  await assert.rejects(join_(await approved(), group.shareToken), { code: "CODE_CANCELLED", message: /cancelled/ });
  assert.equal((await join_(crew[3], group.shareToken)).pending, true, "asked before the cancel");
  assert.equal((await members(lead, caseId)).filter((m) => m.status === "pending").length, 4);
});

test("the administrator's group code settings apply to codes already made", async () => {
  const lead = await approved();
  const caseId = await caseFor(lead);
  const group = await code(lead, caseId, { kind: "group", lifetimeHours: 504 });
  await policy({ maxHours: 6 });
  await assert.rejects(code(lead, caseId, { kind: "group", lifetimeHours: 12 }), { code: "LIFETIME_TOO_LONG" });
  offset += 7 * HOUR;
  await assert.rejects(join_(await approved(), group.shareToken), { code: "CODE_EXPIRED" });
  await policy({ groupCodes: false });
  await assert.rejects(code(lead, caseId), { code: "GROUP_CODES_OFF" });
  await assert.rejects(join_(await approved(), group.shareToken), { code: "CODE_CANCELLED", message: /turned off/ });
  assert.deepEqual(await lead.client.json("GET", "/api/hub/policy"), { groupCodes: false, maxGroupHours: 504, leadApproval: true });
  await policy();
});

test("a restart part-way keeps places used, codes and settings", async () => {
  const lead = await approved();
  const caseId = await caseFor(lead);
  const made = await invite({ max: "2" });
  const first = phone(made);
  await first.enrol();
  const group = await code(lead, caseId);
  const early = await approved();
  await join_(early, group.shareToken);
  await policy({ maxHours: 72 });
  const ports = { port: hub.port, adminPort: hub.adminPort };
  await hub.close();
  hub = await startHub({ ...options(dataDir), ...ports });
  assert.equal((await first.enrol()).status, "pending");
  await phone(made).enrol();
  await assert.rejects(phone(made).enrol(), { code: "INVITE_FULL" });
  assert.equal((await join_(await approved(), group.shareToken)).pending, true);
  assert.equal((await codes(lead, caseId)).find((c) => c.kind === "group").waiting, 2);
  await assert.rejects(code(lead, caseId, { kind: "group", lifetimeHours: 168 }), { code: "LIFETIME_TOO_LONG" });
  await policy();
});
