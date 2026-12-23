# Extras

Wrapped, movie night, leaving soon, following a request, Ask StreamForge,
what-if storage, smart pre-fetch and the wall display. Leaving soon, Ask,
pre-fetch and [metrics](automation.md#prometheus-metrics) are off until an admin
switches them on under **Settings → Extras**.

## Wrapped

**Stats → Wrapped**, or `/wrapped`. A year of watching on cards: hours, top shows
and movies, the longest binge, when and where it was watched, and a
personality. **Share** makes a picture in the browser; nothing is uploaded.

It's built from the plays StreamForge records itself, so it starts when you
installed StreamForge. See [Watch history and stats](watch-history-and-stats.md).
Everyone sees their own year. Admins can also pick the whole server or one person.

## Movie night

1. Open **Movie night**, pick who's watching and, if you like, the screen and
   the longest running time.
2. The others open **Movie night** on their phones, or scan the QR code. Someone
   you didn't pick can join with the code.
3. Swipe right for yes, left for no (the arrow keys work too). The first movie everyone says
   yes to wins. If there's none, you see which came closest.

Only movies nobody in the group has watched, and that all of them may see on the
media server, are offered. If you pick a screen, movies it's expected to play
without converting come first. Someone not coming? The person who started can
leave them out. A night ends by itself after 12 hours.

## Leaving soon

Titles nobody has watched for a long time go on a shelf that everyone sees, with
a countdown. **When the countdown ends, the title is removed and its files are
deleted.** There is no undo.

- **Preview** shows what fits your settings without changing anything. You get the
  preview before you can switch it on, too.
- Any member can press **Keep this**. That title won't come back on the shelf,
  unless an admin takes it off the keep list in the cleanup suggestions.
- Watching a title, requesting it or adding it to a watchlist also takes it off.
- Everything is checked again right before a title is removed. If StreamForge can't
  tell what people watched, nothing is removed.
- **Only when a disk is this full** only takes titles from a disk that's that full,
  and stops once there's room again.
- Switching it off empties the shelf.

It needs a media server that tells what everyone watched. Jellyfin needs an API
key for this, and Emby isn't supported. Subscribe to **Titles leaving soon** in
[Notifications](notifications.md) to hear about new ones.

## Where is it?

A requested title's page shows its journey: requested, approved, added,
searched for, found, downloading, in the library folder, ready to watch. If it's
stuck, it says why: not released yet, nothing suitable found, the download
stopped, and so on. When nothing suitable was found, admins can press **Why was
nothing picked?** This searches the indexers now and counts the reasons.

It follows requests made in StreamForge's own [request system](requests.md).

## Ask StreamForge

Press ⌘K / Ctrl+K and type a question, such as "why was last night's movie
choppy?" or "what haven't I seen under 90 minutes?".

Choose who answers under **Settings → Extras**:

- **Claude:** needs your own API key from the Claude Console; Anthropic bills you
  for use. The question, and whatever is looked up to answer it (such as titles,
  people's names and devices), is sent to Anthropic. Claude Opus needs an account that
  allows 30-day data retention. If it declines a question, another Claude model may answer.
- **Your own model:** any server that speaks the OpenAI chat API and supports
  tools, such as Ollama (`http://192.168.1.10:11434/v1`), LM Studio or vLLM.

It can only look things up, never change anything, and only sees what the person
asking may see. Answers can be wrong. Members can only ask if you allow it.

## What-if storage

On **System Status**, **What if?** estimates how much room you'd gain from 1080p
instead of 4K, encodes instead of full disc copies, or HEVC instead of H.264, and
how much longer each disk would last. Untick titles to see the difference.
The sizes are estimates based on your other files. Nothing is changed.

## Smart pre-fetch

When someone has only a few episodes left in a season, Sonarr searches for the
next one. Only aired episodes, only for series Sonarr is monitoring, and each season
once. Jellyfin needs an API key.

## Wall display

Open `/ambient` on a TV, tablet or spare monitor, signed in, and press **Full
screen**. It shows what's playing, what's arriving today and tomorrow, downloads,
service health and disks. The screen is kept awake where the browser allows it
(this needs HTTPS), and everything shifts a few pixels each minute to protect OLED screens.

It shows what the signed-in person may see. For a screen in a shared room,
sign in with a member account.
