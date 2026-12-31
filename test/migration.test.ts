/** A data folder made by the earlier Hub (first migration only) opens with nothing lost. */
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { scryptSync } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { emptyScene } from "@workspace/scene-core";
import { createKeyPair, toBase64Url } from "@workspace/hub-core";
import { digestShareToken, generateShareToken } from "@workspace/sync-core";
import { startHub } from "../src/hub";
import { device, download, join_, PASSWORD, photo, pull, root, sha256, tempDir } from "./harness";

test("devices, cases, photos and codes from the earlier Hub carry over", async () => {
  const dir = tempDir(), old = tempDir();
  // The earlier Hub's schema: its one migration and nothing after it.
  mkdirSync(join(old, "meta"));
  cpSync(join(root, "migrations", "0000_init.sql"), join(old, "0000_init.sql"));
  const journal = JSON.parse(readFileSync(join(root, "migrations", "meta", "_journal.json"), "utf8"));
  writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }));
  const hubKey = createKeyPair();
  writeFileSync(join(dir, "hub.key"), toBase64Url(hubKey.secretKey));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({
    name: "Old Depot", passwordSalt: "salt", passwordHash: scryptSync(PASSWORD, "salt", 32).toString("base64"), tailscaleUrl: "https://old.example.ts.net",
  }));

  const hubKeyText = toBase64Url(hubKey.publicKey);
  const details = { v: 1 as const, k: hubKeyText, a: [] as string[], c: "unused", n: "Old Depot" };
  const lead = device(details, "Alex", "100"), colleague = device(details, "Sam", "200"), gone = device(details, "Gone", "300");
  const bytes = Buffer.alloc(40_000, 7), file = photo("media:m1", bytes);
  const snapshot = { id: "old-case", scene: emptyScene(), notes: "kept", photoLog: [], mediaItems: [{ id: "m1", type: "photo", uri: `missing-media:media-${file.sha256}.jpg` }] };
  const token = generateShareToken(), now = Date.now();

  const client = new PGlite(join(dir, "database"));
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: old });
  for (const [who, status] of [[lead, "approved"], [colleague, "approved"], [gone, "removed"]] as const) {
    await client.query("insert into hub_devices (device_id, public_key, name, badge_id, device_name, status, created_at, last_seen_at) values ($1,$2,$3,$4,'Phone',$5,1,1)",
      [who.id, who.publicKey, who.name, who.badge, status]);
  }
  await client.query("insert into case_versions (case_id, case_snapshot, version, lead_badge_id, lead_name) values ($1,$2,3,'100','Alex')", ["old-case", JSON.stringify(snapshot)]);
  await client.query("insert into hub_members (case_id, device_id, role, status, requested_at) values ('old-case',$1,'lead','approved',1)", [lead.id]);
  await client.query("insert into shared_cases (case_id, share_token, lead_name, lead_badge_id, allowed_role, case_snapshot, version, created_at) values ('old-case',$1,'Alex','100','assisting','{}',0,$2)",
    [digestShareToken(token), now]);
  await client.query("insert into hub_photos (case_id, ref, sha256, size, ext, confirmed_at) values ('old-case','media:m1',$1,$2,'jpg',1)", [file.sha256, bytes.length]);
  await client.close();
  const folder = join(dir, "photos", sha256(Buffer.from("old-case")).slice(0, 32));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, file.sha256), bytes);

  const hub = await startHub({ dataDir: dir, migrationsFolder: join(root, "migrations"), port: 0, adminPort: 0, host: "127.0.0.1" });
  try {
    const local = { ...details, a: [`http://127.0.0.1:${hub.port}`] };
    const again = (who: typeof lead) => device(local, who.name, who.badge, undefined, undefined, who.key);
    const [a, b, c] = [again(lead), again(colleague), again(gone)];
    const found = await pull(a, "old-case");
    assert.deepEqual([found.version, found.caseSnapshot.notes], [3, "kept"]);
    assert.deepEqual(await download(a, "old-case", file), bytes);
    await assert.rejects(pull(c, "old-case"), { code: "DEVICE_REMOVED" });
    // A join code made before the update still works once, within its 72 hours.
    assert.equal((await join_(b, token)).pending, true);
    assert.equal((await a.client.json<any>("GET", "/api/cases/old-case/invite-codes")).codes[0].kind, "one");
    assert.equal(hub.store.settings.name, "Old Depot");
    assert.equal(hub.store.settings.tailscaleUrl, "https://old.example.ts.net");
  } finally {
    await hub.close();
  }
});
