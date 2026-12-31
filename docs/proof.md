# The proof: an iPad and a phone sharing one case

Made-up cases only. Nobody has run this on an iPad, a phone, a Mac or 4G yet.

## Before you start

* A new app build on both devices. This change adds the local network
  permission settings, and QR scanning does not work in Expo Go.
* The Mac and both devices on the same Wi-Fi (not a guest network that keeps
  devices apart). Stop the Mac sleeping while you test.

## Part 1: same Wi-Fi

1. On the Mac, start the Hub (see the README). The wizard opens. Set the
   organisation and password, and choose **Same Wi-Fi only**. If macOS asks
   whether to accept incoming connections, allow it.
2. **Keep it running:** follow the two steps and choose **Check this computer**.
3. **Connect the first device:** choose **Show a QR code**. On the iPad: Settings
   > Ignis Hub (preview), enter your name and badge number, then **Scan QR code**.
   Allow camera and local network access. **Approve** it on the same page.
4. **Invites**, then **Team invite**: connect the phone with a **different badge
   number**, and approve it under **Devices**.
5. iPad: make up a case, add a few photos (in an area and in the Photo Log), then
   in Ignis Hub choose **Share**, and confirm the organisation. Show the join code.
6. Phone: in Ignis Hub, scan or paste the join code. iPad: **Approve**. Then make
   a **group code** and join with a third device if you have one.
7. Change different things on each device and check they appear on the other
   within 30 seconds, including "x of y photos sent".
8. Turn Wi-Fi off on one, edit, turn it on. Then change the same answer on both
   while one is offline: it should ask you to review.
9. Start a second Hub (another data folder and ports) and add it as a second
   organisation with another badge number. Check cases and names stay apart, and
   that turning one Hub off does not stop the other.

## Part 2: 4G through Tailscale Funnel

Funnel puts the Hub's device port on the public internet. Every message is still
sealed to the paired devices; the admin page is not exposed. The phones do not
need Tailscale.

1. On the Hub page choose **Connection**, then **Change**, then **Tailscale**.
2. Follow the steps, using **Check** and then **Turn on for me**. The Hub fills
   in the address. A new name can take 10 minutes to appear.
3. A device learns the address from the QR code, so devices connected earlier
   must scan a new one; they do not need approving again.
4. Turn Wi-Fi off on the phone and check the case shows "Connected over the
   internet".

To turn it off: `/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel reset`.

## Instructions not yet confirmed

The wizard's steps were written from the providers' own pages, read on 31 December
2026. Nobody has followed them on a real computer. Not confirmed from an official
page:

* the output of `pmset`, `fdesetup`, `powercfg`, `manage-bde`, `systemctl`,
  `lsblk` and `netbird status` that "Check this computer" reads (anything it
  cannot read shows as "Not known"), including on Windows in another language;
* where each program is installed on Windows and Linux (the Mac path for
  Tailscale is from Tailscale's documentation);
* the fields of `tailscale status --json` and `funnel status --json`, taken from
  Tailscale's source code, which it may change; and how long `funnel` waits for
  an approval;
* Linux commands to stop sleeping (no official page was checked);
* whether iPhone, iPad or Android will use an address over an agency VPN, and
  whether `.local` names cross a given VPN;
* that NetBird's Reverse Proxy and a Cloudflare published application work with
  the app, including upload sizes;
* which Tailscale plan an agency needs.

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
`IGNIS_HUB_SOAK=1 pnpm test`
