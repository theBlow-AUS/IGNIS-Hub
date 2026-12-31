/**
 * The only commands the Hub runs, and what it makes of their output. Each is a
 * fixed program with fixed arguments, run without a shell; nothing typed on a
 * page is ever part of one. The single number filled in is the device port.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { DEFAULT_ADMIN_PORT } from "@workspace/hub-core";

export type Platform = "darwin" | "win32" | "linux";
export type Tool = "tailscale" | "cloudflared" | "netbird" | "pmset" | "fdesetup" | "powercfg" | "manage-bde" | "systemctl" | "lsblk";
/** Program and leading arguments to run in place of each tool. A tool left out is "not installed". */
export type Tools = Partial<Record<Tool, readonly string[]>>;

const CANDIDATES: Record<Tool, Partial<Record<Platform, string[]>>> = {
  tailscale: {
    darwin: ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"],
    win32: ["C:\\Program Files\\Tailscale\\tailscale.exe"], linux: ["/usr/bin/tailscale", "/usr/local/bin/tailscale"],
  },
  cloudflared: {
    darwin: ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"],
    win32: ["C:\\Program Files (x86)\\cloudflared\\cloudflared.exe", "C:\\Program Files\\cloudflared\\cloudflared.exe"],
    linux: ["/usr/bin/cloudflared", "/usr/local/bin/cloudflared"],
  },
  netbird: { darwin: ["/usr/local/bin/netbird", "/opt/homebrew/bin/netbird"], win32: ["C:\\Program Files\\Netbird\\netbird.exe"], linux: ["/usr/bin/netbird", "/usr/local/bin/netbird"] },
  pmset: { darwin: ["/usr/bin/pmset"] }, fdesetup: { darwin: ["/usr/bin/fdesetup"] },
  powercfg: { win32: ["C:\\Windows\\System32\\powercfg.exe"] }, "manage-bde": { win32: ["C:\\Windows\\System32\\manage-bde.exe"] },
  systemctl: { linux: ["/usr/bin/systemctl", "/bin/systemctl"] }, lsblk: { linux: ["/usr/bin/lsblk", "/bin/lsblk"] },
};

export function installedTools(platform: Platform): Tools {
  return Object.fromEntries(Object.entries(CANDIDATES).flatMap(([tool, places]) => {
    const found = places[platform]?.find((file) => existsSync(file));
    return found ? [[tool, [found]]] : [];
  }));
}

export type Result = { installed: boolean; ok: boolean; output: string };

function run(tools: Tools, tool: Tool, args: string[], timeout = 15_000): Promise<Result> {
  const command = tools[tool];
  if (!command) return Promise.resolve({ installed: false, ok: false, output: "" });
  return new Promise((done) => {
    execFile(command[0], [...command.slice(1), ...args], { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      done({ installed: !missing, ok: !error, output: `${stdout}${stderr}`.trim() });
    });
  });
}

/** One line of a check: what was looked at, whether it is right, and how to fix it. */
export type Check = { label: string; state: "ok" | "bad" | "unknown"; detail: string };
const check = (label: string, ok: boolean | null, detail: string): Check => ({ label, state: ok === null ? "unknown" : ok ? "ok" : "bad", detail });

const json = (text: string): any => { try { return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { return null; } };

/** Ports in a Tailscale serve or funnel setup that lead to the admin page. */
export function exposesAdmin(config: unknown, adminPort: number): boolean {
  const admin = new RegExp(`(^|:)(${adminPort}|${DEFAULT_ADMIN_PORT})(/|$)`);
  const walk = (value: unknown, key: string): boolean => typeof value === "string" ? (key === "Proxy" || key === "TCPForward") && admin.test(value)
    : !!value && typeof value === "object" && Object.entries(value).some(([k, v]) => walk(v, k));
  return walk(config, "");
}
export const EXPOSED_WARNING = "Tailscale is sharing the Hub’s ADMIN page. Turn that off now: run “tailscale funnel reset” and “tailscale serve reset”, then turn Funnel on again for the device port only.";

export const funnelArgs = (devicePort: number) => ["funnel", "--bg", String(devicePort)];

export type TailscaleState = { checks: Check[]; address?: string; signedIn: boolean; exposed: boolean };

export async function checkTailscale(tools: Tools, adminPort: number): Promise<TailscaleState> {
  const status = await run(tools, "tailscale", ["status", "--json"]);
  if (!status.installed) {
    return { signedIn: false, exposed: false, checks: [check("Tailscale is installed", false, "Install it on this computer (step 1), then check again.")] };
  }
  const found = json(status.output);
  const signedIn = found?.BackendState === "Running";
  const name: string = String(found?.Self?.DNSName ?? "").replace(/\.$/, "");
  const caps: string[] = [...Object.keys(found?.Self?.CapMap ?? {}), ...(found?.Self?.Capabilities ?? [])];
  const https = (found?.CertDomains?.length ?? 0) > 0 || caps.includes("https");
  const funnel = caps.includes("funnel");
  const serving = json((await run(tools, "tailscale", ["funnel", "status", "--json"])).output);
  const exposed = exposesAdmin(serving, adminPort);
  const address = signedIn && /^[a-z0-9.-]+$/i.test(name) && name.includes(".") ? `https://${name}` : undefined;
  return {
    signedIn, exposed, address,
    checks: [
      check("Tailscale is installed", true, ""),
      check("Signed in", signedIn, signedIn ? "" : "Open Tailscale and sign in (step 2). On Linux, run “sudo tailscale up”."),
      check("This computer’s address was read", !!address, address ?? "Turn on MagicDNS in the Tailscale admin console, under DNS."),
      check("HTTPS certificates are allowed", https, https ? "" : "In the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS Certificates (step 3)."),
      check("Funnel is allowed", funnel, funnel ? "" : "Press “Turn on for me” and open the approval link it shows, or add Funnel under Access controls in the admin console."),
      ...(exposed ? [check("The admin page is not shared", false, EXPOSED_WARNING)] : []),
    ],
  };
}

export async function turnOnFunnel(tools: Tools, devicePort: number, adminPort: number): Promise<{ state: TailscaleState; output: string; ok: boolean }> {
  if (devicePort === adminPort || devicePort === DEFAULT_ADMIN_PORT) {
    throw new Error(`The Hub will not share port ${devicePort}: it is the admin page’s port. Change IGNIS_HUB_PORT and start again.`);
  }
  const before = await checkTailscale(tools, adminPort);
  if (before.exposed) throw new Error(EXPOSED_WARNING);
  if (!before.signedIn) throw new Error("Tailscale must be installed and signed in first. Choose Check to see what is missing.");
  const result = await run(tools, "tailscale", funnelArgs(devicePort), 25_000);
  return { state: await checkTailscale(tools, adminPort), output: result.output, ok: result.ok };
}

export async function checkOther(tools: Tools, tool: "cloudflared" | "netbird"): Promise<Check[]> {
  const result = await run(tools, tool, tool === "netbird" ? ["status"] : ["--version"]);
  const name = tool === "netbird" ? "NetBird" : "cloudflared";
  if (!result.installed) return [check(`${name} is installed`, false, "It was not found in the usual places. Install it (step 1), then check again.")];
  const installed = check(`${name} is installed`, result.ok || tool === "netbird", result.output.split("\n")[0]);
  if (tool === "cloudflared") return [installed];
  const connected = /Management:\s*Connected/i.test(result.output);
  return [installed, check("NetBird is signed in and connected", connected ? true : null,
    connected ? "" : "Could not tell. Run “netbird status”; if it is not connected, run “netbird up” and sign in.")];
}

/** Sleep and disk encryption, where the system will say. */
export async function checkComputer(tools: Tools, platform: Platform): Promise<Check[]> {
  if (platform === "darwin") {
    const sleep = /^\s*sleep\s+(\d+)/m.exec((await run(tools, "pmset", ["-g"])).output)?.[1];
    const vault = /FileVault is (On|Off)/i.exec((await run(tools, "fdesetup", ["status"])).output)?.[1];
    return [
      check("This computer will not sleep by itself", sleep === undefined ? null : sleep === "0", sleep === "0" ? "" : "Change the sleep setting described below."),
      check("FileVault is on", vault ? /on/i.test(vault) : null, vault && /on/i.test(vault) ? "" : "Turn it on in System Settings, under Privacy & Security."),
    ];
  }
  if (platform === "win32") {
    const power = (await run(tools, "powercfg", ["/query", "SCHEME_CURRENT", "SUB_SLEEP", "STANDBYIDLE"])).output;
    const ac = /AC Power Setting Index:\s*0x([0-9a-f]+)/i.exec(power)?.[1];
    const disk = /Protection (On|Off)/i.exec((await run(tools, "manage-bde", ["-status", "C:"])).output)?.[1];
    return [
      check("This computer will not sleep when plugged in", ac === undefined ? null : Number.parseInt(ac, 16) === 0, ac && Number.parseInt(ac, 16) === 0 ? "" : "Set sleep to Never when plugged in."),
      check("The system drive is encrypted", disk ? /on/i.test(disk) : null, disk ? "" : "Windows only tells an administrator. Look under Device encryption or Manage BitLocker."),
    ];
  }
  const target = (await run(tools, "systemctl", ["is-enabled", "sleep.target"])).output;
  const disks = await run(tools, "lsblk", ["-n", "-o", "TYPE"]);
  return [
    check("Sleep is turned off for the whole system", target.startsWith("masked") ? true : null, target.startsWith("masked") ? "" : "Could not tell. Check your desktop’s power settings."),
    check("A disk is encrypted", disks.ok ? /\bcrypt\b/.test(disks.output) : null, /\bcrypt\b/.test(disks.output) ? "" : "Linux disk encryption is normally chosen when the system is installed."),
  ];
}

/** Why the app could not use this address, or why the Hub will not publish it. */
export function addressProblem(value: string, adminPort: number): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return "Enter a full address starting with https://, such as https://hub.example.org"; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash || !/^[a-z0-9.-]+$/i.test(url.hostname)) {
    return "Enter only https:// and the name of this Hub, with a port if needed. Nothing after it.";
  }
  if (url.port === String(adminPort) || url.port === String(DEFAULT_ADMIN_PORT)) return "That is the admin page’s port. It must never be shared. Use the device port.";
  if (url.protocol === "http:" && !url.hostname.toLowerCase().endsWith(".local")) {
    return "The app will not reliably use plain http here: Android blocks it unless the name ends in .local, and it is untested on iPhone and iPad over a VPN. Use https://, or an http:// name ending in .local.";
  }
  return null;
}
export const addressWarning = (value: string) => (/^http:\/\/[^/]*\.local(:\d+)?$/i.test(value)
  ? "A .local name usually works only on the same network. Many VPNs do not carry it. Test from a phone on the VPN before relying on it." : "");

/** Opens our own setup address in the administrator's browser. Failing is fine: the address is printed. */
export function openBrowser(url: string, platform: Platform): void {
  const [file, args] = platform === "darwin" ? ["/usr/bin/open", [url]]
    : platform === "win32" ? ["C:\\Windows\\System32\\rundll32.exe", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  execFile(file as string, args as string[], () => {});
}
