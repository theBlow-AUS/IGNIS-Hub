/** A device's document directory, on this computer's disk. */
import { closeSync, existsSync, fstatSync, mkdtempSync, openSync, readSync, statSync, writeFileSync, writeSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const documentDirectory = `${pathToFileURL(mkdtempSync(join(tmpdir(), "ignis-device-"))).href}/`;
const path = (uri: string) => fileURLToPath(uri);
export const getInfoAsync = async (uri: string) => existsSync(path(uri))
  ? { exists: true as const, isDirectory: statSync(path(uri)).isDirectory(), size: statSync(path(uri)).size }
  : { exists: false as const, isDirectory: false, size: 0 };
export const makeDirectoryAsync = async (uri: string) => { await mkdir(path(uri), { recursive: true }); };
export const deleteAsync = async (uri: string) => { await rm(path(uri), { force: true, recursive: true }); };
export const moveAsync = async ({ from, to }: { from: string; to: string }) => { await rename(path(from), path(to)); };

export class File {
  constructor(private uri: string) {}
  get exists() { return existsSync(path(this.uri)); }
  create() { writeFileSync(path(this.uri), new Uint8Array(0)); }
  open() {
    const fd = openSync(path(this.uri), "r+");
    return {
      offset: 0,
      readBytes(length: number) {
        const out = new Uint8Array(Math.min(length, fstatSync(fd).size - this.offset));
        readSync(fd, out, 0, out.length, this.offset);
        return out;
      },
      writeBytes(bytes: Uint8Array) { writeSync(fd, bytes, 0, bytes.length, this.offset); },
      close: () => closeSync(fd),
    };
  }
}
