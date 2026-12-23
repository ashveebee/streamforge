# StreamForge guides

Step-by-step guides for setting up and using StreamForge. The
[README](../../README.md) has the feature overview; these go into the detail.

| Guide | What it covers |
| --- | --- |
| [Install and configure](install.md) | Docker Compose, first-run setup, connecting each service, Docker networking, reverse proxies and Tailscale, updating and backups |
| [Unraid](unraid.md) | Installing from the Unraid template: appdata, PUID and PGID, the media path for the Storage card, addresses for your other containers, GPU stats, reverse proxies and updates |
| [Media servers: Jellyfin, Plex, Emby and Silo](media-servers.md) | Choosing Jellyfin, Plex, Emby or Silo, running more than one, finding a Plex token, what works on each |
| [Kometa](kometa.md) | Run reports through webhooks, and making collections from StreamForge: mounting the config folder, wiring up `collection_files`, every collection option, troubleshooting |
| [Sonarr and Radarr](sonarr-radarr.md) | Connecting instances (including 4K and anime instances), adding titles one at a time or in bulk, every add option, freeing up space |
| [Watch history and stats](watch-history-and-stats.md) | How plays are recorded, the Watch history page, Stats, filtering by server, who's watched a title, privacy |
| [Configure apps](configure.md) | Changing Sonarr, Radarr, Prowlarr, Bazarr, download client and media server settings from StreamForge: previews, undo, the release tester, copying profiles, importing custom formats |
| [Requests](requests.md) | StreamForge's own request system: turning it on, approvals, quotas, 4K, seasons, telling people when it's ready, moving over from Seerr |
| [Requests API for apps](app-api.md) | Letting request apps such as Moonfin use StreamForge's requests: turning it on, Moonfin setup, signing in, what's included |
| [Extras](extras.md) | Wrapped, movie night, leaving soon, following a request, Ask StreamForge, what-if storage, smart pre-fetch and the wall display |
| [Automation](automation.md) | Home Assistant over MQTT, Prometheus metrics, personal API tokens for scripts, and calendar feeds |
| [Notifications](notifications.md) | Discord, Slack, Telegram, ntfy, Pushover, Gotify, Pushbullet, email, webhooks and browser push, and which events you can subscribe to |

Something missing or wrong? [Open an issue](https://github.com/ashveebee/streamforge/issues).
