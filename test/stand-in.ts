import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Tools } from "../src/providers";
import { root, tempDir } from "./harness";

const NAMES = ["tailscale", "cloudflared", "netbird", "pmset", "fdesetup", "powercfg", "manage-bde", "systemctl", "lsblk"] as const;

export function standIn(initial: Record<string, unknown> = {}) {
  const file = join(tempDir(), "state.json");
  writeFileSync(file, JSON.stringify(initial));
  const tools: Tools = Object.fromEntries(NAMES.map((name) => [name, [process.execPath, join(root, "test", "stand-in.cjs"), file, name]]));
  return {
    tools,
    set: (change: Record<string, unknown>) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...change })),
    calls: (): string[][] => (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
  };
}
