/** The organisation's name and logo. A logo is PNG or JPEG by content, small, and never SVG. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "./files";
import type { HubStore } from "./store";

export const MAX_LOGO_BYTES = 512 * 1024;
export const MAX_LOGO_SIDE = 1024;

export type Logo = { type: "image/png" | "image/jpeg"; sha256: string };

/** Width and height read from the file itself, or null if it is not a complete PNG or JPEG. */
export function imageSize(bytes: Buffer): { type: Logo["type"]; width: number; height: number } | null {
  if (bytes.length > 45 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (bytes.toString("latin1", 12, 16) !== "IHDR" || !bytes.includes("IEND", 16, "latin1")) return null;
    return { type: "image/png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length > 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) { at++; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: "image/jpeg", height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
      }
      if (marker === 0xd9 || marker === 0xda) return null;
      at += 2 + bytes.readUInt16BE(at + 2);
    }
  }
  return null;
}

const logoFile = (store: HubStore) => join(store.dir, "logo");

export function saveLogo(store: HubStore, bytes: Buffer): void {
  if (bytes.length > MAX_LOGO_BYTES) throw new Error("The logo is larger than 512 KB. Choose a smaller file.");
  const found = imageSize(bytes);
  if (!found) throw new Error("The logo must be a PNG or JPEG picture.");
  if (!found.width || !found.height || found.width > MAX_LOGO_SIDE || found.height > MAX_LOGO_SIDE) {
    throw new Error(`The logo is ${found.width} by ${found.height} pixels. Make it ${MAX_LOGO_SIDE} by ${MAX_LOGO_SIDE} or smaller.`);
  }
  writeFileSync(logoFile(store), bytes, { mode: 0o600 });
  store.settings.logo = { type: found.type, sha256: sha256Hex(bytes) };
  store.saveSettings();
}

export function removeLogo(store: HubStore): void {
  delete store.settings.logo;
  store.saveSettings();
  rmSync(logoFile(store), { force: true });
}

export function readLogo(store: HubStore): (Logo & { bytes: Buffer }) | null {
  const logo = store.settings.logo;
  if (!logo) return null;
  try { return { ...logo, bytes: readFileSync(logoFile(store)) }; } catch { return null; }
}

export function saveName(store: HubStore, name: string): void {
  const value = name.trim().slice(0, 80);
  if (!value) throw new Error("Enter the organisation’s name.");
  store.settings.name = value;
  store.saveSettings();
}
