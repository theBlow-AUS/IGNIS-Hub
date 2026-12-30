import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
export const sha256OfFile = async (uri: string) =>
  ({ sha256: createHash("sha256").update(await readFile(fileURLToPath(uri))).digest("hex"), algorithm: "sha256" as const });
