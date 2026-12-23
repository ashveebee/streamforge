# Notifications

StreamForge can tell you when something needs attention: a service goes down,
a disk fills up, a request is waiting, Kometa fails, and more.

## Add a channel

Go to **Settings → Notifications**, click **Add a channel**, and pick a type:

| Channel | What you need |
| --- | --- |
| **Discord** | A webhook URL: in Discord, Channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL |
| **ntfy** | A topic name, such as `streamforge-alerts`. Optionally your own server (default `https://ntfy.sh`) and an access token for protected topics |
| **Pushover** | Your user key, and an application token (create an application at pushover.net) |
| **Slack** | An incoming webhook URL: in Slack, Apps → Incoming Webhooks → Add to a channel |
| **Telegram** | A bot token from @BotFather, and the chat id to post in (a group's id starts with `-100`). Optionally a topic (thread) id |
| **Gotify** | Your Gotify server's address and an application token (Apps → Create application) |
| **Pushbullet** | An access token from pushbullet.com → Settings → Account. Optionally a channel tag |
| **Email** | The address to send to. Uses the mail server set up under [people's own notifications](#peoples-own-notifications) |
| **Webhook** | Any URL that accepts a JSON `POST`. Optionally a signing secret, which adds an `X-StreamForge-Signature` HMAC header |
| **Push** | Nothing: click **Push to this device** in the browser or installed app you want alerts on. Needs HTTPS |

Then tick the events that channel should hear about, and save. Each channel
has its own events, so you can send outages to ntfy and the weekly digest to
Discord, say. Use the switch to pause a channel without deleting it.

Webhook URLs, tokens and keys stay on the server. The browser only ever sees
that one is saved.

## Events

| Event | Sent when |
| --- | --- |
| **Service goes offline** | A service or media server stops answering |
| **Service back online** | It recovers |
| **Disk almost full** | A disk passes the alert level (set on the storage forecast card on **System Status**) |
| **Auto-import succeeded** | A stuck download was imported |
| **Import failed or gave up** | An import failed, or auto-import gave up |
| **Stalled download removed** | Stalled download cleanup removed something |
| **New request to approve** | Someone made a request in Seerr (or in Silo, when Silo's own requests are on) |
| **Problem reported** | Someone reported a problem with a title, or replied to their report (see [reporting problems](requests.md#reporting-problems)) |
| **Transcode and bandwidth alerts** | Too many transcodes, too much bandwidth, or a 4K file transcoding |
| **Weekly digest** | Every week: what was added and what people watched |
| **StreamForge update available** | A new release is out |
| **Kometa errors** | A Kometa run hit an error (needs [Kometa webhooks](kometa.md#part-1-run-reports-webhooks)) |
| **Kometa run finished** | A Kometa run ended, with what changed |
| **Titles leaving soon** | New titles went on the [Leaving soon](extras.md#leaving-soon) shelf |
| **Rule alerts** | A rule you made under **Settings → Rules** fired with a "notify" action |

## People's own notifications

These channels are for you, the admin. Everyone can also be told about their
own requests and problem reports by email, ntfy, Pushover, Telegram or
Discord: see [Beyond this browser](requests.md#beyond-this-browser).

## Push notifications on your phone

1. Open StreamForge over **HTTPS** (see the
   [install guide](install.md#5-reach-it-from-outside-reverse-proxy-or-tailscale)).
2. On iPhone and iPad, add it to the Home Screen first (Share → Add to Home
   Screen) and open it from there.
3. Go to **Settings → Notifications** and click **Push to this device**.
4. Choose the events in the **Push** channel.

**Approve or decline from the notification.** A push about a new request
has **Approve** and **Decline** buttons (where the browser shows buttons:
Android, Windows, macOS Chrome and Edge; iOS doesn't). The decision is made
in the name of the admin whose device it is and recorded in the audit log.
Each device's buttons work once and for a day; after the request has been
decided anywhere, they stop working.
