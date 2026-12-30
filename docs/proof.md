# The proof: an iPad and a phone sharing one case

Made-up cases only. Nobody has run this on an iPad, a phone, a Mac or 4G yet.

## Before you start

* A new app build on both devices. This change adds the local network
  permission settings, and QR scanning does not work in Expo Go.
* The Mac and both devices on the same Wi-Fi (not a guest network that keeps
  devices apart). Stop the Mac sleeping while you test.

## Part 1: same Wi-Fi

1. On the Mac, start the Hub (see the README). If macOS asks whether to accept
   incoming connections, allow it.
2. Open `http://127.0.0.1:8788`, sign in as `admin`, choose **Show a new QR code**.
3. iPad: Settings > Ignis Hub (preview). Enter your name and badge number, then
   **Scan QR code** (or paste the link). Allow camera and local network access.
4. Admin page: **Approve** the iPad. Show a new QR code and do the same for the
   phone, with a **different badge number**.
5. iPad: make up a case, add a few photos (in an area and in the Photo Log), then
   in Ignis Hub choose **Share**. Show the join code.
6. Phone: in Ignis Hub, scan or paste the join code. iPad: **Approve**.
7. Change different things on each device and check they appear on the other
   within 30 seconds, including "x of y photos sent".
8. Turn Wi-Fi off on one, edit, turn it on. Then change the same answer on both
   while one is offline: it should ask you to review.

## Part 2: 4G through Tailscale Funnel

Funnel puts the Hub's device port on the public internet. Every message is still
sealed to the paired devices; the admin page is not exposed.

1. Install Tailscale on the Mac from <https://tailscale.com/download> and sign in.
   Tailscale needs its own account (GitHub, or a passkey or your own identity
   provider work if you do not want Google, Microsoft or Apple). The phones do
   not need Tailscale.
2. In the Tailscale admin console, under **DNS**, turn on MagicDNS and
   **HTTPS certificates**.
3. In Terminal:

   ```sh
   /Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --bg 8787
   ```

   The first time it prints a link to allow Funnel: open it, approve, run the
   command again. It then shows an address like `https://mac-name.tailnet.ts.net`.
   **Use 8787 only. Never point Funnel at 8788.**
4. Admin page: paste that address into **Tailscale Funnel address**, **Save**, and
   read the result of the check. A new name can take 10 minutes to appear.
5. A device learns the address from the QR code, so devices connected earlier
   must scan a new one; they do not need approving again.
6. Turn Wi-Fi off on the phone and check the case shows "Connected over the
   internet".

To turn it off: `/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel reset`.

## Measured so far (a shared Linux cloud machine, not a Mac)

Measured on 30 December 2026: Intel Xeon Platinum 8581C at 2.30 GHz, limited to
two cores, Node 24, on a machine with 7 GB of memory that was also running other
things. The run sends 200 made-up photos of 5 MB each (about 1 GB) through a
connection held to 40 MB a second that keeps dropping.

| Measure | Figure |
|---|---|
| Time to send all 200 photos | 117 s |
| Connection drops, each resumed | 56 |
| Start-up, first ever | 3.2 s |
| Start-up, after that | 0.4 s |
| Memory, idle | 322 MB |
| Memory, peak during the run | 860 MB |
| Memory, after the run | 447 MB |

Repeat it on the Mac and replace these figures:
`IGNIS_HUB_SOAK=1 pnpm --filter @workspace/ignis-hub test`
