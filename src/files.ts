/** Photos are ordinary files: written to a temporary file, checked, then renamed. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export const sha256Hex = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

const chains = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (chains.get(key) ?? Promise.resolve()).then(work, work);
  const tail = next.catch(() => {});
  chains.set(key, tail);
  void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return next;
}

const sizeOf = async (file: string) => stat(file).then((s) => s.size, () => -1);

async function hashFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export function photoStore(dataDir: string) {
  const folder = (caseId: string) => join(dataDir, "photos", sha256Hex(caseId).slice(0, 32));
  const finished = (caseId: string, sha: string) => join(folder(caseId), sha);
  const partial = (caseId: string, sha: string) => join(dataDir, "incoming", `${sha256Hex(caseId).slice(0, 32)}-${sha}.part`);

  return {
    /** Bytes already held; equal to `size` once the verified file is in place. */
    async received(caseId: string, sha: string, size: number): Promise<{ received: number; complete: boolean }> {
      if (await sizeOf(finished(caseId, sha)) === size) return { received: size, complete: true };
      return { received: Math.max(0, await sizeOf(partial(caseId, sha))), complete: false };
    },

    append(caseId: string, sha: string, size: number, offset: number, bytes: Uint8Array) {
      return exclusive(partial(caseId, sha), async () => {
        const target = finished(caseId, sha);
        if (await sizeOf(target) === size) return { received: size, complete: true };
        await mkdir(join(dataDir, "incoming"), { recursive: true });
        const part = partial(caseId, sha);
        let have = Math.max(0, await sizeOf(part));
        if (have > size) { await rm(part, { force: true }); have = 0; }
        // A repeated or skipped piece is answered with where to carry on from.
        if (offset !== have || have + bytes.length > size) return { received: have, complete: false };
        const handle = await open(part, "a", 0o600);
        try {
          await handle.writeFile(bytes);
          if (have + bytes.length === size) await handle.sync();
        } finally { await handle.close(); }
        have += bytes.length;
        if (have < size) return { received: have, complete: false };
        if (await hashFile(part) !== sha) {
          await rm(part, { force: true });
          return { received: 0, complete: false, damaged: true };
        }
        await mkdir(folder(caseId), { recursive: true });
        await rename(part, target);
        return { received: size, complete: true };
      });
    },

    async read(caseId: string, sha: string, offset: number, length: number): Promise<Uint8Array> {
      const handle = await open(finished(caseId, sha), "r");
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      } finally { await handle.close(); }
    },

    async bytesUsed(): Promise<number> {
      let total = 0;
      const walk = async (dir: string) => {
        for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) await walk(path);
          else total += Math.max(0, await sizeOf(path));
        }
      };
      await walk(dataDir);
      return total;
    },
  };
}
export type PhotoStore = ReturnType<typeof photoStore>;
