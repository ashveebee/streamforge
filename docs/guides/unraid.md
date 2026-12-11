# Install StreamForge on Unraid

StreamForge has an Unraid template, so you install it from the Docker tab
like any other app: no compose file needed. This guide covers adding the
template, the settings in it, GPU stats, reaching your other containers, and
updating.

**You need:** Unraid 6.12 or later with Docker enabled, and a Jellyfin, Plex,
Emby or Silo server that the Unraid server can reach (on Unraid itself or
elsewhere).

- [1. Add the template](#1-add-the-template)
- [2. Fill in the template](#2-fill-in-the-template)
- [3. First run](#3-first-run)
- [4. Addresses for your other containers](#4-addresses-for-your-other-containers)
- [5. GPU stats for hardware transcoding](#5-gpu-stats-for-hardware-transcoding)
- [6. Reverse proxy](#6-reverse-proxy)
- [7. Updating and backups](#7-updating-and-backups)
- [Troubleshooting](#troubleshooting)

## 1. Add the template

**Apps tab:** search for **StreamForge** and click **Install**.

**Not in Apps yet?** Add the template by hand. Open the Unraid terminal
(the **>_** icon at the top right) and run:

```bash
wget -O /boot/config/plugins/dockerMan/templates-user/my-StreamForge.xml \
  https://raw.githubusercontent.com/ashveebee/streamforge/main/unraid/streamforge.xml
```

Then go to **Docker → Add Container**, and pick **StreamForge** from the
**Template** list under *User templates*.

## 2. Fill in the template

The defaults work as they are. Click **Show more settings** to see them all.

| Setting | Default | What it's for |
| --- | --- | --- |
| **WebUI port** | `4000` | The port you open StreamForge on. Change the host side if 4000 is taken. |
| **Appdata** (`/data`) | `/mnt/user/appdata/streamforge` | The settings database. Keep it: it's what keeps your settings through updates. |
| **PUID** / **PGID** | `99` / `100` | The user and group StreamForge runs as: Unraid's `nobody:users`, which owns appdata. StreamForge never runs as root. |
| **Media** (`/media`) | empty | Optional, read-only. Your media share, so the **Storage** card can measure its disks. Set the *container* path to the one your media server uses for the same folder (see below). |
| **Kometa config** (`/kometa`) | empty | Optional. Kometa's config folder, such as `/mnt/user/appdata/kometa/config`, to make collections from StreamForge. See the [Kometa guide](kometa.md). |
| **Trust proxy** | empty | Set to `1` behind a reverse proxy (step 6). |
| **GPU (Intel or AMD)**, **NVIDIA GPU** | empty | Optional GPU stats (step 5). |

**The media path.** StreamForge asks your media server where each library
lives, then measures that path inside its own container. So mount the share
at the **same container path your media server uses**. If Jellyfin has
`/mnt/user/data/media` mapped to `/data/media`, set the Media setting's host
path to `/mnt/user/data/media` and edit its container path to `/data/media`.
Add another path (**Add another Path, Port, Variable, Label or Device**) for
each extra library folder, read-only.

Click **Apply**. Unraid pulls the image and starts the container.

## 3. First run

Click the StreamForge icon on the Docker tab and choose **WebUI**, or open
`http://your-unraid-ip:4000`.

1. Choose your media server (Jellyfin, Plex, Emby or Silo) and sign in as its
   administrator. The [install guide](install.md#2-first-run-step-1-choose-your-media-server)
   has the details for each one.
2. **Set up your apps** then looks for Sonarr, Radarr, Seerr, Prowlarr, Bazarr,
   Lidarr and Readarr on your Unraid server at their usual ports. Paste each
   one's API key (Settings → General in the *arr apps) and click **Test and
   connect**.

Everything else, such as download clients, Tdarr and notifications, is under
**Settings**.

## 4. Addresses for your other containers

StreamForge reaches your apps from inside its container, so `localhost` means
StreamForge itself. Which address works depends on the network each container
uses (the **Network Type** in its template):

| Where the app runs | Address to use |
| --- | --- |
| `bridge` or `host` on this Unraid server | The Unraid server's IP: `http://192.168.1.10:8989` |
| Same custom Docker network as StreamForge (for example `proxynet`) | The container name: `http://sonarr:8989` |
| `br0` / `eth0` with its own IP | That IP: `http://192.168.1.50:8989` |
| Another machine | Its IP or domain name |

**Containers with their own IP (br0) and StreamForge on bridge** can't reach
each other until you turn on **Settings → Docker → Host access to custom
networks** (stop the Docker service to change it). Or put StreamForge on
`br0` too.

To check an address from inside StreamForge, open its **Console** from the
Docker tab and run:

```bash
wget -qO- http://192.168.1.10:8989/ping
```

**Find on network**, which lists Jellyfin, Emby and Plex servers when you set
up, uses broadcasts that don't leave Docker's bridge network. Set **Network
Type** to `host` if you want it, or just type your server's address.

## 5. GPU stats for hardware transcoding

**System resources** can show your GPU's load while your media server
transcodes. It's optional, and the template leaves it off.

**Intel (Quick Sync)**

1. Set **GPU (Intel or AMD)** to `/dev/dri`.
2. In **Extra Parameters** (under *Show more settings*, or switch to
   **Advanced View**), add `--cap-add=PERFMON`. `intel_gpu_top`, which reads
   the load, needs it.

**AMD:** set **GPU (Intel or AMD)** to `/dev/dri`. Nothing else is needed.

**NVIDIA** (needs the **Nvidia Driver** plugin)

1. Set **NVIDIA GPU** to your GPU's UUID from the plugin's page (or `all`).
2. Add `--runtime=nvidia` to **Extra Parameters**.

StreamForge joins whichever group owns the GPU device, so you don't have to
change PUID or PGID for this.

## 6. Reverse proxy

To reach StreamForge from outside your home with HTTPS, put it behind your
reverse proxy (Nginx Proxy Manager, SWAG, Traefik or Caddy) on port `4000`
with websockets on, and set **Trust proxy** to `1` (`2` with Cloudflare in
front of the proxy). The [install guide](install.md#5-reach-it-from-outside-reverse-proxy-or-tailscale)
has examples for each.

**SWAG:** add a `streamforge.subdomain.conf` based on one of the samples,
with `set $upstream_app streamforge;` and `set $upstream_port 4000;`, and
StreamForge on the same custom network as SWAG.

**Tailscale:** with the Tailscale plugin, open
`http://<unraid-tailnet-name>:4000` from any device on your tailnet.

## 7. Updating and backups

**Update:** the Docker tab shows **update ready** under StreamForge when a new
release is out. Click it, or use **Check for Updates**. Admins also see a
notice in StreamForge's sidebar.

The template uses the `latest` tag, which follows every stable release. To
pin a version, change **Repository** to, for example,
`ghcr.io/ashveebee/streamforge:2.7.0`. See
[Releases and image tags](../../README.md#releases-and-image-tags).

**Back up:** the **Appdata Backup** plugin picks up
`/mnt/user/appdata/streamforge` with the rest of appdata. StreamForge can also
export every setting to one encrypted file: **Settings → Updates & backup →
Backup**.

## Troubleshooting

- **The container stops straight away:** check its log (click the icon →
  **Logs**). Lines starting with `[entrypoint]` say what went wrong, such as a
  PUID that isn't a number.
- **"Can't switch to user":** you've dropped capabilities in Extra Parameters.
  Remove `--cap-drop`, or replace PUID and PGID with `--user=99:100` in Extra
  Parameters.
- **Settings don't save after moving appdata:** restart the container.
  Each time it starts, StreamForge checks that PUID:PGID can write to the
  appdata folder, and gives it to them if not.
- **Using the Console on the database:** the Console opens as root, and files
  it creates in `/data` belong to root. Run commands as StreamForge's user
  instead, for example `setpriv --reuid=99 --regid=100 --clear-groups sqlite3 …`,
  or restart the container afterwards so it takes the files back.
- **The Storage card doesn't show your array:** the Media path's container
  path must match your media server's path for the same folder (step 2).
- **A connection test fails:** see
  [Addresses for your other containers](#4-addresses-for-your-other-containers).
- **Everything else:** the [install guide's troubleshooting](install.md#troubleshooting)
  applies on Unraid too.
