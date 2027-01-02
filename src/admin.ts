/** The administrator pages. Loopback only; they can look at cases but never edit them. */
import { timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { eq, inArray } from "drizzle-orm";
import QRCode from "qrcode";
import { LIFETIME_HOURS, lifetimeLabel, pairingLink, randomBytes, toBase64Url } from "@workspace/hub-core";
import { cancelInvite, createInvite, invitesByDevice, listInvites, policyOf, savePolicy, type InviteRequest } from "./codes";
import type { PhotoStore } from "./files";
import { MAX_LOGO_BYTES, readLogo, removeLogo, saveLogo, saveName } from "./organisation";
import { checkAddress, localAddresses, type Reachability } from "./reach";
import { caseVersionsTable, hubDevicesTable, hubMembersTable, hubPhotosTable } from "./schema";
import { assertOutsideRepository, passwordMatches, setPassword, type HubStore } from "./store";
import {
  addressProblem, checkComputer, checkOther, checkTailscale, EXPOSED_WARNING, turnOnFunnel, type Check, type Platform, type Tools,
} from "./providers";
import {
  CHOICES, checkList, instructions, next, progress, running, SKIPPABLE, STEPS, stepLinks, stepSection, type Choice,
} from "./wizard";
import { badge, button, copyable, CSP, escape, layout, loadAssets, section, table, type Frame } from "./ui";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** Refuses anything that did not come straight from a browser on this computer. */
export function isLocalAdminRequest(req: IncomingMessage, port: number): boolean {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  return LOOPBACK.has(req.socket.remoteAddress ?? "") && hosts.includes(req.headers.host ?? "")
    && !Object.keys(req.headers).some((h) => h.startsWith("x-forwarded-") || h.startsWith("tailscale-") || h === "forwarded");
}

const NO_INTERNET = "No internet address is set. This invite holds only this computer’s local addresses, which can change during a long invite.";
const when = (time: number) => new Date(time).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" });
const lifetimes = (selected: number) => LIFETIME_HOURS.map((h) => `<option value="${h}"${h === selected ? " selected" : ""}>${lifetimeLabel(h)}</option>`).join("");
const deviceBadge = (status: string, automatic: boolean) =>
  status === "approved" ? badge("ok", automatic ? "Approved automatically" : "Approved") : status === "pending" ? badge("warn", "Waiting") : badge("bad", "Removed");

class Refused extends Error {}

/** The one-time token printed for a first run, and the cookie the first browser to use it is given. */
export type SetupSession = { token: string; cookie?: string };

export type AdminOptions = {
  adminPort: () => number; devicePort: () => number; assetsFolder: string;
  setup?: SetupSession; platform: Platform; tools: Tools; moveTo?: (dataDir: string) => void;
};
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createAdmin(store: HubStore, photos: PhotoStore, options: AdminOptions) {
  const publicKey = toBase64Url(store.key.publicKey);
  const asset = loadAssets(options.assetsFolder);
  let reach: Reachability[] = [];
  let link: { url: string; expires: number } | undefined;

  /** A Hub set up before the wizard counts as finished, so it is never shown it unasked. */
  const setup = () => (store.settings.setup ??= { step: 1, finished: true, skipped: [] });
  /** What the last button press found; nothing is run without one. */
  let found: { provider?: Check[]; computer?: Check[]; output?: string; exposed?: boolean } = {};
  const internet = () => store.settings.tailscaleUrl;
  const fromOutside = () => setup().connection !== "vpn" && !!internet()?.startsWith("https:");

  async function check() {
    const addresses = localAddresses(options.devicePort());
    reach = await Promise.all([
      ...addresses.map((a) => checkAddress(a, publicKey, false)),
      ...(internet() ? [checkAddress(internet()!, publicKey, fromOutside())] : []),
    ]);
    const address = internet();
    const outside = address ? reach.find((result) => result.address === address) : undefined;
    if (address && outside) store.settings.internetCheck = { address, at: Date.now(), reached: outside.ok };
    else delete store.settings.internetCheck;
    store.saveSettings();
  }

  const linkFor = (code: string) => pairingLink({
    v: 1, k: publicKey, a: localAddresses(options.devicePort()).slice(0, 8), c: code, n: store.settings.name,
    ...(store.settings.tailscaleUrl && { t: store.settings.tailscaleUrl }),
  });

  async function newSetupLink(): Promise<string> {
    const { code, expiresAt } = await createInvite(store, { kind: "one" });
    const url = linkFor(code);
    link = { url, expires: expiresAt };
    return url;
  }

  const frame = (current?: string): Frame => ({ organisation: store.settings.name, logo: !!store.settings.logo, current });
  const show = (path: string, title: string, content: string) => layout(frame(path), title, content);
  const qr = (url: string) => QRCode.toString(url, { type: "svg", errorCorrectionLevel: "L" }).then((svg) => `<div class="qr">${svg}</div>`);

  const reachTable = () => table(["Address", "Result", ""], reach.map((r) =>
    [escape(r.address), badge(r.ok ? "ok" : "bad", r.ok ? "Reachable" : "Not reachable"), escape(r.explanation)]), "Not checked yet, or no network.");
  const internetStatus = () => {
    const address = internet();
    if (!address) return `<p><strong>No internet address is set.</strong> Devices can connect only through the Hub’s local network.</p>`;
    const previous = store.settings.internetCheck?.address === address ? store.settings.internetCheck : undefined;
    const checked = previous
      ? `Last check ${escape(when(previous.at))}: ${previous.reached ? "reached this Hub through the internet address." : "did not reach this Hub through the internet address."}`
      : "The internet address has not been checked yet.";
    return `<p><strong>Internet address is set:</strong> <code>${escape(address)}</code><br>${checked}</p>`;
  };

  async function deviceRows(only?: string, approveAt = "/approve") {
    const devices = (await store.db.select().from(hubDevicesTable)).filter((d) => !only || d.status === only);
    const via = await invitesByDevice(store);
    return devices.map((d) => [
      escape(d.name), escape(d.badgeId), `${escape(d.deviceName)}<br><small class="muted">${escape(d.deviceId)}</small>`,
      escape(via.get(d.deviceId) ?? ""), deviceBadge(d.status, d.approvedBy === "invite"), escape(when(d.lastSeenAt)),
      `${d.status === "pending" ? button(approveAt, "Approve", { device: d.deviceId }) : ""}${d.status !== "removed"
        ? button("/remove-ask", "Remove", { device: d.deviceId }, true) : button("/allow", "Allow again", { device: d.deviceId }, true)}`,
    ]);
  }
  const DEVICE_HEADINGS = ["Name (as typed, not verified)", "Badge", "Device", "Invite", "Status", "Last seen", ""];

  async function overview(): Promise<string> {
    const devices = await store.db.select().from(hubDevicesTable);
    const cases = await store.db.select().from(caseVersionsTable);
    const open = (await listInvites(store)).filter((i) => i.cancelledAt === null && i.expiresAt > Date.now()).length;
    const count = (status: string) => devices.filter((d) => d.status === status).length;
    const waiting = await deviceRows("pending");
    const left = await stepsLeft();
    return show("/", "Overview", `${found.exposed ? `<p class="notice"><strong>${escape(EXPOSED_WARNING)}</strong></p>` : ""}
${left.length ? section("Setup", `<p>Not done yet:</p><ul>${left.map((n) => `<li><a href="/setup?step=${n}">${escape(STEPS[n - 1])}</a></li>`).join("")}</ul>`) : ""}${waiting.length ? section("Waiting for approval", table(DEVICE_HEADINGS, waiting, "")) : ""}
${section("", `<dl class="stats"><div><dt>Devices approved</dt><dd>${count("approved")}</dd></div><div><dt>Waiting</dt><dd>${count("pending")}</dd></div>
<div><dt>Open team invites</dt><dd>${open}</dd></div><div><dt>Cases</dt><dd>${cases.length}</dd></div>
<div><dt>Storage used</dt><dd>${((await photos.bytesUsed()) / 1024 / 1024).toFixed(1)} MB</dd></div></dl>`)}
${section("Internet connection", `${internetStatus()}<p><a class="button secondary" href="/connection">Check connection</a></p>`)}
${section("Connect a device", `<p><a class="button" href="/invites">Show a QR code</a> <a class="button secondary" href="/setup?step=1">Run setup again</a></p>`)}`);
  }

  async function devicesPage() {
    return show("/devices", "Devices", section("", `${table(DEVICE_HEADINGS, await deviceRows(), "No devices yet.")}
<p class="muted">Removing a device stops all further access straight away. Copies already on that device stay there. “Allow again” brings a removed device back with the cases it had, unless a lead has since removed it from one.</p>`));
  }

  async function invitesPage() {
    const policy = policyOf(store);
    const current = link && link.expires > Date.now()
      ? `${await qr(link.url)}<p>Valid until ${escape(new Date(link.expires).toLocaleTimeString("en-AU"))}. One device only. Or paste this link into the app:</p>${copyable(link.url)}` : "";
    const invites = (await listInvites(store)).map((i) => [
      `${escape(i.label)}${i.autoApprove ? "<br><small>Approves automatically</small>" : ""}`, escape(when(i.expiresAt)),
      `${i.joined}${i.maxDevices === null ? "" : ` of ${i.maxDevices}`}`,
      i.cancelledAt !== null ? badge("bad", "Cancelled") : i.expiresAt <= Date.now() ? badge("", "Expired") : badge("ok", "Open"),
      i.cancelledAt !== null || i.expiresAt <= Date.now() ? "" : button("/invite-cancel", "Cancel invite", { invite: i.digest }, true),
    ]);
    return show("/invites", "Invites", `${section("One device", `<p>Works once, for 10 minutes. In the app: Settings &gt; Ignis Hub (preview) &gt; Scan QR code.</p>${button("/setup-code", "Show a new QR code")}${current}`)}
${section("Team invite", `<p>One QR code for many devices.</p>${store.settings.tailscaleUrl ? "" : `<p class="notice">${NO_INTERNET}</p>`}
<form method="post" action="/invite"><p><label for="label">Label</label><input id="label" name="label" type="text" maxlength="80"></p>
<p><label for="hours">Lasts</label><select id="hours" name="hours">${lifetimes(24)}</select></p>
<p><label for="max">Most devices (empty for no limit)</label><input id="max" name="max" type="number" min="1" max="1000"></p>
<p><label><input type="checkbox" name="auto" value="yes"${policy.leadApproval ? "" : " disabled"}>Approve devices automatically</label></p>
<p class="notice"><strong>Warning:</strong> with automatic approval, anyone who gets this QR code is connected without you checking who they are.</p><button>Create team invite</button></form>
<h3>Team invites made</h3>${table(["Invite", "Expires", "Devices joined", "State", ""], invites, "No team invites.")}<p class="muted">Cancelling stops new devices only.</p>`)}`);
  }

  async function casesPage() {
    const cases = await store.db.select().from(caseVersionsTable);
    const files = await store.db.select().from(hubPhotosTable);
    return show("/cases", "Cases", section("", table(["Case", "Lead", "Changes", "Photos held"], cases.map((c) => {
      const snapshot = c.caseSnapshot as Record<string, unknown>;
      return [`<a href="/case?id=${encodeURIComponent(c.caseId)}">${escape(snapshot.incidentName || snapshot.title || c.caseId)}</a>`,
        escape(c.leadName), String(c.version), String(files.filter((f) => f.caseId === c.caseId).length)];
    }), "No cases yet.")));
  }

  async function viewCase(id: string): Promise<string | null> {
    const [found] = await store.db.select().from(caseVersionsTable).where(eq(caseVersionsTable.caseId, id));
    if (!found) return null;
    const members = await store.db.select().from(hubMembersTable).where(eq(hubMembersTable.caseId, id));
    const devices = members.length ? await store.db.select().from(hubDevicesTable)
      .where(inArray(hubDevicesTable.deviceId, members.map((m) => m.deviceId))) : [];
    return show("/cases", "Case (read only)", `${section("Who has it", `<ul>${members.map((m) =>
      `<li>${escape(devices.find((d) => d.deviceId === m.deviceId)?.name)}: ${escape(m.role)} (${escape(m.status)})</li>`).join("")}</ul>`)}
${section("Case details", `<pre>${escape(JSON.stringify(found.caseSnapshot, null, 2))}</pre>`)}`);
  }

  function connectionPage() {
    return show("/connection", "Connection", `${found.exposed ? `<p class="notice"><strong>${escape(EXPOSED_WARNING)}</strong></p>` : ""}${section("Addresses", `${internetStatus()}${reachTable()}${button("/check", "Check addresses")}`)}
${section("How devices connect", `<p>${escape(CHOICES.find((c) => c.id === setup().connection)?.name ?? (internet() ? "An address from elsewhere is saved." : "Same Wi-Fi only."))}</p><p><a class="button secondary" href="/setup?step=4">Change</a></p>`)}
${section("Internet address", `<form method="post" action="/tailscale"><p><label for="url">HTTPS address that reaches this Hub from outside, such as a Tailscale Funnel or Cloudflare address</label>
<input id="url" name="url" type="url" placeholder="https://name.tailnet.ts.net" value="${escape(store.settings.tailscaleUrl)}"></p><button>Save</button></form>`)}`);
  }

  function settingsPage() {
    const policy = policyOf(store);
    return show("/settings", "Settings", `${section("Setup", `<p>Go through the setup steps again. Nothing is deleted.</p><p><a class="button secondary" href="/setup?step=1">Run setup again</a></p>`)}${section("Organisation", `<form method="post" action="/organisation" enctype="multipart/form-data">
<p><label for="name">Name</label><input id="name" name="name" type="text" maxlength="80" required value="${escape(store.settings.name)}"></p>
<p><label for="logo">Logo: PNG or JPEG, at most 512 KB and 1024 by 1024 pixels</label><input id="logo" name="logo" type="file" accept="image/png,image/jpeg"></p>
${store.settings.logo ? `<p><label><input type="checkbox" name="removeLogo" value="yes">Remove the current logo</label></p>` : ""}<button>Save</button></form>
<p class="muted">Connected devices show this as “${escape(store.settings.name)}, on Ignis Hub”.</p>`)}
${section("Group join codes", `<form method="post" action="/policy">
<p><label><input type="checkbox" name="groupCodes" value="yes"${policy.groupCodes ? " checked" : ""}>Leads may make group codes</label></p>
<p><label for="maxHours">Longest lifetime allowed</label><select id="maxHours" name="maxHours">${lifetimes(policy.maxGroupHours)}</select></p>
<p><label><input type="checkbox" name="leadApproval" value="yes"${policy.leadApproval ? " checked" : ""}>The lead approves each person who uses a group code</label></p>
<p class="muted">Turning this off also turns off automatic approval on every team invite, so one approval always remains.</p><button>Save</button></form>`)}`);
  }

  /** Invite sheets waiting to be shown, each only once. Kept in memory, never stored. */
  const sheets = new Map<string, { url: string; label: string; expiresAt: number; automatic: boolean }>();

  async function sheet(id: string): Promise<string | null> {
    const found = sheets.get(id);
    if (!found) return null;
    sheets.delete(id);
    return show("/invites", `Invite to ${store.settings.name}`, section("", `${store.settings.logo ? `<p><img src="/organisation-logo" alt="" width="96" height="96"></p>` : ""}
<p><strong>${escape(found.label)}</strong>. Works until ${escape(when(found.expiresAt))}.</p>${await qr(found.url)}
<ol><li>Open Ignis SE, then Settings &gt; Ignis Hub (preview).</li><li>Enter your name and badge number, then choose Scan QR code.</li>
<li>${found.automatic ? "You are connected straight away." : "Wait for the Hub administrator to approve this device."}</li></ol>
<div class="noprint"><p><strong>This QR code is shown once.</strong> Print this page now, or save the link below. Leaving the page does not cancel the invite.</p>
${store.settings.tailscaleUrl ? "" : `<p class="notice">${NO_INTERNET}</p>`}<p>Anyone holding this code can ask to connect until it expires. Cancel it if it goes astray.</p>
${copyable(found.url)}</div>`));
  }

  async function stepsLeft(): Promise<number[]> {
    const state = store.settings.setup;
    const approved = (await store.db.select().from(hubDevicesTable)).some((d) => d.status === "approved");
    return [
      ...(store.settings.name === "Ignis Hub" && !store.settings.logo ? [2] : []),
      ...(!state?.connection && !internet() ? [4] : []),
      ...(internet() || !state?.connection || state.connection === "wifi" ? [] : [5]),
      ...(state?.running?.sleep && state.running.disk ? [] : [6]),
      ...(approved ? [] : [7]),
    ];
  }

  async function wizard(step: number): Promise<string> {
    const locked = !store.settings.passwordHash;
    const state = setup();
    state.step = step;
    store.saveSettings();
    const left = await stepsLeft();
    const done = STEPS.map((_, i) => i + 1).filter((n) => n < 8 && !left.includes(n) && !(n === 5 && !state.connection && !internet()) && !(n === 3 && locked) && !(n === 1 && locked));
    const connection: Choice = state.connection ?? (internet() ? "tailscale" : "wifi");
    let body = "";
    if (step === 1) {
      body = `<p>This Hub lets your team’s devices share cases through this computer. It is a preview: use made-up cases only.</p>
<p>You need: this computer left switched on, a name and password, and an iPad or phone with a Hub-ready build of Ignis SE. About 10 minutes.</p>
${locked && options.moveTo ? `<form method="post" action="/setup/folder"><p><label for="folder">Data folder: where cases, photos and keys are kept</label><input id="folder" name="folder" type="text" required value="${escape(store.dir)}"></p><button>Continue</button></form>`
        : `<p>Data folder: <code>${escape(store.dir)}</code></p><p class="muted">To move it: stop the Hub, move the whole folder, and start with IGNIS_HUB_DATA set to its new place.</p>${next(1)}`}`;
    } else if (step === 2) {
      body = `<p>Devices show this as “name, on Ignis Hub”.</p><form method="post" action="/setup/organisation" enctype="multipart/form-data">
<p><label for="name">Organisation name</label><input id="name" name="name" type="text" maxlength="80" required value="${escape(store.settings.name === "Ignis Hub" ? "" : store.settings.name)}"></p>
<p><label for="logo">Logo (optional): PNG or JPEG, at most 512 KB and 1024 by 1024 pixels</label><input id="logo" name="logo" type="file" accept="image/png,image/jpeg"></p><button>Save and continue</button></form>`;
    } else if (step === 3) {
      body = `${locked ? "<p>After this your browser will ask you to sign in. Use your name and the password you choose here.</p>" : "<p>A password is set. Leave the password boxes empty to keep it.</p>"}
<form method="post" action="/setup/administrator"><p><label for="admin">Your name</label><input id="admin" name="admin" type="text" maxlength="80" required value="${escape(store.settings.adminName)}" autocomplete="username"></p>
<p><label for="password">Password, 8 or more characters</label><input id="password" name="password" type="password" minlength="8"${locked ? " required" : ""} autocomplete="new-password"></p>
<p><label for="again">The same password again</label><input id="again" name="again" type="password"${locked ? " required" : ""} autocomplete="new-password"></p><button>Save and continue</button></form>
<p class="muted">Only the password is checked when signing in. There is no password reset: see the README.</p>`;
    } else if (step === 4) {
      body = `<form method="post" action="/setup/connection">${CHOICES.map((c) => `<label class="choice"><input type="radio" name="choice" value="${c.id}"${c.id === connection ? " checked" : ""}><strong>${escape(c.name)}</strong><br>
Cost: ${escape(c.cost)}<br>On phones: ${escape(c.phones)}<br>Suits: ${escape(c.suits)}</label>`).join("")}<button>Save and continue</button></form>`;
    } else if (step === 5) {
      const choice = CHOICES.find((c) => c.id === connection)!;
      const outside = reach.find((r) => r.address === internet());
      const addressResult = found.output || outside ? `${found.output ? `<h3>What Tailscale said</h3><pre>${escape(found.output)}</pre>${[...found.output.matchAll(/https:\/\/login\.tailscale\.com\/[^\s"<>]+/g)].map((m) => `<p><a href="${escape(m[0])}" rel="noreferrer">Open the approval page</a></p>`).join("")}` : ""}
${outside ? `<p>${badge(outside.ok ? "ok" : "bad", outside.ok ? "Reachable" : "Not reachable")} ${escape(outside.address)}: ${escape(outside.explanation)}</p>` : ""}` : "";
      body = `<p><strong>${escape(choice.name)}</strong>. <a href="/setup?step=4">Choose differently</a></p>${found.exposed ? `<p class="notice"><strong>${escape(EXPOSED_WARNING)}</strong></p>` : ""}`;
      if (connection === "wifi") {
        body += `<p>Devices on the same network find this computer at these addresses. They are in every QR code, so there is nothing to type.</p>${reachTable()}
<p>${button("/setup/check-addresses", "Check")}</p><p>If a device cannot connect, allow incoming connections for Node on port ${options.devicePort()} in this computer’s firewall, and avoid guest Wi-Fi that keeps devices apart.</p>`;
      } else {
        body += instructions(connection, { platform: options.platform, devicePort: options.devicePort(), address: internet() },
          { tools: checkList(found.provider), address: addressResult });
        if (internet()) body += `<p>Saved address: <code>${escape(internet())}</code></p>`;
      }
      body += next(5);
    } else if (step === 6) {
      body = running(options.platform, found.computer, state.running ?? {});
    } else if (step === 7) {
      const current = link && link.expires > Date.now() ? link : undefined;
      const waiting = await deviceRows("pending", "/setup/approve");
      const approved = (await deviceRows("approved")).length;
      body = `<p>On the device: Settings, Ignis Hub (preview). Enter your name and badge number, then Scan QR code.</p>
${current ? `${await qr(current.url)}<p>One device only, for 10 minutes. Or paste this link into the app:</p>${copyable(current.url)}` : ""}${button("/setup/code", current ? "Show a new QR code" : "Show a QR code")}
${waiting.length ? `<h3>Waiting for your approval</h3>${table(DEVICE_HEADINGS, waiting, "")}` : ""}
${approved ? `<p>${badge("ok", `${approved} approved`)} A device is connected.</p>${next(7)}` : current && !waiting.length ? `<p data-refresh>Waiting for the device… <a href="/setup?step=7">Look again</a></p>` : ""}`;
    } else {
      const skipped = state.skipped.filter((n) => left.includes(n));
      const devices = (await store.db.select().from(hubDevicesTable)).filter((d) => d.status === "approved").length;
      const works = [
        `Organisation: ${store.settings.name}`, "Administrator password set",
        `Connection: ${CHOICES.find((c) => c.id === connection)!.name}${internet() ? `, ${internet()}` : ""}`,
        ...(internet() && reach.some((r) => r.address === internet()) ? [`Last check of that address: ${reach.find((r) => r.address === internet())!.ok ? "reachable" : "NOT reachable"}`] : []),
        `${devices} device${devices === 1 ? "" : "s"} approved`,
      ];
      body = `<h3>What is set up</h3><ul>${works.map((w) => `<li>${escape(w)}</li>`).join("")}</ul>
${left.length ? `<h3>Still to do</h3><ul>${left.map((n) => `<li><a href="/setup?step=${n}">${escape(STEPS[n - 1])}</a>${skipped.includes(n) ? " (skipped)" : ""}</li>`).join("")}</ul>` : ""}
<p>Change any of this under Settings, or run setup again from there.</p>${button("/setup/finish", "Finish")}`;
    }
    return layout({ ...frame("/setup"), nav: !locked }, "Set up this Hub", `${progress(step, done, locked)}${stepSection(step, body)}${stepLinks(step)}`);
  }

  const goto = (step: number) => `/setup?step=${step}`;
  const wizardActions: Record<string, (form: FormData) => Promise<string | { html: string }>> = {
    "/setup/folder": async (form) => {
      if (store.settings.passwordHash || !options.moveTo) throw new Refused("The data folder cannot be changed now.");
      const typed = text(form, "folder").replace(/^~(?=$|[\\/])/, homedir());
      if (!isAbsolute(typed)) throw new Refused("Enter the full path of a folder.");
      const folder = resolve(typed);
      if (folder === resolve(store.dir)) return goto(2);
      try { assertOutsideRepository(folder); mkdirSync(folder, { recursive: true, mode: 0o700 }); } catch (error) {
        throw new Refused(`That folder cannot be used: ${(error as Error).message}`);
      }
      setTimeout(() => options.moveTo!(folder), 200);
      return { html: layout({ ...frame(), nav: false }, "Data folder changed", section("", `<p>Using <code>${escape(folder)}</code>.</p><p><a class="button" href="/setup?step=2">Continue</a></p>`)) };
    },
    "/setup/organisation": async (form) => { await actions["/organisation"](form); return goto(3); },
    "/setup/administrator": async (form) => {
      const admin = text(form, "admin").slice(0, 80);
      if (!admin) throw new Refused("Enter your name.");
      const password = String(form.get("password") ?? "");
      if (password !== String(form.get("again") ?? "")) throw new Refused("The two passwords did not match.");
      if (password || !store.settings.passwordHash) {
        try { setPassword(store.settings, password); } catch (error) { throw new Refused((error as Error).message); }
      }
      store.settings.adminName = admin;
      store.saveSettings();
      return goto(4);
    },
    "/setup/connection": async (form) => {
      const choice = CHOICES.find((c) => c.id === text(form, "choice"));
      if (!choice) throw new Refused("Choose how devices will connect.");
      setup().connection = choice.id;
      found = {};
      store.saveSettings();
      return goto(5);
    },
    "/setup/address": async (form) => {
      await actions["/tailscale"](form);
      found.output = undefined;
      return goto(5);
    },
    "/setup/check-addresses": async () => { await check(); return goto(5); },
    "/setup/check-provider": async () => {
      const connection = setup().connection ?? "tailscale";
      if (connection === "tailscale") {
        const state = await checkTailscale(options.tools, options.adminPort());
        found = { provider: state.checks, exposed: state.exposed };
      } else if (connection === "cloudflare" || connection === "netbird") {
        found = { provider: await checkOther(options.tools, connection === "netbird" ? "netbird" : "cloudflared") };
      }
      return goto(5);
    },
    "/setup/tailscale-on": async () => {
      const result = await turnOnFunnel(options.tools, options.devicePort(), options.adminPort())
        .catch((error) => { throw new Refused((error as Error).message); });
      found = { provider: result.state.checks, exposed: result.state.exposed, output: result.output || (result.ok ? "Done." : "The command did not finish.") };
      if (result.ok && result.state.address) {
        store.settings.tailscaleUrl = result.state.address;
        store.saveSettings();
        await check();
      }
      return goto(5);
    },
    "/setup/check-computer": async () => { found.computer = await checkComputer(options.tools, options.platform); return goto(6); },
    "/setup/running": async (form) => {
      setup().running = { sleep: text(form, "sleep") === "yes", disk: text(form, "disk") === "yes" };
      store.saveSettings();
      return goto(7);
    },
    "/setup/approve": async (form) => { await setDevice(text(form, "device"), "approved"); return goto(7); },
    "/setup/code": async () => { await newSetupLink(); return goto(7); },
    "/setup/skip": async (form) => {
      const step = Number(text(form, "step"));
      if (!SKIPPABLE.includes(step)) throw new Refused("That step cannot be skipped.");
      setup().skipped = [...new Set([...setup().skipped, step])];
      store.saveSettings();
      return goto(step + 1);
    },
    "/setup/finish": async () => { setup().finished = true; store.saveSettings(); return "/"; },
  };
  const stepFrom = (url: URL) => {
    const asked = Number(url.searchParams.get("step") ?? store.settings.setup?.step ?? 1);
    const step = Number.isInteger(asked) && asked >= 1 && asked <= STEPS.length ? asked : 1;
    return store.settings.passwordHash ? step : Math.min(step, 3);
  };

  const readBody = async (req: IncomingMessage, limit: number) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size <= limit) chunks.push(chunk as Buffer);
    }
    if (size > limit) throw new Refused("That is too large. A logo can be at most 512 KB.");
    return Buffer.concat(chunks);
  };

  /** Each form's work; returns the page to go back to, or a page to show. */
  const actions: Record<string, (form: FormData) => Promise<string | { html: string }>> = {
    "/setup-code": async () => { await newSetupLink(); return "/invites"; },
    "/invite": async (form) => {
      const max = text(form, "max");
      const request: InviteRequest = {
        kind: "team", label: text(form, "label"), hours: Number(text(form, "hours")),
        maxDevices: max ? Number(max) : null, autoApprove: text(form, "auto") === "yes",
      };
      const made = await createInvite(store, request).catch((error) => { throw new Refused((error as Error).message); });
      const id = toBase64Url(randomBytes(18));
      sheets.set(id, { url: linkFor(made.code), label: request.label || "Team invite", expiresAt: made.expiresAt, automatic: request.autoApprove });
      return `/invite-sheet?id=${id}`;
    },
    "/invite-cancel": async (form) => { await cancelInvite(store, text(form, "invite")); return "/invites"; },
    "/policy": async (form) => {
      await savePolicy(store, {
        groupCodes: text(form, "groupCodes") === "yes", maxGroupHours: Number(text(form, "maxHours")), leadApproval: text(form, "leadApproval") === "yes",
      }).catch((error) => { throw new Refused((error as Error).message); });
      return "/settings";
    },
    "/organisation": async (form) => {
      try {
        const file = form.get("logo");
        if (file && typeof file !== "string" && file.size) saveLogo(store, Buffer.from(await file.arrayBuffer()));
        else if (text(form, "removeLogo") === "yes") removeLogo(store);
        saveName(store, text(form, "name"));
      } catch (error) { throw new Refused((error as Error).message); }
      return "/settings";
    },
    "/approve": async (form) => { await setDevice(text(form, "device"), "approved"); return "/devices"; },
    "/remove-ask": async (form) => {
      const [found] = await store.db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, text(form, "device")));
      if (!found) throw new Refused("That device is no longer there.");
      return { html: show("/devices", "Remove this device?", section("", `<p><strong>${escape(found.name)}</strong>, badge ${escape(found.badgeId)}, ${escape(found.deviceName)}<br><small>${escape(found.deviceId)}</small></p>
<p>It will stop syncing straight away. You can allow it again later.</p>${button("/remove", "Yes, remove it", { device: found.deviceId })} <a href="/devices">Cancel</a>`)) };
    },
    "/remove": async (form) => { await setDevice(text(form, "device"), "removed"); return "/devices"; },
    "/allow": async (form) => { await setDevice(text(form, "device"), "approved", true); return "/devices"; },
    "/check": async () => {
      await check();
      if (setup().connection === "tailscale") found.exposed = (await checkTailscale(options.tools, options.adminPort())).exposed;
      return "/connection";
    },
    "/tailscale": async (form) => {
      const value = text(form, "url").replace(/\/+$/, "");
      const problem = value ? addressProblem(value, options.adminPort()) : null;
      if (problem) throw new Refused(problem);
      store.settings.tailscaleUrl = value || undefined;
      store.saveSettings();
      await check();
      return "/connection";
    },
  };
  const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value.trim() : ""; };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const port = options.adminPort();
    const send = (status: number, body: string | Buffer, headers: Record<string, string> = {}) => res.writeHead(status, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY",
      "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "content-security-policy": CSP, ...headers,
    }).end(body);
    if (!isLocalAdminRequest(req, port)) return send(403, "This page opens only on the Hub computer.");
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    // The Hub's own look: nothing in these files is private.
    const file = req.method === "GET" ? asset(url.pathname) : undefined;
    if (file) return send(200, file.bytes, { "content-type": file.type, "cache-control": "max-age=3600" });
    if (!store.settings.passwordHash) {
      // No password yet: only the browser that used the token printed in Terminal.
      const session = options.setup;
      const given = url.searchParams.get("t");
      if (session && !session.cookie && given && same(given, session.token)) {
        session.cookie = toBase64Url(randomBytes(18));
        return send(303, "", { location: "/setup", "set-cookie": `ignis_setup=${session.cookie}; HttpOnly; SameSite=Strict; Path=/` });
      }
      const cookie = /(?:^|;\s*)ignis_setup=([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? "")?.[1];
      if (!session?.cookie || !cookie || !same(cookie, session.cookie)) {
        return send(403, "Open the setup address printed in the Terminal window. It works in one browser; restart the Hub for a new one.");
      }
      const allowed = req.method === "GET" ? ["/setup", "/organisation-logo"].includes(url.pathname)
        : ["/setup/folder", "/setup/organisation", "/setup/administrator", "/setup/skip"].includes(url.pathname);
      if (!allowed) return send(303, "", { location: "/setup" });
    } else {
      const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      const password = basic ? Buffer.from(basic, "base64").toString().replace(/^[^:]*:/, "") : "";
      if (!password || !passwordMatches(store.settings, password)) {
        return send(401, "Administrator password required.", { "www-authenticate": 'Basic realm="Ignis Hub"' });
      }
    }
    const refusal = (message: string) => layout({ ...frame(), nav: !!store.settings.passwordHash }, "Not done",
      section("", `<p>${escape(message)}</p><p><a href="${url.pathname.startsWith("/setup") ? "/setup" : "/"}">Back</a></p>`));
    if (req.method === "GET") {
      if (url.pathname === "/setup") return send(200, await wizard(stepFrom(url)));
      if (url.pathname === "/") return send(200, await overview());
      if (url.pathname === "/devices") return send(200, await devicesPage());
      if (url.pathname === "/invites") return send(200, await invitesPage());
      if (url.pathname === "/cases") return send(200, await casesPage());
      if (url.pathname === "/connection") return send(200, connectionPage());
      if (url.pathname === "/settings") return send(200, settingsPage());
      if (url.pathname === "/organisation-logo") {
        const logo = readLogo(store);
        return logo ? send(200, logo.bytes, { "content-type": logo.type }) : send(404, "Not found");
      }
      if (url.pathname === "/invite-sheet") {
        const html = await sheet(url.searchParams.get("id") ?? "");
        return html ? send(200, html) : send(404, show("/invites", "Already shown", section("", `<p>This invite sheet was shown once. Cancel that invite and create another if you need it.</p>`)));
      }
      if (url.pathname === "/case") {
        const html = await viewCase(url.searchParams.get("id") ?? "");
        return html ? send(200, html) : send(404, "Not found");
      }
      return send(404, "Not found");
    }
    // Another website must not be able to submit these forms using a saved password.
    if (req.method !== "POST" || req.headers.origin !== `http://${req.headers.host}`) return send(403, "Refused");
    const action = Object.hasOwn(actions, url.pathname) ? actions[url.pathname]
      : Object.hasOwn(wizardActions, url.pathname) ? wizardActions[url.pathname] : undefined;
    if (!action) return send(404, "Not found");
    try {
      const body = await readBody(req, url.pathname.endsWith("/organisation") ? MAX_LOGO_BYTES + 4096 : 4096);
      const form = await new Response(new Uint8Array(body), { headers: { "content-type": req.headers["content-type"] ?? "" } }).formData();
      const next = await action(form);
      return typeof next === "string" ? send(303, "", { location: next }) : send(200, next.html);
    } catch (error) {
      if (error instanceof Refused) return send(400, refusal(error.message));
      throw error;
    }
  }

  /** Only "Allow again" brings back a removed device, never a stale Approve button. */
  async function setDevice(deviceId: string, status: "approved" | "removed", again = false) {
    const [found] = await store.db.select().from(hubDevicesTable).where(eq(hubDevicesTable.deviceId, deviceId));
    if (!found || (found.status === "removed") !== again) return;
    await store.db.update(hubDevicesTable).set({ status, ...(status === "approved" && { approvedBy: "admin" }) }).where(eq(hubDevicesTable.deviceId, deviceId));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end("Something went wrong."); });
  });
  return { server, newSetupLink, check, reachability: () => reach };
}
