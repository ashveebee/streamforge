# Requests

StreamForge can handle requests itself: people ask for movies and series, an
admin approves them (or they're approved straight away), StreamForge adds them
to Sonarr or Radarr, and it tells the person who asked once the files are
there. You don't need Seerr, though StreamForge still works with Seerr, and
with Silo's own requests, if you prefer those.

## Turn it on

Go to **Settings → Requests** and switch on **StreamForge requests**, like
any other service. Only one request system is on at a time:

- Switching **StreamForge requests** on switches **Seerr** off (its details
  are kept, so you can still import from it). The **requests API for apps**
  is switched on with it, and off again when StreamForge requests are off.
- Switching **Seerr** on (its switch, or saving its details) switches
  StreamForge requests off.
- When Silo is your media server and both are off, Silo's own requests are
  used.

Change anything in the card, then click its one **Save** button at the
bottom (it stays in view while there are unsaved changes). New installs
choose at setup, in **Set up your apps**.

Once it's on, **Requests** moves into the main menu, with a count of requests
waiting for approval.

Members (people who aren't admins) need the **Requests** page turned on in
**Settings → Access** to make requests.

## Asking for something

- **Search** (⌘K or `/`): titles you don't have yet show a **Request** button.
  Series requested this way get every missing season.
- **A title's page:** **Request** opens a short form. For a series, tick the
  seasons you want; seasons that are already available or requested can't be
  picked. **Request in 4K** appears when 4K requests are allowed for you. The
  form also shows how much of your quota is left.

A title that's already available, already wanted in Sonarr or Radarr, or
already requested can't be requested again, so nobody asks twice.

## Approving

Waiting requests are listed on the **Requests** page and the dashboard's
Requests widget, with **Approve** and **Decline**. Admins can also be alerted:
subscribe a channel to **New request to approve** in **Settings →
Notifications**.

**Approve straight away for** skips the wait for:

- **Admins only** (default): an admin's own requests.
- **Admins and trusted people**: also the people you mark as trusted.
- **Everyone**: every request.

**Trusted people** is a list of everyone who has watched or requested
something. Trusted people also skip quotas.

### Choosing the quality profile

Like Seerr, a request can say where it goes and in what quality:

- **When requesting**, people allowed to choose see **Where it goes and in
  what quality** in the request form: the Sonarr or Radarr **instance** (when
  you have more than one), the **quality profile** (for example HD-1080p or
  Ultra-HD) and the **root folder**, starting on that instance's defaults.
  Who can choose is set under **Who can choose the quality profile**: admins
  only, admins and trusted people, or everyone (the default on new installs).
  People who can't choose still see the instance, profile and folder their
  request will use.
- **When approving**, admins can click **Change** on a waiting request to pick
  a different instance, profile or folder, then approve.

The chosen profile is shown next to each request. Requests without a choice
use the profile and root folder last used for that instance.

### What approving does

StreamForge adds the title to Sonarr or Radarr with the quality profile and
root folder last used for that instance (the same ones the **Add to Radarr**
dialog remembers), and starts a search:

- **Movies** are added monitored, or monitored and searched for again if
  they're already in Radarr.
- **Series** are added with **only the requested seasons monitored**, so
  asking for season 2 doesn't download seasons 1 to 9. If the series is
  already in Sonarr, those seasons are switched on and searched for.

If Sonarr or Radarr refuses (a missing root folder, for example), the request
is marked **Failed** with the reason, and **Retry** sends it again.

## Following it until it's ready

Every two minutes StreamForge checks approved requests:

- **While downloading:** the Requests page and the person's own page show
  progress from Sonarr or Radarr's queue: queued, downloading with percent and
  time left, importing, or what's wrong if it's stuck.
- **When the files are there** (a movie's file, or every aired episode of the
  requested seasons), the request becomes **Available**. The person who asked
  gets a notification on every device where they turned it on. Admins can
  subscribe a channel to **A request is ready to watch**.

People turn notifications on from **Request → Tell me when it's ready**, or on
their own page (click your name) under **My requests**. These are personal:
each person only hears about their own requests, including if one is
declined. Notifications need HTTPS, and on iPhone
StreamForge must be added to the Home Screen first.

People can also **cancel** their own requests while they're still waiting,
and **change** which seasons a waiting series request asks for.

### Beyond this browser

On their own page, under **Account → Notifications**, people can also be told
by **email**, **ntfy**, **Pushover**, **Telegram** or a **Discord** webhook,
and choose what they hear about: something they asked for is ready, a request
was declined, or someone answered a problem they reported. **Send a test**
checks it works.

Admins provide what's shared in **Settings → Notifications → People's own
notifications**: the mail server (SMTP), a Telegram bot token, a Pushover
application token, and which ntfy server topics are on (ntfy.sh unless you
run your own). People only enter their own address, chat id, user key or
topic. ntfy and Discord work without any admin setup.

### When "ready" means ready

**A request is done when** decides when people are told: when **the media
server has it** (the default: they can press play straight away), or as soon
as **Sonarr/Radarr has the files**.

### Declining with a reason

**Decline** asks for an optional reason. The person who asked sees it on their
page and in their notification.

## Quotas

Under **Quotas**, set how many **movies** and how many **seasons of series**
each person can request **every N days**. 0 means no limit. Declined and
failed requests don't count. Admins and trusted people have no quota.

### Per-person rules

**Per-person rules** override everyone's settings for one person: what's
**approved straight away** for them (movies, series, both or nothing),
whether they can ask for **4K**, whether they **choose the quality** profile,
**their own quota**, or **can't request** at all. Anything left on "as
everyone" follows the main settings.

Series can also have their own approval rule: **Approve series straight away
for**, since a series usually takes much more space than a movie.

## 4K

To take 4K requests, add your 4K Radarr or Sonarr as an extra instance
(**Settings → Library apps**, under Radarr or Sonarr), then:

1. Under **Where requests go**, pick it for **4K movies** or **4K series**.
2. Under **Who can ask for 4K**, choose who gets the **Request in 4K** switch.

A 4K request is separate from a normal one, so the same title can be asked
for in both.

**Where requests go** also chooses which instance normal requests use, if you
have more than one.

## Routing rules

**Routing rules** send some requests somewhere other than the defaults. Each
rule matches on any of some **genres** (as Sonarr/Radarr name them, e.g.
Anime, Animation), **TMDB keywords** (needs a TMDB key) and **original
languages** (e.g. Japanese), optionally only for 4K, and sets the
**instance**, **quality profile**, **root folder** and **tags** to use.

A rule can also be for some people only (pick them in the rule).

For example: series in the Anime genre or in Japanese → Sonarr's
`/media/anime` folder with the `anime` tag. The first rule that matches wins.
Choices someone makes in the request dialog (if they're allowed to choose)
come before rules. The request list shows which rule was used.

## Hiding titles

On a title's page, admins can **Hide from requests**. Nobody can request it
any more and it's left out of Discover and search suggestions. **Hidden
titles** in the request settings lists them, with **Allow** to undo.

## Watchlists

Everyone has a **watchlist**: **Watchlist** on a title's page adds it, and
**Watchlist** on their own page shows it. Two options there:

- **Request what I add**: adding a title requests it too (StreamForge's own
  requests only).
- **Bring in my Plex watchlist** (people who sign in with Plex): every half
  hour, new titles on their Plex watchlist are added (and requested, with the
  option above on).

## Reporting problems

**Report a problem** on a title's page (once it's in the library) tells the
admins what's wrong: picture, sound, subtitles, a missing or wrong episode,
or something else, for the whole title or one season or episode. Admins get
the **Problem reported** notification (pick it for a channel in Settings →
Notifications), and the menu shows how many are open.

Problems works with whichever request system is on. With **Seerr**, reports,
replies, resolving and reopening go to Seerr's own issues, in each person's
linked Seerr account, so they show up in Seerr too. The same goes for the
**Requests** page: it's in the main menu for StreamForge requests, Seerr and
Silo alike. With no request system on, **Problems** and **Report a problem**
are hidden.

The **Problems** page has a short conversation for each report. Admins reply
and **mark it resolved**; the person who reported it hears about replies and
when it's fixed, and can close their own report. People only see their own
reports.

## Moving over from Seerr

With Seerr connected, **Import from Seerr** copies every Seerr request into
StreamForge, with who asked, when, which seasons, 4K, and how far it got
(waiting, approved, declined, failed or available). People are matched by
their Jellyfin user or Plex account, so imported requests show up on their
own page.

Seerr isn't changed, and running the import again skips requests already
imported. A gentle way to switch:

1. Import, so the history carries over.
2. Set **Request system** to **StreamForge requests**. Seerr is switched off
   in StreamForge, but its details are kept, so you can still import later.
3. Keep Seerr itself running for a while if people still use its link, then
   remove it when you're ready.

## StreamForge accounts

People who don't have an account on your media server (a friend, a
relative) can still make requests with a **StreamForge account**.

### Inviting someone

1. Go to **Settings → Access → StreamForge accounts**.
2. Under **Invite someone**, optionally say who it's for, choose how long the
   link works (1 to 30 days), and click **Create invite link**.
3. Copy the link and send it however you like.

The link works **once**. Opening it shows a short form: their name, a
username (3 to 32 letters, numbers, dots, dashes or underscores) and a
password of at least 10 characters. They're signed in straight away.
Unused links are listed under **Invite links not used yet**, where you can
revoke them.

### Signing in

The sign-in page shows **Sign in with a StreamForge account** once at least
one account exists. It works with any media server, including Plex. Accounts
can turn on two-factor sign-in on their own page, like everyone else.

### What these accounts can do

Only make requests:

- **Discover**, **search** (⌘K: titles to request, not your library) and
  **title pages**,
- **their own page**: their requests (cancel waiting ones), personal "ready to
  watch" notifications, their signed-in devices, two-factor sign-in and
  **changing their password**.

They can't see what's playing, the library, stats, anyone's history, your
apps, the Requests page or Settings. The server enforces this with a fixed
list of what these accounts may call, so new pages stay closed to them.

Requests from these accounts need **StreamForge's own requests** to be in
use: they have no Seerr or Silo account to request with. Quotas,
auto-approval for trusted people and 4K apply to them like anyone else.

### Managing accounts

Each account is listed with when it joined and last signed in:

- **Disable** signs them out at once and stops them signing in, until you
  **Enable** them again.
- **Reset password** makes a reset link (works once, for 2 days) to send
  them. Using it signs them out everywhere else.
- **Remove** deletes the account. Their requests stay in the history.

**StreamForge accounts can sign in** switches all of them off (and signs
them out) in one go.

Passwords are stored with scrypt, never in plain text, and you never see
them. Every invite, sign-in, password change and admin action goes in the
audit log.

## Discover

The **Discover** page (in the main menu) is for finding something new:

- a banner for what's trending this week,
- **Picked for you** and **Because you watched …**: suggestions from what
  you've actually watched (see below),
- **Because you asked for …**: titles like the last thing you requested,
- **Trending**, **Popular movies** and **Popular series**, **Coming soon to
  cinemas**, **Series on the air**, and the **top rated** of each, with
  **See all** for the full list, and
- **Studios** (Marvel Studios, Pixar, A24, Studio Ghibli, …) for movies and
  **Networks** (Netflix, HBO, Disney+, Apple TV+, …) for series, with their
  logos. With a TMDB key, **Find a studio** searches every studio on TMDB.
- **Genres**, for movies or series.

The **All / Movies / Series** switch at the top filters the whole page: every
list, "because you asked for …", studios or networks, and genres.

Also on Discover:

- **Recently added**: what's arrived in Sonarr and Radarr lately.
- **Your own rows** (TMDB): in **Settings → Requests → Discover
  rows**, add rows like "Christmas films" or "Anime" from a TMDB keyword,
  genre, years and order.
- **Browse and filter** (TMDB): movies or series by genre, years, original
  language and rating, most popular, highest rated or newest first. Genres
  open here too.
- **Collections**: a movie that's part of a series (every Toy Story, say)
  links to the whole collection, with **Request the missing films**.
- **People**: cast on a title's page opens the person's page: who they are
  and everything they're known for, each title marked and requestable.

Every poster shows whether the title is **In library**, **Partly** there (some
seasons), or **Requested**. Anything else has a **Request** button. A series
requested from a poster gets every missing season; open its page to pick
seasons or ask for 4K.

### Picked for you

With TMDB, Discover suggests titles from **your own watch history**: what you
played on your media server over the last year, recent plays counting most.
A movie counts once; a series counts more the more episodes you watched.
StreamForge pools TMDB's recommendations for each of those, so a title that
several things you watched point to comes first. Under each poster is the
title that led to it ("Because you watched …").

- **Picked for you** mixes everything; up to two **Because you watched …**
  rows follow, one per title you've watched most lately.
- Only titles you can still ask for are suggested: nothing already in the
  library, already requested, blocked, or that you've watched.
- Everyone gets their own picks. They're worked out again every hour.
- Titles are matched by their TMDB id, so plays of something StreamForge
  can't match to a title page aren't used. Without a TMDB key (Discover
  from Seerr) these rows don't show.

### Hide what you already have

The menu next to **Browse and filter** chooses what Discover lists:

- **Show everything** (marked as in the library, requested and so on),
- **Hide what's in the library**, or
- **Hide library and requested**.

Series that are only partly there always show, since a missing season is
still worth asking for. The choice is saved for your account, on every
device, and applies to every list, genre, studio and Browse and filter.
Collections, people's pages and **Recently added** always show everything.
Admins choose the default for everyone else in **Settings → Requests →
Discovery → Discover hides by default**.

Discover needs one of these:

- **TMDB.** StreamForge has a TMDB key built in, like Seerr, so Discover
  works straight away; there's no key to add. In **Settings → Requests →
  StreamForge requests → Discovery**, choose a **language** for titles and
  overviews and a **country** for release dates and what's coming soon,
  both from TMDB's own lists. Building the image yourself? Set
  `TMDB_API_KEY`, or pass `--secret id=tmdb_key,src=<file>` to
  `docker build`. With TMDB, title pages also get full details, cast,
  trailers and **More like this** without Seerr.
- **Seerr**, connected: Discover uses Seerr's lists (without the top rated
  rows or "because you asked for …").

People see Discover when they can make requests: admins, and members given
the **Requests** page.

## Request apps

Request apps such as Moonfin can use StreamForge's requests: see the
[requests API for apps](app-api.md).

## Good to know

- **No TMDB key needed:** titles, posters and seasons come from Sonarr and
  Radarr's own lookup.
- **Every approval, decline, cancellation, import and settings change** goes
  in the audit log.
- **Backups** include reports, their conversations and watchlists, along
  with requests.
