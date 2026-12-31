/** A very small driver for a real Chromium, over its debugging protocol. No dependency. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tempDir } from "./harness";

export const chromium = [
  process.env.CHROMIUM, process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, "/repl/tools/bin/chromium",
  "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((file): file is string => !!file && existsSync(file));

export async function openBrowser() {
  const child = spawn(chromium!, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${tempDir()}`, "--no-sandbox", "--disable-gpu", "--no-first-run",
    "--disable-dev-shm-usage", "--disable-background-networking", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const endpoint = await new Promise<string>((done, fail) => {
    let text = "";
    child.stderr!.on("data", (d) => { text += d; const found = /DevTools listening on (ws:\S+)/.exec(text); if (found) done(found[1]); });
    child.on("exit", () => fail(new Error(`Chromium stopped: ${text}`)));
    setTimeout(() => fail(new Error(`Chromium did not start: ${text}`)), 30_000).unref();
  });
  const socket = new WebSocket(endpoint);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let next = 0, session: string | undefined;
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  /** Problems the browser itself reported, such as a blocked script or style. */
  const problems: string[] = [];
  const requested: string[] = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id !== undefined) {
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.fail(new Error(message.error.message));
      else call?.done(message.result);
    } else if (message.method === "Log.entryAdded" && /Content Security Policy|Refused/i.test(message.params.entry.text)) problems.push(message.params.entry.text);
    else if (message.method === "Network.requestWillBeSent") requested.push(message.params.request.url);
  };
  const send = <T = any>(method: string, params: object = {}) => new Promise<T>((done, fail) => {
    const id = ++next;
    waiting.set(id, { done, fail });
    socket.send(JSON.stringify({ id, method, params, sessionId: session }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  for (const domain of ["Page", "Runtime", "Network", "Log", "DOM"]) await send(`${domain}.enable`);

  const run = async <T = any>(expression: string): Promise<T> =>
    (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const until = async (expression: string, what: string) => {
    for (let i = 0; i < 150; i++) {
      if (await run(expression).catch(() => false)) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Never saw ${what}. The page shows: ${String(await run("document.body.innerText").catch(() => "")).slice(0, 600)}`);
  };
  const see = (text: string) => until(`document.readyState === "complete" && document.body.innerText.includes(${JSON.stringify(text)})`, `“${text}”`);
  const quoted = JSON.stringify;

  return {
    problems, requested, see, run,
    async goto(url: string) {
      await send("Page.navigate", { url });
      await until(`document.readyState === "complete" && location.href !== "about:blank"`, url);
    },
    signIn: (password: string) => send("Network.setExtraHTTPHeaders", { headers: { Authorization: `Basic ${Buffer.from(`admin:${password}`).toString("base64")}` } }),
    size: (width: number, height: number) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 }),
    fill: (selector: string, value: string) => run(`document.querySelector(${quoted(selector)}).value = ${quoted(value)}`),
    async setFile(selector: string, file: string) {
      const { root } = await send("DOM.getDocument");
      const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
      await send("DOM.setFileInputFiles", { nodeId, files: [file] });
    },
    /** Presses the button or link with these words, as a person would. */
    async press(words: string) {
      const found = `[...document.querySelectorAll("button, a")].find((e) => e.textContent.trim() === ${quoted(words)})`;
      await until(`!!(${found})`, `a “${words}” button`);
      await run(`window.leaving = true; (${found}).click()`);
      await until(`!window.leaving && document.readyState === "complete"`, `the page after “${words}”`);
    },
    async close() {
      socket.close();
      const gone = new Promise((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await gone;
    },
  };
}
