/** The pieces every Hub page is made of. No inline script or style; nothing from the internet. */
import { version } from "../package.json";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const TYPES: Record<string, string> = {
  "hub.css": "text/css; charset=utf-8", "hub.js": "text/javascript; charset=utf-8", "logo.png": "image/png",
  "inter-400.ttf": "font/ttf", "inter-600.ttf": "font/ttf",
};
/** The Hub's own files, read once. Only these names are served. */
export function loadAssets(folder: string) {
  const files = new Map(Object.keys(TYPES).map((name) => [`/assets/${name}`, { type: TYPES[name], bytes: readFileSync(join(folder, name)) }]));
  return (path: string) => files.get(path);
}

export const PAGES = [
  ["/", "Overview"], ["/devices", "Devices"], ["/invites", "Invites"], ["/cases", "Cases"], ["/connection", "Connection"], ["/settings", "Settings"],
] as const;

export type Frame = { organisation: string; logo: boolean; current?: string; nav?: boolean };

export function layout(frame: Frame, title: string, content: string): string {
  const nav = frame.nav === false ? "" : `<nav aria-label="Pages">${PAGES.map(([href, label]) =>
    `<a href="${href}"${frame.current === href ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
  return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · Ignis Hub</title><link rel="stylesheet" href="/assets/hub.css"><link rel="icon" href="/assets/logo.png"><script src="/assets/hub.js" defer></script></head>
<body><a class="skip" href="#content">Skip to content</a><header><div class="bar"><img src="/assets/logo.png" alt="Ignis">
<div class="brand">Ignis Hub<small>${escape(frame.organisation)}</small></div>${frame.logo ? `<img src="/organisation-logo" alt="${escape(frame.organisation)} logo">` : ""}</div>${nav}</header>
<main id="content"><h1>${escape(title)}</h1>${content}<footer><small>Ignis Hub v${escape(version)} · AGPL-3.0-only · <a rel="noreferrer" href="https://github.com/theBlow-AUS/IGNIS-Hub">Source code</a></small></footer></main></body></html>`;
}

export const section = (title: string, content: string) => `<section>${title ? `<h2>${escape(title)}</h2>` : ""}${content}</section>`;
export const badge = (tone: "ok" | "warn" | "bad" | "", text: string) => `<span class="badge ${tone}">${escape(text)}</span>`;
export const hidden = (fields: Record<string, string>) => Object.entries(fields)
  .map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`).join("");
export const button = (action: string, label: string, fields: Record<string, string> = {}, secondary = false) =>
  `<form class="inline" method="post" action="${action}">${hidden(fields)}<button${secondary ? ' class="secondary"' : ""}>${escape(label)}</button></form>`;
export const copyable = (text: string) => `<pre>${escape(text)}</pre><button type="button" class="secondary" data-copy="${escape(text)}" hidden>Copy</button>`;

/** A table that reads as a list on a narrow screen. */
export function table(headings: string[], rows: string[][], empty: string): string {
  if (!rows.length) return `<p class="muted">${escape(empty)}</p>`;
  return `<table><tr class="head">${headings.map((h) => `<th>${escape(h)}</th>`).join("")}</tr>${rows.map((row) =>
    `<tr>${row.map((cell, i) => `<td${headings[i] ? ` data-label="${escape(headings[i])}"` : ""}>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
}
