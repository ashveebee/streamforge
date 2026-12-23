# Automation: Home Assistant, metrics, API tokens and calendars

StreamForge can be driven from outside: Home Assistant over MQTT,
Prometheus metrics, scripts with a personal API token, and any calendar app through a calendar address.

## Home Assistant (MQTT)

**Settings → System → Home Assistant (MQTT).** You need an MQTT broker that
Home Assistant uses, such as the Mosquitto add-on, with the MQTT integration
set up in Home Assistant.

1. Enter the broker's address, such as `mqtt://homeassistant.local:1883`
   (`mqtts://` for TLS on port 8883), and a username and password if your
   broker asks for one. **Test** checks it without saving.
2. Switch on **Connect to the broker** and save.

A **StreamForge** device appears in Home Assistant (Settings → Devices &
services → MQTT) with:

| Entity | What it shows or does |
| --- | --- |
| Streams | Streams playing now (not paused); the `now_playing` attribute says who's watching what |
| Transcodes | Streams converting video |
| Streaming bandwidth | Mbit/s across streams |
| Download speed, Upload speed | Totals across your download clients |
| Active downloads | Downloads in progress |
| Requests waiting | Requests waiting for approval (when a request system is set up) |
| Services offline | How many services and download clients are down |
| One connectivity sensor per service | On while that service answers |
| One sensor per volume | How full it is, in % |
| Downloads paused (switch) | Pauses or resumes every download client |
| Clean up stalled downloads (button) | Runs the stalled-download cleanup |
| Search for missing (button) | Asks every Sonarr and Radarr to search for missing items |
| Scan libraries (button) | Scans Jellyfin's libraries (Jellyfin only) |

State is sent every 30 seconds (you can change it) and straight after a
command. If StreamForge stops, the device shows as unavailable. Commands from
Home Assistant are recorded in the audit log as *Home Assistant*.

**Topics.** StreamForge publishes to `streamforge/state` (one JSON document)
and `streamforge/status` (`online`/`offline`), and listens on
`streamforge/<entity>/set` and `streamforge/<entity>/press`. Discovery goes to
`homeassistant/…`. Both prefixes can be changed in Settings.

An automation example: pause downloads when the living-room TV starts playing.

```yaml
automation:
  - alias: Pause downloads while watching
    triggers:
      - trigger: numeric_state
        entity_id: sensor.streamforge_streams
        above: 0
    actions:
      - action: switch.turn_on
        target:
          entity_id: switch.streamforge_downloads_paused
```

StreamForge's own **Rules** can do the same without Home Assistant (see
Settings → Rules: "Pause downloads while people watch").

## Stream policies

**Settings → Access → Stream policies** sets house rules for streaming. Each
policy covers everyone (leave people out with **Except**) or only the people
you pick, from those StreamForge has seen play, and has any of:

- **Curfew:** no streaming between two times, every day, on weekdays or at
  weekends. Overnight windows such as 22:00–06:00 work.
- **Streams at once per person:** the oldest streams keep playing; newer ones
  are over the limit.
- **Streams away from home per person:** counts streams from public
  addresses. Behind a reverse proxy the media server has to see the viewer's
  real address (Jellyfin: Networking → Known proxies).

A stream that breaks a policy always alerts admins (the **Playback alert**
notification event). It can also get a message on the screen, or a message
and then be stopped after the grace period you choose. Plex can't show
messages, so there the message becomes the reason shown when a stream is
stopped. StreamForge checks every 30 seconds; the section lists what it did
recently.

## Prometheus metrics

**Settings → Extras → Prometheus metrics.** Switch on **Offer metrics** and copy the
token, which is shown once. Then add StreamForge to `prometheus.yml`:

```yaml
scrape_configs:
  - job_name: streamforge
    authorization:
      credentials: YOUR_TOKEN
    static_configs:
      - targets: ['192.168.1.10:3000']
```

Use the address and port you open StreamForge on (and `scheme: https` behind a
proxy). Metrics start with `streamforge_` and cover streams, bandwidth,
downloads, disks and service health. They never hold names of people or titles.

## Personal API tokens

On your page (click your name → **Account**), **API tokens → Make token**.
Copy it straight away: it is shown once. Send it with each request:

```bash
curl -H "Authorization: Bearer sf_…" https://streamforge.example.com/api/jellyfin/now-playing
```

- A token acts as you, with your access as it is when the token is used.
- **Read only** tokens can only make GET requests. Choose **Can make
  changes** for tokens that approve requests, pause downloads and so on.
- A token can never make other tokens, sign in or out, or restore a backup.
- Only a hash of each token is stored. Remove a token from your page, or an
  admin can revoke anyone's in **Settings → Access → Personal tokens**.
- Jellyfin sign-ins need the Jellyfin API key in Settings, because a token
  acts through it. Emby and Silo sign-ins can't make API tokens yet.

## Calendar feeds

On your page (**Account** tab), **Calendar → Make a calendar address**, then
paste the address into your calendar app:

- **Google Calendar:** Other calendars → **From URL**.
- **Apple Calendar:** File → **New Calendar Subscription**.
- **Outlook:** Add calendar → **Subscribe from web**.

The calendar has the episodes and movie releases of what you asked for
(StreamForge's own requests). People who can see Sonarr or Radarr can choose
**Everything Sonarr and Radarr expect** instead. Episodes appear at their air
time; movie releases (in cinemas, digital, physical) as all-day events.
Calendar apps refresh it every hour or so.

Anyone with the address can read that calendar, so keep it to yourself; remove
it from your page to stop it working.
It also stops working when your account is removed or can no longer sign in
(checked every 15 minutes).
