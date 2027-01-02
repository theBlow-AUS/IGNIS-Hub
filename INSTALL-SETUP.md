# IGNIS Hub: install and setup

> **Preview warning:** IGNIS Hub is a proof (stage 1 of 5). Use made-up cases
> only. Do not use it for real investigations or evidence.
>
> **Instructions can become outdated:** operating systems, package managers,
> Tailscale, VPNs and other network providers change. Check the linked official
> instructions and your organisation's IT guidance before relying on any step
> here. Provider plans and capabilities can also change.

This guide installs the Hub on a Windows, macOS or Linux computer and walks
through its first-run setup. The computer running the Hub must stay powered on
and connected whenever phones or tablets need to sync.

## Before installing

- Use a computer with about 1 GB of free memory.
- Install Node.js 22.13 or newer, Git, and pnpm 10.
- Make sure the Hub computer has a stable network connection.
- Choose a data-folder location with enough free disk space. The Hub does not
  encrypt this folder.
- Turn on full-disk encryption (BitLocker on Windows or FileVault on macOS).
  On Linux, use your organisation's supported disk-encryption setup.
- Use a strong, unique administrator password. Keep it in your organisation's
  approved password manager.
- Do not expose the administrator page to your network or the internet. The
  Hub's device port is normally `8787`; the administrator page is normally
  `8788` and should remain available only on the Hub computer.

## 1. Install prerequisites

### Windows

Open **PowerShell** or **Command Prompt**. If `winget` is available, install
Git and the current Node.js LTS release:

```text
winget install --id Git.Git --exact
winget install --id OpenJS.NodeJS.LTS --exact
```

Close and reopen the terminal after installation. If `winget` is not available,
install Git from <https://git-scm.com/downloads> and Node.js from
<https://nodejs.org/en/download>.

### macOS

In **Terminal**, if Homebrew is installed:

```sh
brew install git node
```

If you do not use Homebrew, install Git and Node.js using the official
downloads: <https://git-scm.com/downloads> and
<https://nodejs.org/en/download>.

### Linux

Install Git with your distribution's package manager. For Ubuntu or Debian:

```sh
sudo apt update
sudo apt install -y git
```

Install Node.js 22.13 or newer from <https://nodejs.org/en/download>. Some
Linux distribution repositories provide an older Node.js version, so check the
version before continuing.

## 2. Check versions and install pnpm

Open a **new terminal** and run:

```sh
node --version
npm --version
git --version
npm install --global pnpm@10
pnpm --version
```

The Node.js version must be `v22.13.0` or newer. The pnpm version should start
with `10`. If `node` or `npm` is not recognised, reopen the terminal or repeat
the Node.js installation and check that it added Node.js to `PATH`.

## 3. Download and start the Hub

The following commands download the standalone Hub repository. Use the command
block for your terminal. Run each line in order.

### Windows PowerShell

```powershell
Set-Location $HOME
git clone https://github.com/theBlow-AUS/IGNIS-Hub.git
Set-Location "$HOME\IGNIS-Hub"
npm install --global pnpm@10
pnpm install
pnpm start
```

### Windows Command Prompt

```bat
cd /d "%USERPROFILE%"
git clone https://github.com/theBlow-AUS/IGNIS-Hub.git
cd /d "%USERPROFILE%\IGNIS-Hub"
npm install --global pnpm@10
pnpm install
pnpm start
```

### macOS or Linux Terminal

```sh
cd "$HOME"
git clone https://github.com/theBlow-AUS/IGNIS-Hub.git
cd "$HOME/IGNIS-Hub"
npm install --global pnpm@10
pnpm install
pnpm start
```

The first start builds the Hub and opens a setup wizard in your browser. If the
browser does not open, copy the one-time address printed in the terminal and
open it on the Hub computer. That address is valid only for that start and
browser; restart the Hub to get a new one. Stop the Hub with **Ctrl+C**.

## 4. Complete first-run setup

In the wizard:

1. Choose the Hub data folder. The default is `IgnisHubData` in your home
   folder. Keep this folder backed up and access-controlled.
2. Enter the organisation name and, if wanted, its logo.
3. Set the administrator name and a strong password. Devices cannot connect
   until a password is set.
4. Choose how devices will reach the Hub. See [Network choices](#network-choices).
5. Follow the computer-availability checks. Configure sleep and disk encryption
   in the operating system's settings where needed.
6. Connect the first device using the wizard's QR code and approve it in the
   administrator page.

The wizard can be left and resumed, and can be run again from **Settings**.
After setup, the administrator page is at
<http://127.0.0.1:8788> **on the Hub computer only**. Do not publish or forward
this port.

## Network choices

Choose the least-exposed option that meets your team's needs. The available
provider setup and their requirements can change; follow the current wizard
checks and official provider documentation.

### Same Wi-Fi or local network

Keep the Hub computer and phones/tablets on the same trusted network. Guest
Wi-Fi often blocks devices from reaching one another. If the operating system
asks whether to allow the Hub through its firewall, allow only what your
organisation's policy permits. The device port is normally `8787`; do not open
the administrator port `8788`.

### Tailscale private network

Install Tailscale on the Hub computer and each phone or tablet that needs
private access: <https://tailscale.com/download>. Sign the devices into the
approved tailnet and follow the Hub wizard's Tailscale checks. The wizard may
ask for MagicDNS and HTTPS certificate settings; verify those in the current
Tailscale admin console and documentation.

Private tailnet access is different from **Tailscale Funnel**. Funnel makes the
Hub's device port reachable from the public internet, so phones/tablets do not
need to run Tailscale for that connection. Only enable Funnel if your
organisation approves it, use the wizard, and verify that only the device port
is shared. Never share the administrator page.

Official references:

- Tailscale downloads: <https://tailscale.com/download>
- Funnel: <https://tailscale.com/kb/1223/funnel>

### Agency VPN

Ask your network administrator to confirm that enrolled phones/tablets can
route to the Hub computer and that the required device port is allowed. Use the
Hub address and VPN configuration approved by your organisation. Test from an
actual phone or tablet while connected to the VPN before relying on it.

Do not assume a `.local` name works over a VPN: many VPNs do not carry the
multicast discovery used by those names. Do not create a public port-forward
for the administrator page.

### NetBird or Cloudflare

The wizard can guide setup with NetBird or Cloudflare. Use only an
organisation-approved account and configuration, and check the provider's
current setup instructions and any applicable plan, access-control and traffic
limits. Test with a real phone or tablet before relying on the route.

- NetBird install instructions: <https://docs.netbird.io/get-started/install>
- Cloudflare Tunnel: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/>

The Hub's network integrations and these external services may change at any
time. A successful setup check is not a substitute for your organisation's
security approval or a device-to-Hub connection test.

## Keep the Hub available and protect its data

- Keep the Hub process running and the computer awake while devices need to
  sync. The current preview does not start itself after a reboot.
- Keep the operating system and Node.js updated through your normal IT process.
- Stop the Hub with **Ctrl+C** before backing up. Copy the entire data folder,
  including `hub.key`, and store the backup securely. Anyone with `hub.key` can
  pose as this Hub.
- The data folder is not encrypted by the Hub. Protect it with operating-system
  disk encryption and filesystem access controls.
- Do not delete `settings.json` as a password-reset method. Removing it starts
  the setup wizard again; it does not remove the Hub key or case data.
- Removing a device stops future access, but does not erase copies already on
  that device.

## Update an existing installation

Stop the Hub with **Ctrl+C**, then in the Hub repository folder run:

```sh
git pull --ff-only
pnpm install
pnpm start
```

The Hub's data is stored separately from the repository and is kept during this
update. Review release notes and your organisation's change process before
updating a production-like environment.

## Troubleshooting

- **`node`, `npm`, `git` or `pnpm` is not recognised:** reopen the terminal after
  installing; verify the program is on `PATH`; check each `--version` command.
- **The browser did not open:** copy the one-time setup address printed by
  `pnpm start` and open it on the Hub computer.
- **A device cannot connect:** check the Hub is running, verify the selected
  address and port, confirm both devices are on the intended Wi-Fi/VPN, and
  check firewall rules with your administrator.
- **A VPN connection works by IP but not by name:** DNS/MagicDNS or VPN name
  resolution may need administrator configuration. Avoid assuming `.local`
  names work across a VPN.
- **The Hub does not start:** record the terminal error, check Node.js and pnpm
  versions, and consult the repository README before changing the data folder.

For product limits and the current feature status, see the
[Hub README](https://github.com/theBlow-AUS/IGNIS-Hub/blob/main/README.md).
