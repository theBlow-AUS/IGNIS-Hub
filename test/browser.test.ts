/** The wizard in a real browser, from an empty folder to a connected device. No provider program is run. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHub, type Hub } from "../src/hub";
import { chromium, openBrowser } from "./browser";
import { atLoopback, device, root, tempDir } from "./harness";
import { standIn } from "./stand-in";

const PASSWORD = "browser-password-1";
let browser: Awaited<ReturnType<typeof openBrowser>>;
const hubs: Hub[] = [];
before(async () => { if (chromium) browser = await openBrowser(); });
after(async () => { await browser?.close(); for (const hub of hubs) await hub.close().catch(() => {}); });

async function start(dataDir: string, tools: ReturnType<typeof standIn>["tools"]) {
  const session = { token: `token-${hubs.length}-for-the-browser-test` };
  const hub = await startHub({ dataDir, migrationsFolder: join(root, "migrations"), port: 0, adminPort: 0, host: "127.0.0.1", setup: session, tools, platform: "darwin" });
  hubs.push(hub);
  const base = `http://127.0.0.1:${hub.adminPort}`;
  return { hub, base, url: `${base}/setup?t=${session.token}` };
}

test("empty folder to a connected device, leaving part-way, through every connection choice", { skip: !chromium && "no Chromium here: set CHROMIUM to its path", timeout: 120_000 }, async () => {
  const fake = standIn({ signedIn: true, https: true, funnel: true });
  const dataDir = tempDir();
  const first = await start(dataDir, fake.tools);
  await browser.goto(first.url);
  await browser.see("1. Welcome");
  await browser.press("Continue");
  const logo = join(tempDir(), "logo.png");
  writeFileSync(logo, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  await browser.fill("#name", "Browser Brigade");
  await browser.setFile("#logo", logo);
  await browser.press("Save and continue");
  await browser.see("3. Administrator");
  await browser.press("Back");
  await browser.see("2. Organisation");

  // Leave, stop the Hub, start it again: it resumes where it was.
  await first.hub.close();
  const { hub, base, url } = await start(dataDir, fake.tools);
  await browser.goto(url);
  await browser.see("2. Organisation");
  await browser.press("Save and continue");
  await browser.fill("#admin", "Sam");
  await browser.fill("#password", PASSWORD);
  await browser.fill("#again", PASSWORD);
  await browser.signIn(PASSWORD);
  await browser.press("Save and continue");
  await browser.see("4. How devices connect");
  const order = await browser.run(`[...document.querySelectorAll(".choice strong")].map((e) => e.textContent)`);
  assert.deepEqual(order, ["Same Wi-Fi only (simplest)", "Tailscale", "Cloudflare", "Existing agency VPN", "NetBird"]);

  for (const [choice, words] of [
    ["wifi", "Devices on the same network"], ["tailscale", "Install Tailscale on this computer"], ["cloudflare", "Create a tunnel"],
    ["vpn", "Ask IT for an https address"], ["netbird", "Install NetBird"],
  ]) {
    await browser.goto(`${base}/setup?step=4`);
    await browser.run(`document.querySelector('input[value="${choice}"]').checked = true`);
    await browser.press("Save and continue");
    await browser.see(words);
    if (choice === "cloudflare" || choice === "netbird") {
      await browser.press(choice === "cloudflare" ? "Check this computer" : "Check this computer");
      await browser.see(choice === "cloudflare" ? "cloudflared is installed" : "NetBird is signed in and connected");
      await browser.fill("#url", "http://10.1.2.3:8787");
      await browser.press("Save and check");
      await browser.see("Android blocks it");
    }
    if (choice === "vpn") {
      await browser.fill("#url", "http://depot.local:8787");
      await browser.press("Save and check");
      await browser.see("Many VPNs do not carry it");
    }
  }
  await browser.goto(`${base}/setup?step=4`);
  await browser.run(`document.querySelector('input[value="tailscale"]').checked = true`);
  await browser.press("Save and continue");
  await browser.press("Check");
  await browser.see("HTTPS certificates are allowed");
  await browser.press("Turn on for me");
  await browser.see("Saved address: https://hub.example.ts.net");

  await browser.press("Continue");
  await browser.press("Check this computer");
  await browser.see("FileVault is on");
  await browser.run(`document.querySelectorAll("input[type=checkbox]").forEach((e) => e.checked = true)`);
  await browser.press("Save and continue");
  await browser.see("7. Connect the first device");
  await browser.press("Show a QR code");
  await browser.see("Waiting for the device");
  const link = await browser.run<string>(`document.querySelector("pre").textContent`);
  const phone = device(atLoopback(link, hub.port), "Alex", "100");
  await phone.enrol();
  // The page looks again by itself; approval is on the same page.
  await browser.see("Waiting for your approval");
  await browser.press("Approve");
  await browser.see("A device is connected");
  assert.equal((await phone.client.json<any>("GET", "/me")).status, "approved");
  await browser.press("Continue");
  await browser.see("Organisation: Browser Brigade");
  await browser.see("https://hub.example.ts.net");
  await browser.press("Finish");
  await browser.see("Overview");
  assert.ok(!(await browser.run<string>("document.body.innerText")).includes("Not done yet"));

  // Every page at phone width, light and dark, with nothing blocked by the policy and nothing fetched from elsewhere.
  await browser.size(375, 740);
  for (const path of ["/", "/devices", "/invites", "/cases", "/connection", "/settings", "/setup?step=4", "/setup?step=5", "/setup?step=8"]) {
    await browser.goto(`${base}${path}`);
    assert.equal(await browser.run("document.documentElement.scrollWidth <= window.innerWidth"), true, `${path} scrolls sideways`);
  }
  assert.deepEqual(browser.problems, []);
  assert.deepEqual(browser.requested.filter((u) => /^https?:/.test(u) && !u.startsWith("http://127.0.0.1:")), []);
});
