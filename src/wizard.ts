/**
 * The setup wizard's pages. Instructions were written from the providers' own
 * pages, read on 31 December 2026; docs/proof.md lists what could not be confirmed.
 */
import { addressWarning, funnelArgs, type Check, type Platform } from "./providers";
import { badge, button, copyable, escape, hidden, section, table } from "./ui";

export const STEPS = ["Welcome", "Organisation", "Administrator", "How devices connect", "Set up the connection", "Keep it running", "Connect the first device", "Finished"];
export type Choice = "wifi" | "tailscale" | "cloudflare" | "vpn" | "netbird";
export const SKIPPABLE = [2, 5, 6, 7];

export const CHOICES: { id: Choice; name: string; cost: string; phones: string; suits: string }[] = [
  { id: "wifi", name: "Same Wi-Fi only (simplest)", cost: "Free.", phones: "Nothing extra.", suits: "A station or office where the devices and this computer share one network. Devices cannot sync from elsewhere." },
  { id: "tailscale", name: "Tailscale", cost: "A free Personal plan (up to 6 users) is described as being for individuals; an agency should check which paid plan it needs.", phones: "Nothing: Tailscale Funnel gives a public https address. Funnel is in beta.", suits: "Small teams who want to sync from anywhere with no domain name." },
  { id: "cloudflare", name: "Cloudflare", cost: "Tunnel is available on all plans. You pay for a domain name.", phones: "Nothing.", suits: "Teams that already have, or will buy, a domain name managed by Cloudflare." },
  { id: "vpn", name: "Existing agency VPN", cost: "Whatever the agency already pays. A certificate for this computer may be needed.", phones: "The agency’s VPN app, connected.", suits: "Agencies whose IT team runs a VPN and can give this computer an https name." },
  { id: "netbird", name: "NetBird", cost: "A free plan (up to 5 users, 100 machines); paid above that.", phones: "Nothing when you use NetBird’s Reverse Proxy, which is in beta.", suits: "Teams already using NetBird, or wanting an open-source option." },
];

const link = (url: string, text: string) => `<a href="${url}" rel="noreferrer">${escape(text)}</a>`;
export const checkList = (checks: Check[] | undefined) => !checks ? "" : table(["Check", "Result", "What to do"], checks.map((c) => [
  escape(c.label), badge(c.state === "ok" ? "ok" : c.state === "bad" ? "bad" : "warn", c.state === "ok" ? "Yes" : c.state === "bad" ? "No" : "Not known"), escape(c.detail),
]), "");

export function progress(step: number, done: number[], locked: boolean): string {
  return `<ol class="progress" aria-label="Setup steps">${STEPS.map((name, i) => {
    const n = i + 1;
    const inner = locked && n > 3 ? escape(name) : `<a href="/setup?step=${n}">${escape(name)}</a>`;
    return `<li${n === step ? ' aria-current="step"' : ""}${done.includes(n) && n !== step ? ' class="done"' : ""}>${inner}</li>`;
  }).join("")}</ol>`;
}

export const stepLinks = (step: number) => `<p>${step > 1 ? `<a class="button secondary" href="/setup?step=${step - 1}">Back</a> ` : ""}${SKIPPABLE.includes(step) ? button("/setup/skip", "Skip for now", { step: String(step) }, true) : ""}</p>`;
export const next = (step: number, label = "Continue") => `<p><a class="button" href="/setup?step=${step + 1}">${escape(label)}</a></p>`;

type Instructions = { platform: Platform; devicePort: number; address?: string };
const port = (n: number) => `http://localhost:${n}`;

const step = (title: string, body: string) => `<li><h3>${escape(title)}</h3>${body}</li>`;
export const addressForm = (saved: string | undefined, example: string) => `<form method="post" action="/setup/address"><p><label for="url">The address devices will use</label>
<input id="url" name="url" type="url" required placeholder="${escape(example)}" value="${escape(saved)}"></p><button>Save and check</button></form>
${saved && addressWarning(saved) ? `<p class="notice">${escape(addressWarning(saved))}</p>` : ""}`;

/** Numbered instructions for one provider on this computer's system. `after` holds each step's check. */
export function instructions(choice: Choice, { platform, devicePort, address }: Instructions, after: { tools: string; address: string }): string {
  if (choice === "tailscale") {
    const install = platform === "linux" ? `<p>In a terminal:</p>${copyable("curl -fsSL https://tailscale.com/install.sh | sh")}`
      : `<p>${link("https://tailscale.com/download", "Download Tailscale")} for ${platform === "win32" ? "Windows" : "macOS"} and install it.</p>`;
    const command = `${platform === "darwin" ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale" : "tailscale"} ${funnelArgs(devicePort).join(" ")}`;
    return `<ol>${step("Install Tailscale on this computer", install)}
${step("Sign in", platform === "linux" ? `<p>Run this and follow the link it prints:</p>${copyable("sudo tailscale up")}<p>So the Hub may turn Funnel on without sudo, also run this once:</p>${copyable("sudo tailscale set --operator=$USER")}` : "<p>Open Tailscale and sign in.</p>")}
${step("Allow HTTPS", `<p>In the ${link("https://console.tailscale.com/admin/dns", "admin console, under DNS")}, turn on MagicDNS and HTTPS Certificates. This computer’s name then appears in a public certificate log, so do not use a sensitive name. ${link("https://tailscale.com/docs/how-to/set-up-https-certificates", "Tailscale’s instructions")}.</p>`)}
${step("Check", `<p>The Hub runs “tailscale status” and “tailscale funnel status”.</p>${button("/setup/check-provider", "Check")}${after.tools}`)}
${step("Turn on Funnel", `<p>This puts the device port, and only it, on the internet. Every message stays sealed to paired devices. It replaces anything Tailscale already shares at this computer’s address. “Turn on for me” runs exactly:</p>${copyable(command)}
${button("/setup/tailscale-on", "Turn on for me")}<p>If it shows a link, open it, approve Funnel, then press the button again. ${link("https://tailscale.com/docs/features/tailscale-funnel", "Tailscale’s Funnel instructions")}.</p>
<p class="notice"><strong>Never share port 8788</strong>: that is the admin page.</p>${after.address}`)}</ol>
<details><summary>Enter the address yourself</summary>${addressForm(address, "https://name.tailnet.ts.net")}</details>`;
  }
  if (choice === "cloudflare") {
    return `<p><strong>You need</strong> a Cloudflare account and a domain name managed by Cloudflare.</p><ol>
${step("Create a tunnel", `<p>In the Cloudflare dashboard, go to Networking, then Tunnels, then Create a tunnel. Name it and choose this computer’s system. ${link("https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/", "Cloudflare’s instructions")}.</p>`)}
${step("Install the connector", `<p>Copy the command the dashboard shows and run it on this computer. ${platform === "darwin" ? "" : link("https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/", "Downloads")}</p>${platform === "darwin" ? copyable("brew install cloudflared") : ""}<p>Wait for the dashboard to show the tunnel as connected.</p>${button("/setup/check-provider", "Check this computer")}${after.tools}`)}
${step("Publish the Hub", `<p>On the tunnel’s Routes tab: Add route, then Published application. Choose a subdomain and your domain. For Service URL enter:</p>${copyable(port(devicePort))}<p><strong>Never enter port 8788.</strong> Do not put a Cloudflare Access login in front of it: the app cannot sign in there.</p>`)}
${step("Enter the address", `${addressForm(address, "https://hub.example.org")}${after.address}`)}</ol>`;
  }
  if (choice === "netbird") {
    const install = platform === "win32" ? `<p>Run the ${link("https://pkgs.netbird.io/windows/x64", "Windows installer")}. ${link("https://docs.netbird.io/get-started/install/windows", "NetBird’s instructions")}.</p>`
      : `<p>In a terminal:</p>${copyable("curl -fsSL https://pkgs.netbird.io/install.sh | sh")}<p>${link(`https://docs.netbird.io/get-started/install${platform === "darwin" ? "/macos" : ""}`, "NetBird’s instructions")}.</p>`;
    return `<p><strong>You need</strong> a NetBird account (or your own NetBird server with its proxy and a domain name).</p><ol>
${step("Install NetBird", install)}
${step("Sign in", `${copyable(platform === "win32" ? "netbird up" : "sudo netbird up")}${button("/setup/check-provider", "Check this computer")}${after.tools}`)}
${step("Publish the Hub", `<p>In the NetBird dashboard open Reverse Proxy and add a service. Target this computer, protocol HTTP, port:</p>${copyable(String(devicePort))}<p>Leave sign-in (authentication) off for this service: the app cannot sign in there. <strong>Never use port 8788.</strong> ${link("https://docs.netbird.io/manage/reverse-proxy", "NetBird’s instructions")}.</p>`)}
${step("Enter the address", `<p>NetBird gives the service an https address.</p>${addressForm(address, "https://hub.proxy.netbird.example")}${after.address}`)}</ol>`;
  }
  if (choice === "vpn") {
    return `<p><strong>You need</strong> your IT team: a name for this computer that devices on the VPN can reach, and a trusted certificate for it.</p>
<p class="notice">The app will not use a plain http address over a VPN: Android allows plain http only to names ending in .local, and it is untested on iPhone and iPad. Ask for https.</p><ol>
${step("Connect this computer to the VPN", "<p>Use your agency’s VPN app and instructions.</p>")}
${step("Ask IT for an https address", `<p>A web server or proxy they run must pass https requests to this computer’s device port:</p>${copyable(String(devicePort))}<p><strong>Never port 8788.</strong> Allow request bodies of at least 25 MB, and allow the port through this computer’s firewall.</p>`)}
${step("Enter the address", `${addressForm(address, "https://hub.agency.example")}${after.address}<p>Then test from a phone with the VPN connected: the check here runs on this computer only.</p>`)}</ol>`;
  }
  return "";
}

export function running(platform: Platform, checks: Check[] | undefined, confirmed: { sleep?: boolean; disk?: boolean }): string {
  const sleep = platform === "darwin" ? `<p>Desktop Mac: System Settings, then Energy, and turn on “Prevent automatic sleeping when the display is off”. Laptop: System Settings, then Battery, then Options; keep it plugged in with the lid open. ${link("https://support.apple.com/en-au/guide/mac-help/mchlp1168/mac", "Apple’s instructions")}.</p>`
    : platform === "win32" ? `<p>Settings, System, Power &amp; battery, “Screen, sleep &amp; hibernate timeouts”: when plugged in, never sleep. ${link("https://support.microsoft.com/en-au/windows/power-settings-in-windows-11-0d6a2b6b-2e87-4611-9980-ac9ea2175734", "Microsoft’s instructions")}.</p>`
      : `<p>Turn off automatic suspend in your desktop’s Power settings. On a computer used only as a server:</p>${copyable("sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target")}`;
  const disk = platform === "darwin" ? `<p>System Settings, Privacy &amp; Security, FileVault, Turn On. Keep the recovery key somewhere safe. ${link("https://support.apple.com/en-au/guide/mac-help/mh11785/mac", "Apple’s instructions")}.</p>`
    : platform === "win32" ? `<p>Settings, Privacy &amp; security, Device encryption; on Windows Pro you can use BitLocker. Keep the recovery key somewhere safe. ${link("https://support.microsoft.com/en-au/windows/device-encryption-in-windows-cf7e2b6f-3e70-4882-9532-18633605b7df", "Microsoft’s instructions")}.</p>`
      : "<p>The Hub’s data folder is not encrypted by the Hub. Use a disk encrypted with LUKS, which is normally chosen when Linux is installed.</p>";
  return `<h3>Stop this computer sleeping</h3>${sleep}<h3>Encrypt the disk</h3>${disk}
<p>Leave the window running the Hub open. After a restart, start the Hub again.</p>
<p>${button("/setup/check-computer", "Check this computer")}</p>${checkList(checks)}
<form method="post" action="/setup/running">${hidden({})}<p><label><input type="checkbox" name="sleep" value="yes"${confirmed.sleep ? " checked" : ""}>I have stopped this computer sleeping</label>
<label><input type="checkbox" name="disk" value="yes"${confirmed.disk ? " checked" : ""}>Disk encryption is on</label></p><button>Save and continue</button></form>`;
}

export const stepSection = (step: number, body: string) => section(`${step}. ${STEPS[step - 1]}`, body);
