# Seerr-compatible API

StreamForge can answer Seerr's API, so apps made for Seerr work with
StreamForge instead: Moonfin, request bots, dashboard widgets and anything
else that talks to Seerr (or Jellyseerr/Overseerr, which share the API).
What they do lands in StreamForge with everything else. A request made in
Moonfin shows up on StreamForge's Requests page, goes through the same
approvals, quotas and routing rules, and the person is told when it's ready.

Every endpoint in Seerr's API is there: all 217 operations in Seerr's own
API description, plus a few extra paths Moonfin uses. See
[how each part maps](#how-each-part-maps) for what each one does in
StreamForge.

## Turn it on

1. In StreamForge, go to **Settings → Services → Requests** and turn on
   **Seerr-compatible API**.
2. Make sure StreamForge's own requests are on (the **StreamForge
   requests** card, just above) and that a **TMDB key** is added (the
   **Discovery** card). Apps get their lists, search and title pages from
   TMDB.
3. Copy the **address** (for example `https://streamforge.example.com/seerr`).
   Apps add `/api/v1` themselves. StreamForge answers at the root too
   (`https://streamforge.example.com/api/v1`), for apps that don't accept a
   path.

The admin who switches it on becomes Seerr's user 1, the owner.

## With Moonfin

Moonfin's server plugin (Moonbase) sends all Seerr traffic through your
Jellyfin server, so only the Jellyfin server has to reach StreamForge.

1. On your Jellyfin server: **Dashboard → Plugins → Moonbase →
   Integrations**, turn **Seerr** on.
2. Set **Seerr URL** to StreamForge's address from above and save.
3. In the Moonfin app: **Settings → Integrations → Seerr**, turn it on and
   sign in with **Jellyfin** (or **Local** for a StreamForge account). Each
   person signs in with their own account, so their requests are in their
   own name.

Moonfin's trending, popular and upcoming rows, search results, request
buttons (HD and 4K), the requests screen, availability badges and the
calendar and queue rows then all come from StreamForge.

## Signing in

Apps sign people in the way Seerr does:

- **Jellyfin or Emby**: username and password (or Jellyfin **Quick
  Connect**).
- **Plex**: a Plex account token.
- **Local**: a [StreamForge account](requests.md#streamforge-accounts). The
  username works in the "email" box; so does an email address saved on the
  person's Seerr profile.

StreamForge's own rules apply: if member sign-in is off, only admins get
in, and a disabled or removed account stops working at once. Sessions made
here only work in the Seerr API (and StreamForge's own sign-in doesn't
work here). They show up under **Signed-in devices** on the person's page,
where they can be ended.

Accounts with **two-factor sign-in** can't sign in through the Seerr API,
because apps have no way to ask for the code.

The **API key** (shown on the card, sent as `X-Api-Key`) acts as user 1, or
as another person with `X-Api-User: <id>`, like Seerr. Keep it private, and
use **New API key** if it gets out.

## How each part maps

| Seerr | In StreamForge |
| --- | --- |
| Users | People who have signed in (or been imported from the media server). Admins are the media server's admins. **Create user** makes a StreamForge account. **Delete user** removes a StreamForge account; media server people just lose their Seerr id. |
| Permissions | StreamForge's [request rules](requests.md#per-person-rules): who can request, auto-approval for movies and series, 4K, choosing quality, auto-request from the watchlist. Setting permissions saves a per-person rule. Other bits (managing users, requests, issues) come only with being a media server admin. |
| Quotas | The quota in request settings, and per-person quotas. The period (days) is shared. |
| Requests | StreamForge's requests: create, change seasons or quality, approve, decline (with a reason), retry, delete, count. Server ids are Sonarr/Radarr instances, numbered 0, 1, … per kind. |
| Media | Every requested title, and what arrived lately. Status comes live from the library, Sonarr/Radarr and requests. Marking a status by hand sets it until you mark it "unknown" again. **Delete file** removes the title and its files from Sonarr/Radarr. |
| Issues | [Problem reports](requests.md#reporting-problems), with their comments. |
| Blocklist | [Hidden titles](requests.md#hiding-titles). `/blacklist` works too. |
| Watchlist | Everyone's [watchlist](requests.md#watchlists). Linking a Plex account brings in its Plex watchlist. |
| Override rules | [Routing rules](requests.md#routing-rules). Genres, keywords and languages are stored by name in StreamForge (so they also match titles TMDB doesn't know), and a rule can be for some people only. |
| Discover sliders | Kept as set. Custom keyword, genre, studio and network sliders also become [Discover rows](requests.md#discover). |
| Notification agents | Each agent is a StreamForge notification channel named "Seerr API: …". Email, and the Telegram and Pushover tokens, also set up [people's own notifications](requests.md#beyond-this-browser). |
| Per-person notification settings | StreamForge's personal channels (Pushover user key, Telegram chat id, email, ntfy topic, Discord webhook). |
| Radarr / Sonarr settings | StreamForge's instances. Adding the first of a kind sets the main one; the rest are extra instances. **4K** and **default** set where requests go. The main instance can't be deleted here. |
| Jobs | Run StreamForge's own background work (availability check, Plex watchlists, refreshing what's known about Sonarr/Radarr and the library). Schedules are kept as set, but StreamForge keeps its own timing. |
| Caches, logs, about | StreamForge's caches (flushing works), its audit log, and its version and counts. |
| Watch data | StreamForge's play history. |

## What's different from Seerr

- **Ratings**: StreamForge doesn't scrape Rotten Tomatoes or IMDb. For
  titles in your library, the media server's critic and community ratings
  are used; otherwise the answer is Seerr's "not found".
- **Library sync**: Seerr copies the library into its own database;
  StreamForge reads it live, so a "scan" just refreshes what it knows.
- **Settings StreamForge doesn't use** (network, Tautulli, metadata
  providers, which libraries are on, job schedules, hiding available or
  requested titles) are kept as saved so apps read them back, but they
  don't change anything.
- **The media server itself** (which Jellyfin or Plex server, its address)
  is changed in StreamForge's Settings, not through the API.
- **Password reset emails** aren't sent. An admin sends a StreamForge reset
  link (Settings → Access); its token also works with
  `POST /auth/reset-password/{token}`.
- **Linking a Jellyfin account** to another account isn't possible.
- Responses carry a few StreamForge extras (like `reason` and `route` on
  requests). Apps ignore what they don't know.

## Good to know

- **Off by default.** While it's off, `/api/v1` answers 404.
- **Backups** include the Seerr ids for people and titles, so apps keep
  seeing the same ids after a restore.
- **Every sign-in and change** made through the API goes in the audit log,
  marked "through the Seerr API".
