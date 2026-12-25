# Configure apps

Every app in Settings has a **Configure** button (admins only), for example
Settings → Library apps → Sonarr → **Configure**. It opens that app's own
settings in StreamForge: Sonarr and Radarr quality profiles and custom formats,
Prowlarr indexers, Bazarr language profiles, download client limits, and your
media server’s tasks, users and libraries. Every change made this way is listed
under Settings → Updates & backup → **Change history**.

It works like a careful version of each app’s own settings page:

1. **Edit.** Change something in a form, or click **Edit as JSON** for every
   field the app has.
2. **Review.** **Review changes** asks the app for its current settings and
   lists exactly what would change, field by field, with the old and new
   values. Nothing has been sent yet.
3. **Apply.** **Apply changes** reads the app once more. If anything in the
   preview was changed in the meantime (by you in the app, by Recyclarr, by
   another admin), StreamForge refuses and asks you to review again, rather
   than overwrite it. Otherwise the change is sent.
4. **Undo.** Every apply is saved with what it replaced. Open **History** (per
   app, or **All apps** for everything) and click **Undo**. Undo is previewed
   and applied the same way, so you see what it will put back first.

Only what you edit is sent. When you change one score in a quality profile,
the rest of that profile is sent back exactly as the app had it, and other
profiles, formats and settings are never touched. Every apply also goes in
the [audit log](../../README.md#features) with who made it.

If a change touches several things (copying a profile adds the custom formats
it needs, then the profile), they’re applied in order. If one fails, the ones
before it stay applied and are recorded, so they can still be undone, and the
failure is shown with the app’s own reason.

Snapshots are kept for a year.

## Sonarr and Radarr

Every instance appears on its own, including extra ones such as a 4K Radarr.

| Section | What you can change |
| --- | --- |
| **Custom formats** | Name, “include in renamed files”, and every condition: type, pattern or value, *not* and *required*. Add, remove, import and copy |
| **Quality profiles** | Name, language (Radarr), upgrades and “upgrade until”, which qualities are allowed and their order, minimum and cutoff scores, and the score for every custom format |
| **Quality sizes** | Minimum, preferred and maximum size for each quality, in MB per minute. The table shows roughly how big an hour of video can be |
| **Delay profiles** | Usenet and torrent delays, preferred protocol, skipping the delay for the best quality or above a score, and tags |
| **Release profiles** (Sonarr) | Terms a release must or mustn’t contain, and tags |
| **Naming** | Renaming on or off, and every file and folder format |
| **Media management** | Recycle bin, propers and repacks, hardlinks, extra files, free space, permissions |

A profile that’s used by series or movies can’t be removed (the app would
refuse anyway). Neither can the default delay profile.

### Import a custom format

In a custom format, click **Import JSON** and paste:

- a format from [TRaSH Guides](https://trash-guides.info/) (the JSON on each
  custom format’s page),
- a Recyclarr or Notifiarr export, or
- what another Sonarr or Radarr gives you from its **Export** button.

Formats in the shareable shape (`"fields": { "value": … }`) are converted to
the shape the API expects. Import into a new custom format, or over an
existing one to update it; you still review before anything is sent.
**Copy as JSON** gives you the same shareable shape back.

### Release tester

Paste a release name, such as
`Show.Name.S01E01.2160p.WEB-DL.DDP5.1.DV.HDR10.H.265-GROUP`, to see:

- what the app reads from it: the series or movie it matches in your library,
  quality, release group, languages, proper or repack,
- which custom formats match, and
- how every quality profile scores it, and whether that profile would grab
  it, or why not (quality not allowed, or score below the minimum).

StreamForge doesn’t guess: it asks Sonarr or Radarr to parse the name and
match the formats with its own rules, so the result is what the app would do.

### Copy a profile to another instance

Open a quality profile and click **Copy to another instance**. Pick the
instance (or this one, to make a copy under a new name) and, optionally, a new
name. The preview lists:

- every custom format the profile scores that the other instance doesn’t have
  (added, with the same conditions),
- with **Also update custom formats that already exist there**, formats with
  the same name whose conditions differ, and
- the profile itself: added, or updated if one with that name exists.

Scores follow custom formats by name, so they land on the right formats even
though each instance numbers them differently. Profiles copy between
instances of the same app (Radarr to Radarr, Sonarr to Sonarr).

## Prowlarr

- **Indexers:** turn each on or off, and set its priority, sync profile and
  tags. Add new indexers in Prowlarr itself, since each site has its own setup.
- **Sync profiles:** which searches (RSS, automatic, interactive) synced
  indexers are used for, and the minimum seeders. Add, change or remove.
- **Apps:** how Prowlarr syncs each app: full sync, add and remove only, or
  not at all.
- **Sync apps now** pushes indexers to every app; **Test all indexers** tests
  each one and lists any that fail.

## Bazarr

**Language profiles:** the languages to search for, in order, each with
hearing-impaired (normal or HI, HI preferred, HI only), forced only, and
“skip if the audio is already this language”; when to stop searching; and
words a release must or mustn’t contain. A language you add to a profile is
switched on in Bazarr too.

## Download clients

| | qBittorrent | Transmission | BiglyBT | rTorrent | Deluge | SABnzbd | NZBGet | Quasarr | Haul |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Categories** and their save paths | ✓ | | | | | ✓ | | | |
| **Speed limits**, alternative limits and their schedule | ✓ | ✓ | | | | | | | |
| **Seeding limits**: ratio, time, what happens then | ✓ | ✓ | | | | | | | |

Limits are in KiB/s, and 0 means no limit. Transmission’s time limit counts
minutes without activity rather than minutes seeding, and it always stops the
torrent; the form says which applies. NZBGet keeps its settings in one file
that has to be rewritten as a whole, so StreamForge leaves it alone. BiglyBT is
reached through its Web Remote plugin, which doesn't offer these settings; its
downloads and current speed limits are still on the Downloads page. rTorrent
keeps its settings in `.rtorrent.rc`, so it's the same: use the Downloads page.
Deluge's schedule and labels live in plugins StreamForge doesn't change; its
downloads, labels and speed limits are on the Downloads page. Haul's downloads,
pause/resume controls and current speed limit are on the Downloads page.
Quasarr delegates downloading to its connected downloader (such as Haul,
JDownloader or pyLoad), so its queue, live speeds and removal are on the
Downloads page, while pausing and speed limits are configured in the connected
downloader.

To change a speed limit just for now, use the Downloads page; this page is
for the client’s saved settings.

A client reached over HTTPS with a self-signed certificate fails with “TLS
error: self-signed certificate”. Tick **Accept self-signed certificates** under
the client’s address (it appears once the address starts with `https://`) and
StreamForge stops checking that client’s certificate. Only do this for a
client on a network you trust: the connection is still encrypted, but
StreamForge can no longer tell it’s talking to the right server.

## Media server

### Jellyfin and Emby

- **Scheduled tasks:** when each task runs: every few hours, daily, weekly on
  a day, or at startup, with an optional time limit. **Run now** starts one.
- **Users:** administrator, disabled, hidden, playing away from home, which
  libraries they see, downloads, deleting media, video and audio conversion,
  remuxing, live TV, the away-from-home bitrate limit and how many streams at
  once. StreamForge won’t apply a change that leaves the server without an
  administrator who can sign in.
- **Libraries:** watching folders for changes, how often metadata refreshes,
  metadata language and country, chapter images, trickplay previews,
  embedded titles, saving artwork next to media, internet metadata.

Changing users and libraries needs an administrator: either a Jellyfin API
key in Settings, or signing in to StreamForge as a Jellyfin administrator.

### Plex

- **Libraries:** each library’s advanced settings, as Plex describes them
  (so they use Plex’s own names).
- **Scheduled maintenance:** the window Plex uses for maintenance and which
  tasks run in it.

Silo isn’t supported yet.

## Good to know

- **Recyclarr or Profilarr on a schedule?** They’ll put their settings back
  the next time they run. Either stop them managing what you edit here, or
  make the change in their config instead.
- **The app says no.** Its reason is shown as is, for example a pattern it
  can’t compile or a name that’s taken.
- **A preview expires after 15 minutes.** Review again to get a fresh one.
- **Big changes:** the JSON editor accepts anything the app does. The preview
  still shows exactly what will change before it’s sent.
