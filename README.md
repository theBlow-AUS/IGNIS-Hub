# Ignis Hub (preview)

A small sync server a team runs on its own computer, so an iPad and a phone can
share a case, including photos, without any Ignis-hosted server.

**This is a proof (stage 1 of 5). Use made-up cases only.**

## Start

New to this? Follow the step-by-step [install and setup guide](INSTALL-SETUP.md).

Needs [Node.js](https://nodejs.org) 22.13 or newer and pnpm 10
(`npm install -g pnpm@10`). Download this repository, then from its top folder:

```sh
pnpm install
pnpm start
```

To update: stop the Hub with Ctrl+C, run `git pull --ff-only` (or download again),
then the same two commands. Your data is in its own folder and is kept.

The first run prints a short message and opens a setup wizard in your browser. If
no browser opens, copy the printed address. It holds a one-time token, works only
on this computer and in one browser; restart the Hub for a new one. On a computer
with no browser, forward the port first (`ssh -L 8788:127.0.0.1:8788 you@hub`)
and open the printed address on your own computer.

The wizard asks for the data folder (default `IgnisHubData` in your home folder),
the organisation's name and logo, and an administrator name and password. Then it
helps you choose how devices connect (same Wi-Fi, Tailscale, Cloudflare, an
agency VPN or NetBird), keep the computer running, and connect the first device.
It can be left and resumed, and run again from **Settings**. Devices cannot
connect until there is a password. Stop the Hub with Ctrl+C.

The admin page is at `http://127.0.0.1:8788`; only the password is checked when
you sign in. Steps for the iPad and phone proof: [docs/proof.md](docs/proof.md).

## Invites

* **One device:** a QR code that works once, for 10 minutes. Approve the device.
* **Team invite:** one QR code for many devices, lasting 6 hours to 21 days,
  with an optional limit. It can approve devices automatically (anyone holding it then
  gets in). The sheet is shown once: print it or save the link. Cancel stops new
  devices only.
* **Join codes** (made by a case's lead) ask for one case. A one-person code is
  used once. A group code admits several people, each approved by the lead unless
  the administrator has turned that off. The administrator can turn group codes
  off and limit how long they last.

A device can belong to several organisations, each with its own name and badge
number there. A case belongs to one of them and is never sent to another.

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
| `settings.json` | Name, internet address, setup progress, password hash (scrypt) |
| `logo` | The organisation’s logo |
| `hub.lock` | Stops a second Hub opening the same folder |

The folder is **not encrypted** by the Hub. Turn on FileVault or BitLocker. To
back it up, stop the Hub and copy the whole folder. Deleting `settings.json`
runs the setup wizard again at the next start and keeps the key and data.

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
* A device needs an invite, approval on the admin page (unless the team invite
  approves automatically), and then the lead's approval for each case (unless
  the administrator has turned that off for group codes).
* The admin page listens on this computer only and also refuses forwarded
  requests. It can show a case but cannot change one.
* The only programs the Hub runs are listed in `src/providers.ts`, each with
  fixed arguments, without a shell and only when an administrator presses a
  button (plus opening your browser on first start). It will not share the admin
  page's port, and warns if Tailscale is sharing it.
* Every Hub uses one key per device to recognise it, so two organisations that
  compared their device lists could tell they have the same device.
* Names and badge numbers are as typed. They are not verified.
* Removing a device stops further access at once. Copies already on it stay there.
  "Allow again" on the admin page restores it, with the cases it had. It can also
  scan a new QR code, and then waits for approval.
* The Hub does not log case content, names, addresses, codes or keys.

## Settings for testing

`IGNIS_HUB_DATA`, `IGNIS_HUB_PASSWORD` (starts with no wizard),
`IGNIS_HUB_PORT` (8787), `IGNIS_HUB_ADMIN_PORT` (8788), `IGNIS_HUB_NO_BROWSER`,
`IGNIS_HUB_NO_COMMANDS` (the buttons run no program).

## Not yet

Lead handover, guest organisations, automatic deletion, installers, starting by
itself after a restart, password reset, and files other than photos (video, audio and PDF
documents stay on the device that captured them).

## Development

```sh
pnpm run typecheck
pnpm test
IGNIS_HUB_SOAK=1 pnpm test   # adds the 200-photo run
```

The browser test uses an installed Chromium or Chrome (set `CHROMIUM` to its
path), and is skipped if there is none. Provider programs are stand-ins.

`lib/` holds the rules and protocol shared with the Ignis SE app: `hub-core`
(sealed messages and device client), `sync-core` (when a change is accepted) and
`scene-core` and `toolbox-core` (what a valid case looks like). They must match the
app's copies. This repository is a copy taken from the Ignis SE project, where
the tests that run the app's own code against the Hub and the tool that generates
`migrations/` are kept.

## Licence

Copyright (C) 2026 Angus Bullough

Ignis Hub, including the packages in `lib/`, is free software under the GNU Affero
General Public License, version 3 only. You may use, share and change it. If you
share a changed version, or let others use one over a network, you must offer them
its source under the same licence. It comes with no warranty. See
[LICENSE](LICENSE). The Inter font has its own licence:
[assets/LICENSE-Inter.txt](assets/LICENSE-Inter.txt).
