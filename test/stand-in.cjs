// Stands in for tailscale, cloudflared, netbird and the system's own tools. No real one is ever run.
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const [file, tool, ...args] = process.argv.slice(2);
const state = JSON.parse(readFileSync(file, "utf8"));
appendFileSync(`${file}.log`, `${JSON.stringify([tool, ...args])}\n`);
const say = (text, code = 0) => { process.stdout.write(text); process.exitCode = code; };
if (tool === "tailscale" && args[0] === "status") {
  say(JSON.stringify({
    BackendState: state.signedIn ? "Running" : "NeedsLogin", CertDomains: state.https ? ["hub.example.ts.net"] : [],
    Self: { DNSName: "hub.example.ts.net.", CapMap: state.funnel ? { funnel: null, https: null } : {} },
  }));
} else if (tool === "tailscale" && args[1] === "status") {
  say(JSON.stringify(state.serving ? { Web: { "hub.example.ts.net:443": { Handlers: { "/": { Proxy: state.serving } } } } } : {}));
} else if (tool === "tailscale" && args[0] === "funnel") {
  if (!state.funnel) say("Funnel is not enabled on your tailnet. To enable, visit:\n  https://login.tailscale.com/f/funnel?node=abc\n", 1);
  else { writeFileSync(file, JSON.stringify({ ...state, serving: `http://127.0.0.1:${args[2]}` })); say("Available on the internet\n"); }
} else if (tool === "cloudflared") say("cloudflared version 2026.1.0\n");
else if (tool === "netbird") say("Management: Connected\n");
else if (tool === "pmset") say(" sleep                0\n");
else if (tool === "fdesetup") say("FileVault is On.\n");
