import { randomFillSync } from "node:crypto";
export const getRandomValues = <T extends Uint8Array>(bytes: T) => randomFillSync(bytes);
export { randomUUID } from "node:crypto";
// Used only by app code the simulated devices do not call.
export const CryptoDigestAlgorithm = { SHA256: "SHA-256" };
export const digestStringAsync = async () => { throw new Error("not used in Hub tests"); };
