/**
 * Device ↔ Hub message protection.
 *
 * Construction: NaCl `crypto_box` (X25519, XSalsa20-Poly1305) from TweetNaCl,
 * between the device's long-term key and the Hub's long-term key. The box both
 * encrypts and authenticates: only the holder of one of the two secret keys can
 * produce it. Because one shared key covers both directions, the direction, the
 * request ID and the time are sealed inside every message and checked, so a
 * message cannot be replayed, reflected or answered with another's reply.
 *
 * There is no forward secrecy: someone who records traffic and later steals a
 * secret key could read it. HTTPS adds its own protection over the internet.
 */
import nacl from "tweetnacl";
import { toBase64Url } from "./encoding";

export type KeyPair = { publicKey: Uint8Array; secretKey: Uint8Array };

export const PROTOCOL_VERSION = 1;
/** How far the two clocks may differ, and so how long a request ID is remembered. */
export const CLOCK_WINDOW_MS = 10 * 60 * 1000;
const MAGIC = [0x49, 0x47, 0x48, 0x31]; // "IGH1"
const NONCE = 24;
const KEY = 32;

export type RequestHeader = {
  v: number; dir: "req"; id: string; ts: number; method: string; path: string;
  headers?: Record<string, string>;
};
export type ResponseHeader = {
  v: number; dir: "res"; id: string; ts: number; status: number;
  /** Optional, sealed updates; older clients safely ignore this field. */
  addresses?: unknown;
};

export class SecureMessageError extends Error {
  override readonly name = "SecureMessageError";
}

export function setRandomSource(fill: (bytes: Uint8Array) => void): void {
  nacl.setPRNG((x, n) => { const bytes = new Uint8Array(n); fill(bytes); x.set(bytes); });
}
export const randomBytes = (length: number): Uint8Array => nacl.randomBytes(length);
export const createKeyPair = (): KeyPair => nacl.box.keyPair();
export const keyPairFromSecret = (secret: Uint8Array): KeyPair => nacl.box.keyPair.fromSecretKey(secret);
/** Permanent identifier of a device, derived from its public key. */
export const deviceIdFor = (publicKey: Uint8Array): string => `dev_${toBase64Url(nacl.hash(publicKey).slice(0, 18))}`;

function join(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

function pack(header: object, body: Uint8Array): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, json.length);
  return join(length, json, body);
}

function unpack<T>(plain: Uint8Array): { header: T; body: Uint8Array } {
  const length = new DataView(plain.buffer, plain.byteOffset, 4).getUint32(0);
  if (length > plain.length - 4) throw new SecureMessageError("Malformed message");
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + length))) as T;
  return { header, body: plain.subarray(4 + length) };
}

const hasMagic = (bytes: Uint8Array) => MAGIC.every((value, i) => bytes[i] === value);

/** Wire form: magic | device public key | nonce | box. */
export function sealRequest(device: KeyPair, hubKey: Uint8Array, header: Omit<RequestHeader, "v" | "dir">, body: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE);
  const box = nacl.box(pack({ ...header, v: PROTOCOL_VERSION, dir: "req" }, body), nonce, hubKey, device.secretKey);
  return join(new Uint8Array(MAGIC), device.publicKey, nonce, box);
}

export function openRequest(hub: KeyPair, wire: Uint8Array, now = Date.now()) {
  if (wire.length < 4 + KEY + NONCE + nacl.box.overheadLength || !hasMagic(wire)) throw new SecureMessageError("Not a Hub request");
  const deviceKey = wire.slice(4, 4 + KEY);
  const plain = nacl.box.open(wire.subarray(4 + KEY + NONCE), wire.subarray(4 + KEY, 4 + KEY + NONCE), deviceKey, hub.secretKey);
  if (!plain) throw new SecureMessageError("Message was altered or addressed to another Hub");
  const { header, body } = unpack<RequestHeader>(plain);
  if (header.v !== PROTOCOL_VERSION || header.dir !== "req" || typeof header.id !== "string" || header.id.length < 16
    || typeof header.path !== "string" || typeof header.method !== "string" || !Number.isFinite(header.ts)) {
    throw new SecureMessageError("Malformed request");
  }
  return { deviceKey, header, body, expired: Math.abs(now - header.ts) > CLOCK_WINDOW_MS };
}

/** Wire form: magic | nonce | box. */
export function sealResponse(hub: KeyPair, deviceKey: Uint8Array, header: Omit<ResponseHeader, "v" | "dir">, body: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE);
  const box = nacl.box(pack({ ...header, v: PROTOCOL_VERSION, dir: "res" }, body), nonce, deviceKey, hub.secretKey);
  return join(new Uint8Array(MAGIC), nonce, box);
}

export function openResponse(device: KeyPair, hubKey: Uint8Array, wire: Uint8Array, requestId: string) {
  const plain = wire.length > 4 + NONCE && hasMagic(wire)
    ? nacl.box.open(wire.subarray(4 + NONCE), wire.subarray(4, 4 + NONCE), hubKey, device.secretKey) : null;
  if (!plain) throw new SecureMessageError("The reply was not made with this Hub's key");
  const { header, body } = unpack<ResponseHeader>(plain);
  if (header.dir !== "res" || header.id !== requestId) throw new SecureMessageError("The reply belongs to another request");
  return { status: header.status, body, ...(header.addresses !== undefined ? { addresses: header.addresses } : {}) };
}
