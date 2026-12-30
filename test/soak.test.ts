/**
 * 200 photos of 5 MB through a slow connection that keeps dropping, and the
 * memory and start-up figures. Takes a few minutes, so it runs only when
 * IGNIS_HUB_SOAK=1.
 */
import assert from "node:assert/strict";
import { createCipheriv, createHash } from "node:crypto";
import { connect as tcp, createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { HubUnreachableError } from "@workspace/hub-core";
import { emptyScene } from "@workspace/scene-core";
import {
  admin, ask, atLoopback, connect, decide, device, download, join_, kill, photo, publish, setupLink, sha256, startProcess, tempDir,
} from "./harness";

const COUNT = Number(process.env.IGNIS_HUB_SOAK_PHOTOS ?? 200);
const SIZE = 5 * 1024 * 1024;
const RATE = 40 * 1024 * 1024; // bytes per second through the proxy
const MB = (bytes: number) => Math.round(bytes / 1024 / 1024);

/** Repeatable bytes, so nothing but the current photo is held. */
const photoBytes = (index: number) => {
  const key = createHash("sha256").update(`photo-${index}`).digest();
  return createCipheriv("aes-256-ctr", key, Buffer.alloc(16)).update(Buffer.alloc(SIZE));
};

/** Throttles, and cuts each connection after a random few megabytes. */
async function flakyProxy(target: number) {
  let drops = 0;
  const server = createServer((from) => {
    const to = tcp(target, "127.0.0.1");
    let budget = 2_000_000 + Math.random() * 30_000_000;
    const pipe = (source: typeof from, sink: typeof from) => {
      source.on("data", (chunk) => {
        budget -= chunk.length;
        if (budget < 0) { drops++; from.destroy(); to.destroy(); return; }
        sink.write(chunk);
        source.pause();
        setTimeout(() => source.resume(), (chunk.length / RATE) * 1000);
      });
      source.on("error", () => sink.destroy());
      source.on("close", () => sink.destroy());
    };
    pipe(from, to);
    pipe(to, from);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as AddressInfo).port, drops: () => drops, close: () => server.close() };
}

test("200 photos of 5 MB through a slow, dropping connection", { skip: process.env.IGNIS_HUB_SOAK !== "1", timeout: 900_000 }, async () => {
  const dir = tempDir();
  const first = await startProcess(dir);
  await kill(first.child, "SIGTERM");
  const hub = await startProcess(dir);
  const memory = () => ask<{ rss: number; maxRss: number }>(hub.child, "memory");
  await new Promise((done) => setTimeout(done, 3000));
  const idle = await memory();
  const proxy = await flakyProxy(hub.port);
  try {
    const lead = device(atLoopback(await setupLink(hub), proxy.port), "Alex", "100");
    for (;;) { try { await lead.enrol(); break; } catch (error) { if (!(error instanceof HubUnreachableError)) throw error; lead.client.forgetRoute(); } }
    await admin(hub.adminPort, "/approve", { form: { device: lead.id } });
    const colleague = await connect(hub, "Sam", "200");
    const caseId = "soak-case";
    const mediaItems = Array.from({ length: COUNT }, (_, i) => ({ id: `m${i}`, type: "photo", uri: `missing-media:media-${sha256(photoBytes(i))}.jpg` }));
    const snapshot = { id: caseId, incidentName: "Made-up soak", scene: emptyScene(), mediaItems, photoLog: [] };
    let share: { shareToken: string };
    for (;;) { try { share = await publish(lead, snapshot); break; } catch (error) { if (!(error instanceof HubUnreachableError)) throw error; lead.client.forgetRoute(); } }
    await join_(colleague, share.shareToken);
    for (;;) { try { await decide(lead, caseId, colleague.id, "approve"); break; } catch (error) { if (!(error instanceof HubUnreachableError)) throw error; lead.client.forgetRoute(); } }

    let held: { index: number; bytes: Buffer } | undefined;
    const files = mediaItems.map((item, index) => {
      const bytes = photoBytes(index);
      return {
        ...photo(`media:${item.id}`, bytes),
        read: async (offset: number, length: number) => {
          if (held?.index !== index) held = { index, bytes: photoBytes(index) };
          return held.bytes.subarray(offset, offset + length);
        },
      };
    });
    let peak = idle.rss, interrupted = 0;
    const sampler = setInterval(() => { void memory().then((m) => { peak = Math.max(peak, m.rss); }); }, 1000);
    const started = Date.now();
    for (;;) {
      try {
        const result = await lead.client.uploadPhotos(caseId, files);
        if (result.sent === COUNT) break;
      } catch (error) {
        if (!(error instanceof HubUnreachableError)) throw error;
        interrupted++;
        lead.client.forgetRoute();
      }
    }
    clearInterval(sampler);
    const seconds = Math.round((Date.now() - started) / 1000);
    const end = await memory();
    peak = Math.max(peak, end.rss, end.maxRss);

    const listed = await colleague.client.listPhotos(caseId);
    assert.equal(listed.length, COUNT);
    for (const index of [0, Math.floor(COUNT / 2), COUNT - 1]) {
      const file = listed.find((f) => f.ref === `media:m${index}`)!;
      assert.ok((await download(colleague, caseId, file)).equals(photoBytes(index)), `photo ${index} is intact`);
    }
    assert.ok(proxy.drops() > 0 && interrupted > 0, "the connection really dropped");
    console.log(`SOAK photos=${COUNT} seconds=${seconds} connectionDrops=${proxy.drops()} resumed=${interrupted} startMs=${hub.startMs} firstStartMs=${first.startMs} idleMB=${MB(idle.rss)} peakMB=${MB(peak)} afterMB=${MB(end.rss)}`);
  } finally {
    proxy.close();
    await kill(hub.child, "SIGTERM");
  }
});
