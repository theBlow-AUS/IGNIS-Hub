/** Is each address answering with this Hub's key? Explains failures in plain words. */
import { Resolver } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { hostname, networkInterfaces } from "node:os";
import { HUB_PATH } from "@workspace/hub-core";

export type Reachability = { address: string; ok: boolean; explanation: string };

/** Private IPv4 addresses of this computer. Tailscale's own range is excluded. */
export function localAddresses(port: number): string[] {
  const addresses = Object.values(networkInterfaces()).flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal
      && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))
    .map((i) => `http://${i!.address}:${port}`);
  // Android permits plain HTTP only to .local names, so offer the computer's name too.
  const name = hostname().replace(/\.local$/i, "");
  if (addresses.length && /^[a-z0-9-]+$/i.test(name)) addresses.push(`http://${name}.local:${port}`);
  return addresses;
}

function fetchIdentity(url: URL, ip?: string): Promise<{ publicKey?: string }> {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((done, fail) => {
    const req = request(url, {
      timeout: 8000,
      ...(ip && { lookup: ((_host: string, options: { all?: boolean }, callback: any) =>
        options.all ? callback(null, [{ address: ip, family: 4 }]) : callback(null, ip, 4)) as never }),
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; if (text.length > 4096) req.destroy(); });
      res.on("end", () => {
        if (res.statusCode !== 200) return fail(new Error(`HTTP ${res.statusCode}`));
        try { done(JSON.parse(text)); } catch { fail(new Error("not a Hub")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", fail);
    req.end();
  });
}

/** `fromOutside` looks the name up in public DNS; a VPN's private names are looked up as usual. */
export async function checkAddress(address: string, publicKey: string, fromOutside: boolean): Promise<Reachability> {
  const result = (ok: boolean, explanation: string) => ({ address, ok, explanation });
  try {
    const url = new URL(`${address.replace(/\/+$/, "")}${HUB_PATH}/identity`);
    let ip: string | undefined;
    if (fromOutside) {
      // Public DNS, so the request arrives the way a phone on 4G would send it.
      const resolver = new Resolver({ timeout: 5000, tries: 2 });
      resolver.setServers(["1.1.1.1", "8.8.8.8"]);
      ip = (await resolver.resolve4(url.hostname).catch(() => []))[0];
      if (!ip) return result(false, "The public name was not found. Check that sharing is turned on and the name is spelt correctly; new names can take 10 minutes to appear.");
    }
    const identity = await fetchIdentity(url, ip);
    if (identity.publicKey !== publicKey) return result(false, "Something else is answering at this address. Point it at this Hub.");
    return result(true, fromOutside ? "Reachable from the internet." : "Answering on this computer. Check the firewall if devices cannot connect.");
  } catch (error) {
    const message = (error as Error).message;
    return result(false, /timeout/.test(message) ? "No answer. Check that the Hub and the tunnel, VPN or Funnel are running."
      : /HTTP 502/.test(message) ? "The address works but cannot reach the Hub. Check that it points at the device port."
      : /cert|TLS|SSL/i.test(message) ? "The secure certificate is not ready or not valid. Wait a few minutes and check again."
      : "Could not connect. Check the address, that sharing or the VPN is on, and the internet connection.");
  }
}
