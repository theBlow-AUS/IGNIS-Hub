# Ignis Hub (preview)

A small sync server a team runs on its own computer, so an iPad and a phone can
share a case, including photos, without any Ignis-hosted server.

**This is a proof (stage 1 of 5). Use made-up cases only.**

## Start

Needs [Node.js](https://nodejs.org) 22.13 or newer and pnpm 10, then from the
top folder of this repository:

```sh
pnpm install --filter "@workspace/ignis-hub..." --filter workspace
pnpm --filter @workspace/ignis-hub start
```

The first run asks for a data folder (default `IgnisHubData` in your home
folder) and an administrator password. It then prints the admin page address,
`http://127.0.0.1:8788` (user name `admin`). Stop it with Ctrl+C.

Steps for the iPad and phone proof, including Tailscale: [docs/proof.md](docs/proof.md).

## Systems

No native modules or per-system compiled parts: the database is PostgreSQL built
to WebAssembly ([PGlite](https://pglite.dev)) and the build uses the WebAssembly
build of esbuild. Node.js 22 sets the floor at macOS 11 (the target here is 13.5),
Windows 10 / Server 2016 and Linux with glibc 2.28.

Allow about 1 GB of free memory: see the measured figures in the proof notes.

## The data folder

| Item | Contents |
| --- | --- |
| `database/` | Cases, members, devices |
| `photos/`, `incoming/` | Verified photos, and pieces still arriving |
| `hub.key` | The Hub's private key. Anyone holding it can pose as this Hub |
| `settings.json` | Name, Funnel address, password hash (scrypt) |
| `hub.lock` | Stops a second Hub opening the same folder |

The folder is **not encrypted** by the Hub. Turn on FileVault or BitLocker. To
back it up, stop the Hub and copy the whole folder. Deleting `settings.json`
asks for a new password at the next start and keeps the key and data.

## Security

* Each message between a device and the Hub is sealed with NaCl `crypto_box`
  (X25519 and XSalsa20-Poly1305) from TweetNaCl, using the Hub's and the
  device's long-term keys, over plain HTTP on Wi-Fi and inside HTTPS through
  Funnel. Request ID, time and direction are sealed inside: replayed, altered,
  out-of-date (more than 10 minutes) and wrongly addressed messages are refused.
* There is **no forward secrecy**: recorded traffic could be read later by
  someone who obtains a device's or the Hub's private key.
* A request from a key the Hub does not know is refused before anything is
  stored. Wrong setup codes are limited to 10 a minute (a good code still works),
  and a device not yet approved may send at most 16 KB.
* A photo is accepted and served only when its SHA-256 is the one the stored case
  names. An original photo, once stored, cannot be replaced or removed; delete the
  entry and add a new one.
* A device passes over any address that answers with another Hub's key, and warns
  only if none reaches its own Hub.
* A send with no reply is repeated exactly, under the same operation ID, before
  anything newer is sent. The Hub keeps what it stored from each device's latest
  send, so the device can learn what became of it even after others have written.
* A device needs a one-time setup code (10 minutes), approval on the admin page,
  and then the lead's approval for each case. Join codes work once, within 72
  hours.
* The admin page listens on this computer only and also refuses forwarded
  requests. It can show a case but cannot change one.
* Names and badge numbers are as typed. They are not verified.
* Removing a device stops further access at once. Copies already on it stay there.
* The Hub does not log case content, names, addresses, codes or keys.

## Settings for testing

`IGNIS_HUB_DATA`, `IGNIS_HUB_PASSWORD`, `IGNIS_HUB_PORT` (8787),
`IGNIS_HUB_ADMIN_PORT` (8788).

## Not yet

Lead handover, group codes, guest organisations, automatic deletion, installers,
guided Tailscale setup, and files other than photos (video, audio and PDF
documents stay on the device that captured them).

## Development

```sh
pnpm --filter @workspace/ignis-hub run typecheck
pnpm --filter @workspace/ignis-hub test
IGNIS_HUB_SOAK=1 pnpm --filter @workspace/ignis-hub test   # adds the 200-photo run
```

Rules shared with the hosted server are in `lib/sync-core`; the protocol and
device client shared with the app are in `lib/hub-core`; the app's side is in
`artifacts/ignis-app/lib/hub`. Database migrations in `migrations/` are generated
from `src/schema.ts`:

```sh
pnpm --filter @workspace/db exec drizzle-kit generate --dialect postgresql \
  --schema ../../IGNIS-Hub/src/schema.ts --out ../../IGNIS-Hub/migrations
```
