<div align="center">

<img src="public/icon-192.png" width="76" height="76" alt="">

# wspbot

**Tag it. It answers.**

A WhatsApp bot that earns its place in a group chat. It searches when being wrong would matter,
remembers what you tell it to, makes the sticker, keeps the list — and posts a digest of
everything you missed.

[**wspbot.crafter.run**](https://wspbot.crafter.run) · built by [Jibaru](https://jibaru.dev) of
[Crafter Station](https://crafter.run), in Lima

`Next.js 16` · `TypeScript` · `Postgres` · `OpenAI` · `ffmpeg` · self-hosted

**Open source, both halves.** ⭐ [`Jibaru/wspbot`](https://github.com/Jibaru/wspbot) — this bot ·
⭐ [`crafter-station/wapi`](https://github.com/crafter-station/wapi) — the WhatsApp gateway it runs on

</div>

---

```
you   → @wspbot record that we need to create a calendar schedule
bot   → Noted.
       …days later, after a redeploy…
you   → @wspbot what were we going to build?
bot   → A calendar schedule.
you   → @wspbot forget that
bot   → Done.
```

|  |  |
| --- | --- |
| **What it is** | One Next.js container: a webhook that answers WhatsApp, and a dashboard that decides what it may do |
| **Abilities** | 29 switchable features over 60 model tools, plus 3 that are always on |
| **Storage** | Postgres, 27 tables — memory, history, stickers, schedules, supporters, roadmap, spend |
| **Runs on** | A Dokploy VPS behind Traefik, alongside the WhatsApp gateway it talks to |
| **Guarded by** | 22 check scripts that exercise the real thing rather than asserting about it |

## Contents

**Understand it** — [Architecture](#architecture) · [The life of one message](#the-life-of-one-message) · [Layout](#layout) · [Notes on the wapi integration](#notes-on-the-wapi-integration)

**Run it** — [Setup](#setup) · [Pointing wapi at it](#pointing-wapi-at-it) · [Staying connected](#staying-connected) · [Tuning](#tuning) · [Checks](#checks)

**Use it** — [The landing page](#the-landing-page) · [The dashboard](#the-dashboard) · [Signing in](#signing-in) · [When it replies](#when-it-replies)

**What it can do** — [Removals](#removing-somebody-from-a-group) · [GitHub](#github) · [Chiming in](#chiming-in) · [Put things in the chat](#what-it-can-put-in-the-chat) · [Stickers](#stickers) · [Rendering HTML](#rendering-html) · [Screenshots](#a-picture-of-a-real-page) · [Memory](#memory) · [The checklist](#the-checklist) · [Reactions](#reactions) · [Scheduled reminders](#scheduled-reminders) · [Scheduled summaries](#scheduled-summaries) · [Notion](#notion) · [Google Sheets](#google-sheets) · [YouTube](#youtube) · [Crafter Signals](#crafter-signals) · [Knows what it is](#what-it-knows-about-itself)

**Keep it honest** — [Rate limiting](#rate-limiting) · [Usage and cost](#usage-and-cost) · [Moving context between groups](#moving-context-between-groups)

**Chip in** — [What wapi is](#what-wapi-is) · [Supporters](#supporters) · [The roadmap](#the-roadmap) · [Open source, and the bill](#open-source-and-the-bill)

## Architecture

**wapi has no endpoint that lists received messages.** Inbound exists only as a webhook push, and
that single fact shapes everything: there is nothing to poll, so the whole app hangs off one route
handler that has to be publicly reachable — which is exactly what deploying gives you.

Two halves that share almost nothing. The webhook takes messages and answers them; the dashboard
configures what the bot is allowed to do. The only thing passing between them is a table of
switches.

```mermaid
flowchart LR
    WA(["WhatsApp<br/>groups"])
    BROWSER(["Browser"])
    OPENAI(["OpenAI<br/>model · vision · speech · images<br/>web search"])
    EXT(["Notion · Google Sheets · GitHub"])

    subgraph gw["wapi · self-hosted gateway, same VPS"]
        SESSION["session<br/>push only, never polled"]
    end

    subgraph app["wspbot · Next.js container"]
        direction TB
        HOOK["POST /api/wapi/webhook<br/>verify · ack · work in after"]
        GATE["mentions<br/>is this message for me?"]
        LIMIT["rate limit<br/>before anything costs money"]
        REC["recorder<br/>untagged, recorded groups only"]
        AGENT["agent<br/>system prompt + 50 tools"]
        TIMERS["timers<br/>session 2m · reminders 30s · digests 1m · chime-ins 1m"]
        FEAT["features<br/>26 switches own every tool<br/>read from Postgres every turn"]
        FF["ffmpeg · Chromium<br/>stickers · voice · video · rendering"]
        PROXY["proxy.ts<br/>gates every page but the root"]
        PAGES["landing · /dashboard"]
    end

    PG[("Postgres<br/>27 tables")]

    WA -->|"every message"| SESSION
    SESSION -->|"signed webhook"| HOOK
    HOOK --> GATE
    GATE -->|"tagged"| LIMIT
    GATE -.->|"untagged"| REC
    LIMIT --> AGENT
    FEAT -.->|"which tools, which prompt"| AGENT
    AGENT --> OPENAI
    AGENT --> FF
    AGENT --> EXT
    AGENT -->|"reply · media · reaction"| SESSION
    SESSION --> WA

    BROWSER --> PROXY --> PAGES
    PAGES -->|"switches · quotas · schedules"| PG
    AGENT <--> PG
    REC --> PG
    TIMERS --> AGENT
    TIMERS -->|"reconnect · digest"| SESSION
```

### The life of one message

The two properties worth knowing are both in the first few lines of the handler: the signature is
verified against the **raw body** before anything parses it, and the delivery is acknowledged
**before** the work starts. wapi retries on any non-2xx, and a model turn takes seconds — so a
handler that keeps the connection open turns one message into several.

```mermaid
sequenceDiagram
    autonumber
    participant P as Someone in a group
    participant W as wapi
    participant H as webhook route
    participant DB as Postgres
    participant AI as OpenAI

    P->>W: @wspbot what did I miss?
    W->>H: signed POST
    H->>H: verify HMAC over the raw body
    H-->>W: 200 — immediately
    Note over H,AI: everything below runs in after(), off the response
    H->>DB: claim the message id — deliveries retry
    H->>DB: is this sender within their quota?
    H->>DB: features, memory, checklist, reminders, stickers
    H->>AI: prompt + only the tools that are switched on
    AI-->>H: an answer, or a tool call
    H->>W: send text, media, or a reaction
    W->>P: the reply
    H->>DB: record tokens and estimated spend
```

## The landing page

`/` is public, and the only page that is. It is built to
[Crafter Station's brand system](https://brand.crafter.run): forged gold as the sole accent,
obsidian and titanium at rest, Geist throughout.

Their motion rule — *motion reveals state, never decorates* — is treated as a constraint rather
than a slogan. The hero stages a conversation the way one actually happens, a message at a time
with the bot answering after; nothing floats or parallaxes; and the only thing that keeps moving
is the status dot, because it reports something true. It is all CSS, so it works with JavaScript
off, and `prefers-reduced-motion` turns the whole thing off including the dot.

The Crafter Station mark is the real artwork, reproduced from the brand system rather than
redrawn — their forbidden list ends with "replace with similar marks". It appears as the
horizontal lockup in the footer, beside the wordmark in the nav, and on its own as the group
avatar, which is what the system reserves the bare mark for.

The capability grid is read from `lib/features.ts` rather than written out again, for the same
reason `lib/about.ts` is: a landing page quietly advertising an ability that was removed is the
same rot in a nicer typeface.

## The dashboard

Same look as the landing page — forged gold on obsidian, Geist throughout — because it is the
same product. There is one theme rather than a light and a dark: the brand's resting state is
obsidian, and a dashboard read beside the front door is better off matching it.

Fourteen sections under `/dashboard`, each behind the sign-in:

| | |
| --- | --- |
| `/dashboard` | Session, counts, spend |
| `/dashboard/features` | Switch abilities on and off |
| `/dashboard/limits` | Per-person rate limits |
| `/dashboard/stickers` | The shared library — rename, delete |
| `/dashboard/memory` | What it has been told to remember |
| `/dashboard/reminders` | Everything scheduled, across every chat |
| `/dashboard/summaries` | Scheduled digests of a group |
| `/dashboard/chime` | Groups it may speak in unprompted |
| `/dashboard/leaderboard` | Where we stand in the vote, and who gets told |
| `/dashboard/github` | The connected account, what it may write, and where |
| `/dashboard/supporters` | Who has chipped in, and the Buy Me a Coffee sync |
| `/dashboard/roadmap` | What to build next, and the votes behind it |
| `/dashboard/move` | Move a group's context into another group |
| `/dashboard/usage` | Tokens and spend, broken down by model and kind |

**A switch is real, not cosmetic.** Turning something off withdraws its tools *and* deletes the
part of the system prompt that describes them, on the very next message — no deploy, no restart,
nothing cached. Both halves matter: a model told about `send_voice_note` but not given it will
promise a voice note and fail to send one, which reads as the bot being broken rather than as the
feature being off.

`lib/features.ts` is the single registry behind all of it. One entry per ability, naming the
tools it owns, and it drives three things at once: the switches on the page, which tools a turn
is given, and the sentence the bot says when someone asks what it can do. That last one used to
be hand-written prose in a file nobody renders, so it rotted — the bot kept offering things that
had been removed.

Two checks guard the arrangement, because neither failure shows up in a typecheck:

```bash
npm run features-check   # every tool belongs to a switch, and every switch does something
```

A tool no feature owns can never be switched off. A feature owning no tools that nothing reads is
a switch that stores a row and changes nothing. Both fail the check.

## Signing in

The dashboard shows the chats' memories, the sticker library, the WhatsApp identity behind the
session and what it has all cost, so it is not readable by anyone who knows the URL.

**The password is stored only as a bcrypt hash** (`ADMIN_PASSWORD_HASH`); the plaintext exists
nowhere on the server. bcrypt runs *only* at sign-in — it is slow by design, which makes it a good
password hash and a bad thing to run on every page view. Afterwards a **signed cookie** carries
the session: HMAC-SHA256 over its own expiry, verified in microseconds.

The failure message is the same for a wrong username and a wrong password, and bcrypt runs
against a dummy hash even when the username is unknown — otherwise the response comes back
measurably faster and says the same thing in timing.

`proxy.ts` gates the pages. **Its matcher deliberately excludes `/api/`**: wapi calls the webhook
and Notion calls the OAuth callback, and neither carries a cookie — gating them would silently
stop the bot receiving messages. With no `AUTH_SECRET` set it fails *shut*, returning 503 rather
than letting anyone in.

```bash
ADMIN_USER=jibaru
ADMIN_PASSWORD_HASH=JDJiJDEyJC4uLg==   # base64 of the bcrypt hash — see below
AUTH_SECRET=...   # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

```bash
node -e "console.log(Buffer.from(require('bcryptjs').hashSync(process.argv[1],12)).toString('base64'))" 'your-password'
```

**The hash is stored base64-encoded**, and the reason is worth knowing because it fails silently.
A bcrypt hash contains `$`, and Docker Compose interpolates `$NAME` in environment values. `$2b`
and `$12` survive — a variable name cannot start with a digit — but a salt usually starts with a
letter, so the rest of the hash is read as a variable name and replaced with nothing. The
container gets `$2b$12`: long enough to look configured, useless to compare against. Every
sign-in then fails as "wrong password", with nothing anywhere explaining why.

Base64 has no `$`, so nothing can eat it. A raw hash is still accepted — convenient locally,
where Next reads `.env` directly and no interpolation happens.

## Setup

```bash
npm install
cp .env.example .env      # then fill it in
npm run dev
```

| Variable | Where it comes from |
| --- | --- |
| `OPENAI_API_KEY` | platform.openai.com/api-keys |
| `DATABASE_URL` | any Postgres. Tables are created on first request. |
| `WAPI_API_KEY` | wapi dashboard → the **session's** page |
| `WAPI_WEBHOOK_SECRET` | same page |
| `WAPI_PAT` + `WAPI_SESSION_ID` | *optional* — dashboard **Tokens** page. Only used to reconnect a dropped session. |

> The session API key and the account-level Personal Access Token both go on
> `Authorization: Bearer` and are **not** interchangeable. Messaging needs the session key;
> reconnecting a dropped session needs the PAT, which is the only reason this app takes one. If
> you see a `403` rather than a `401`, you have the wrong token *type* — that is what a 403
> means here.
>
> The PAT grants control of every session on the account, so leaving it unset is a legitimate
> choice: the bot behaves identically until the session drops, at which point it logs that it
> cannot reconnect instead of doing so.

## Staying connected

The WhatsApp session drops on its own — usually when the wapi stack it lives in restarts, which
takes the socket down with it. Until something reconnects it the bot is silently deaf: the app
is up, the webhook is registered, and nothing arrives.

Two triggers, because neither is enough alone:

- the **`session.status` webhook**, which reacts within a second — but only arrives if wapi is
  alive to send it, which is precisely not the case when wapi is what restarted;
- a **watchdog** that checks every two minutes from `instrumentation.ts`, catching the restart
  case a little later. This is a long-lived container, not a serverless function, so a plain
  interval is a real thing here and no external scheduler is needed.

Neither trusts what prompted it: both call `GET /api/status` and do nothing if the session is
actually fine — the webhook payload is undocumented, and a stale "disconnected" would otherwise
reconnect a healthy session. Attempts are spaced a minute apart and give up after five
consecutive failures, since the usual cause of a persistent failure is a session needing its QR
scanned again, which retrying cannot fix.

## Pointing wapi at it

Deploy first — the webhook needs a public URL. Then register it once, using your PAT (from the
dashboard's **Tokens** page) and your session id:

```bash
curl -X PUT "https://api.wapi.crafter.run/api/whatsapp-sessions/$SESSION_ID" \
  -H "Authorization: Bearer $WAPI_PAT" \
  -H 'Content-Type: application/json' \
  -d '{"webhook_url":"https://your-app.example.com/api/wapi/webhook",
       "webhook_enabled":true,
       "webhook_events":["messages.received"]}'
```

Or paste the same URL into the session's page in the dashboard. An empty `webhook_events` array
means *send everything*.

**Developing locally?** wapi still has to reach you, so you need a tunnel:
`cloudflared tunnel --url http://localhost:3000` (or ngrok), then register that hostname the
same way. This is the only reason a tunnel ever enters the picture — deployed, it doesn't.

## When it replies

- **Groups** — when `@`-tagged, or when someone replies to one of its messages.
- **Replies carry their target.** Tag it in a reply and it reads the message you replied to —
  the text, and the image itself if there was one. "@bot what does this say?" pointed at a
  screenshot works, because the picture is passed to the model rather than described.
- **Stickers** — collected silently in any group, without a tag. See below.
- **Direct messages** — ignored. A one-to-one chat has no tagging convention, so answering
  there means answering everything sent to it. Set `BOT_REPLY_TO_DMS=true` if you want that.

Tags are matched against both spellings of the bot's identity: its phone JID and its LID.
WhatsApp increasingly addresses people by LID, and a LID is not derivable from a phone number,
so both are checked rather than converted.

Everything else is dropped silently, which is what makes it tolerable in a busy group.

## What it can put in the chat

Beyond text, the bot decides for itself when one of these fits — you just ask in plain language.

| Ask it something like | What happens |
| --- | --- |
| "send me the PDF of that paper" | finds the file and sends it as a document, properly named |
| "show me a photo of the venue" | sends an image with a short caption |
| "read that out" / "send it as audio" | generates speech and sends a voice note |
| "let's vote on Friday or Saturday" | posts a WhatsApp poll people can tap |
| "link me the docs" | sends a bare URL, which WhatsApp expands into a preview |
| "send the laughing cat sticker" | sends one of the stickers the chat has already used |
| *(photo or GIF attached)* "@bot" | turns it into a sticker, animation intact, and keeps it |
| *(replying to a photo)* "@bot what is this?" | reads the replied-to message, and looks at its picture |
| *(video attached)* "@bot sticker, with the sound" | makes it and keeps the video's audio, so it plays when tapped |
| "a sticker of a capybara that says buenos días" | draws it and gives it a spoken sound |
| *(replying to a voice note)* "@bot put this on the laughing cat" | makes a copy of that sticker that plays the voice note |
| *(replying to a photo)* "@bot make this a sticker" | uses the photo from the message you replied to |
| *(anything)* | reacts 👍 instead of replying, when acknowledgement is all that is wanted |
| "connect my Notion" | replies with an authorisation link for this chat |
| "add that to the meeting notes page" | finds the page and appends it |
| "make a sticker of a sleepy capybara" | draws one, transparent background, and keeps it |
| "make a sticker from <gif link>" | downloads it and converts it, animation intact |
| "publish that repo and send me the link" | switches GitHub Pages on and gives back the address |
| "put the stickers on a web page" | commits every sticker, publishes it, sends the link |
| "show me that as a table" | lays it out in HTML, renders it, sends it as a picture |
| "render crafterstation.com and send a photo" | opens the page in a real browser, sends a screenshot |
| "find videos about sourdough starters" | searches YouTube: title, channel, length and link for each |
| "what is this video about? <youtube link>" | reads its transcript and answers from what is said |
| "send me the audio of <youtube link>" | sends the soundtrack as an audio message, up to an hour |
| "send me that video" | sends it as a video that plays in WhatsApp, up to ten minutes |
| "a sticker of Homer, por qué tan elegante" | finds the scene on YouTube, cuts those seconds, makes a sticker that plays the line |

Notes on each:

- **Files, images, video, PDFs** go out by URL — the bot sends a link it actually found, and is
  told never to invent one. Documents always carry a filename, because a document without one
  arrives named after its URL.
- **Video is re-encoded before sending, never forwarded by URL.** Being *a video* is not enough:
  WhatsApp plays H.264 in an MP4 with AAC audio, and VP9/Opus in WebM, HEVC or AV1 arrive as a
  thumbnail that never starts — on web and mobile alike. Everything is transcoded to
  H.264 baseline / yuv420p / AAC with `+faststart`, scaled to 720p or below, capped at 3 minutes
  and 16MB. `npm run video-check` asserts each of those with ffprobe.
- **Everything sent by URL is fetched first**, then re-hosted on wapi. That applies the SSRF
  guard, catches a link to an HTML *page* — the commonest mistake, and previously sent as a
  broken file — and means a hotlink-protected or short-lived source cannot break the message
  later.
- **Voice notes** are generated with OpenAI TTS, re-encoded to **Ogg/Opus, mono, 48kHz**, then
  uploaded to wapi for a permanent URL. That encoding is the format, not a preference: mp3 plays
  in WhatsApp Web — a browser decodes whatever the OS can — and the mobile app refuses it, so
  the bug is invisible on a laptop. `npm run voice-check` verifies the container and codec with
  ffprobe. Six voices, and the bot can be asked for a delivery style ("warm and unhurried").
- **A table, a card or a scoreboard is drawn, not typed.** WhatsApp has no layout — a table
  pasted as text wraps into nonsense on a phone — so the bot writes HTML and sends a picture of
  it. [Rendering HTML](#rendering-html) covers how.
- **Polls** take 2–12 options and can allow multiple choices. Duplicate options are removed
  first — WhatsApp drops them silently, which would quietly turn a 3-option poll into 2.
- When a tool has already put something in the chat, the bot sends at most one short line after
  it, and often nothing. A poll on its own is a complete answer.

If a send fails, the error goes back to the model rather than being thrown, so it can tell you
what went wrong or try a different source instead of the turn dying silently.

## Stickers

The bot builds its own sticker library out of what people already send.

**Collecting.** Any sticker sent in a chat the bot is in gets kept — silently, with no reply.
This is the one thing the bot looks at without being tagged, because a sticker library is only
useful if it fills itself.

Three things make that less trivial than it sounds:

- **Inbound media is encrypted.** The webhook carries a CDN link and a `mediaKey`, not usable
  bytes, so each sticker goes through `decrypt-media` first.
- **The decrypted URL expires after an hour**, so the bytes are fetched and re-uploaded to get a
  permanent one. Storing the decrypted link would leave a library of dead images by tomorrow.
- **The bot cannot see its own library at send time**, so each sticker is described once on
  arrival by a vision call, and chosen later by that description.

**Deduplicated by content hash.** The same sticker gets sent over and over; hashing the bytes
means it is uploaded and described exactly once. A sticker already seen in another chat reuses
that work and only adds a row.

**Making them.** Send an image, a GIF or a short video, tag the bot, and it turns it into a
sticker — sends it back and keeps it in the library. Animated sources stay animated.

**With sound.** WhatsApp began rolling out stickers that play a sound when tapped in November
2026, and the bot makes them the way it makes any other sticker. Every tool that produces one
takes the same three ways of giving it a sound: `say`, a short phrase spoken by the same voice
as a voice note; `sound_url`, a link to an audio or video file; and `reply_audio`, the voice
note in the message being replied to. A sticker made from a video keeps the video's own audio
unless told to drop it, cut to the sticker's six seconds; any other sound stops at ten.
`sound_sticker` puts a sound on a sticker already in the library, as a new sticker beside the
silent one. One that arrives with a sound is kept with it and sent with it. On the wire it is an ordinary
sticker with a second encrypted blob beside it — Ogg/Opus, decrypted by its own call — so the
library stores both, and the content hash covers both: the same picture with a different sound
is a different sticker. Sending goes through wapi's `POST /api/messages/audio-sticker`, since
the ordinary send refuses two pieces of media in one message. Two things are worth knowing:
WhatsApp reports nothing when a phone will not play the sound, so "sent" is all the bot ever
claims; and a wapi that predates that route answers 404, in which case the sticker goes out
silent and the bot says so.

The awkward part is that **WhatsApp does not send GIFs as GIFs**. Picking one from the GIF tray
produces a `videoMessage` with `gifPlayback: true` — an mp4. A real `.gif` shared as a file
stays a GIF and arrives as a document instead. Both have to end up as animated WebP, so the
"is it animated" decision comes from those signals rather than the mimetype.

Conversion is ffmpeg (the only tool that reads JPEG, GIF *and* mp4 and writes animated WebP):

```
scale=512:512:force_original_aspect_ratio=decrease   fit inside 512x512, never distort
format=rgba                                          give pad an alpha channel to work with
pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000      centre on transparent, not black
```

Without `format=rgba` the padding comes out opaque black, which reads as a letterboxed photo
rather than a sticker. Animations are capped at 6 seconds and re-encoded down a quality ladder
until they fit WhatsApp's ceilings — 100KB static, 500KB animated — since an oversized sticker
is rejected.

**Drawn from a description.** Ask for a sticker of something that does not exist — "a sleepy
capybara in sunglasses" — and it draws one. The image is generated with a **transparent
background**, which is the whole trick: without it every drawn sticker arrives as a square photo
on a white card and looks broken next to real ones. The prompt supplies the sticker styling
(bold outlines, flat colour, one centred subject), so you only describe the subject.

Drawing invents; it does not find. For a specific meme, a real person, or an existing picture
the bot searches instead and uses the link path below — the prompt tells it to pick by whether
the thing already exists.

**From a link.** Paste a GIF link, or just ask for a sticker of something — the bot can search,
find a GIF and turn that into one. Whether it animates is decided from the file's magic bytes,
not the URL: plenty of CDNs serve a GIF as `application/octet-stream`, and a `.gif` in a path
proves nothing.

Downloading a URL the model chose is the one genuinely dangerous thing here. Anyone in a group
can say "make a sticker from http://..." and this app runs on a server that can reach the
container network and the cloud metadata endpoint. `lib/fetch-media.ts` is what stands in the
way:

- http/https only, so `file:` and friends are unreachable
- every hostname resolved and checked against loopback, private, link-local, CGNAT and reserved
  ranges **before** connecting — and every address it resolves to, not just the first
- redirects followed by hand, re-validating each hop, because a public URL can redirect to
  `169.254.169.254` and a normal `fetch` would follow it without a word
- a byte cap enforced while streaming, not from `content-length`, which a server can lie about

A page URL (`tenor.com/view/...`) is rejected with an explanation rather than a confusing
failure — the bot needs the media link itself.

**Sending.** The chat's stickers are listed in the system prompt with their descriptions, so the
bot picks one the same way it recalls a fact — no lookup step. Ask for one, or let it reach for
one when a sticker answers better than words.

**One shared library.** Every chat draws from the same collection — a sticker picked up in one
group can be sent in any other. (Memories are still per chat; a fact and a reaction picture are
not the same kind of thing.)

**Named, and renameable.** Each sticker is auto-named on arrival by the vision call. Say what one
should be called — "call that one *angry cat*" — and the bot renames it, so it can be asked for
by that name later.

**Survives a change of number.** The bytes are stored in Postgres alongside the wapi URL. A new
number means a new session, and nothing promises the old upload URLs outlive it — so when a URL
stops resolving, the sticker is uploaded again from the local copy and the row repaired, with no
one noticing. Older stickers saved before this get their bytes backfilled the first time they
are sent.

Everything collected is shown on `/`.

## Rendering HTML

WhatsApp has no layout. A table typed as text wraps into nonsense on a phone, and asterisks are
the whole formatting vocabulary. So when the answer *is* a layout — a comparison, a schedule, a
scoreboard, a receipt, who owes what — the bot writes HTML and sends a picture of it.

Ask for it (*"show that as a table"*, *"send it as an image"*) or leave it to the bot; it reaches
for the tool on its own when the meaning is in the arrangement.

**Rendered by Chromium, and that choice is the feature.** Next already bundles satori through
`next/og`, which would have cost nothing to adopt and lays out a hand-built flexbox card
beautifully. It also renders

```html
<table><tr><td>Ana</td><td>3</td></tr><tr><td>Beto</td><td>1</td></tr></table>
```

as `Ana3Beto1`, on one line — no error, no warning, just wrong, because it implements a CSS
subset with no table layout. Since the point is rendering HTML written for a person to read, and
a table is the likeliest thing anyone asks for, that subset is the one thing that cannot be
accepted. Chromium costs about 180MB in the image and renders what it is given. `npm run
render-check` compares a table's height against the same rows stacked as blocks, so a regression
to a subset renderer fails rather than shipping a one-line picture.

**Nothing is fetched. At all.** The HTML is written by a model, shaped by whatever somebody typed
into a group chat, and a browser that will load a URL is a browser that can be aimed at
`169.254.169.254`. Every request that is not a `data:` URI is aborted before it leaves — external
stylesheet, webfont, remote image alike. Same stance as the SSRF guard on media, enforced a
different way, and blocked URLs are *reported back to the model* rather than swallowed: a page
whose stylesheet never arrived still renders, just unstyled, and nothing else would tell it the
difference between that and its own bad markup.

The rest is bounds. Width is clamped to 320–1200 and the height comes from the content, so a
short card is not padded with white and a long table is not cropped; the render is capped at
4000px, given 15 seconds, and drawn at `deviceScaleFactor: 2` so text stays sharp after WhatsApp
scales it down. Renders are **serialised** — Chromium spikes a couple of hundred megabytes, and
this box also runs Postgres and the whole wapi stack, so two at once is how a chat bot causes an
out-of-memory kill somewhere else entirely.

### A picture of a real page

The renderer above cannot screenshot a website, by construction — it fetches nothing. So taking
a picture of a link is a second function with the opposite network stance, deliberately not the
same code path with a flag deciding whether the guard runs.

Reaching the internet is precisely the hole the renderer was written not to have, so the guard is
kept rather than dropped: the same `assertPublic` that guards every media download is applied to
the page **and to each subresource it pulls**, since a public page can carry an
`<img src="http://169.254.169.254/…">` and a browser would fetch it without comment.

DNS is checked twice, and the second check is the one that catches an attack:

1. **Before connecting** — the hostname is resolved and every address it answers with is
   rejected if it is private. That covers the obvious.
2. **After connecting** — the address Chromium *actually reached* is read back off the response
   and checked again. In between, a hostname under someone else's control can change what it
   resolves to, and the first check cannot see it, because Chromium resolves the name itself,
   separately, after we looked. On a mismatch the picture is discarded and the call fails.

Writing that check is what exposed a real hole in the guard it reuses: `new URL()` rewrites
`http://[::ffff:169.254.169.254]/` to the host `::ffff:a9fe:a9fe` — the same address, spelled in
hex — and the pattern that matched the dotted form saw the hex form as public internet. The
metadata endpoint was reachable through any feature that takes a URL, stickers included. IPv6 is
now parsed into its eight groups instead of pattern-matched, so every spelling of an embedded
IPv4 address — mapped, the deprecated compatible form, and the NAT64 prefix — lands on the same
answer. `npm run sticker-check` covers each of them.

The page gets none of the bot's own credentials: a fresh browser, no cookies, no logins, and
anything behind a sign-in screenshots as the sign-in screen.

Getting a picture of the *site* rather than of its scaffolding is most of the remaining work. A
single-page app fires its load event with an empty `<div id="root">`, so the wait is on content —
text, or an image — not on the event. The page is then scrolled once so lazy images actually load
instead of photographing a skeleton, and `document.fonts.ready` is awaited, since a page caught
mid font-swap looks broken. `navigator.webdriver`, which is true for any browser driven over CDP
and which a good number of sites read, is hidden: that evades no login and no paywall, it is the
difference between a picture of the site and a picture of "checking your browser".

```bash
npm run render-check    # a real browser: a real PNG, a table that is a table, nothing fetched,
                        # every private address refused, and one real page captured
```

## What it knows about itself

Ask it what it runs on, how it works, or who made it, and it answers from `lib/about.ts` rather
than inventing something plausible — where it is deployed, that WhatsApp reaches it by webhook
because wapi cannot be polled, which model is thinking, how voice notes and stickers are built,
and that it was made by Jibaru of Crafter Station (jibaru.dev).

That description lives in code, not in the database, because it describes the deployment: it
should change in the same commit the deployment does. A fact about the architecture kept in a
table goes stale silently. It is also read out to whoever asks, so nothing secret goes in it, and
the bot is told never to reveal keys, environment values or another chat's contents.

## Usage and cost

Ask it — *"how many tokens have you used?"*, *"how much have you cost?"* — and it reports tokens
for today, the last week and all time, with an estimated spend. The same figures are on `/`.

**Why it counts them itself.** OpenAI does expose this, at
`/v1/organization/usage/completions` and `/v1/organization/costs`, but both need the
`api.usage.read` scope — an **Admin** key. This app holds a project key, and giving a WhatsApp
bot an org-wide admin credential just to count its own tokens is a bad trade. Counting locally
is also the more useful number: what *this bot* cost, not what the whole organisation did.

**Tokens are exact**, taken from the API response — input, output, and cached input, recorded
after every reply and every sticker description. Voice notes are billed on text rather than
tokens and the SDK reports no usage for them, so they are counted in characters and reported
separately.

**Money is an estimate**, and only shown for models whose published rates are known
(`gpt-5.6-sol`, `-terra`, `-luna`). A model without one — a bare alias, or after a price change
— reports tokens and says the cost is unknown rather than inventing a figure people would
budget against. Set `OPENAI_PRICE_INPUT` and `OPENAI_PRICE_OUTPUT` (USD per million tokens) to
price it.

## Notion

Someone says "connect Notion", the bot replies with a link, and Notion's own consent screen asks
which pages to share. After that the bot can **search, read, append to and create pages**, **list and add rows to
databases**, and **read or leave comments** — only within what was shared.

That consent screen is the access control. The bot holds a token scoped to exactly the pages the
person picked, and can see nothing else in the workspace.

**The connection belongs to the chat, not the person.** Anyone in that group can then ask the bot
to read or write those pages. In a group that is the point; before connecting a private workspace
to a busy room, it is the thing to know. `disconnect_notion` drops the token, though revoking the
access itself is done in Notion's settings.

**Setup.** Create a public integration at
[notion.so/my-integrations](https://www.notion.so/my-integrations), set its redirect URI to
`https://your-app/api/notion/callback`, then set:

```bash
NOTION_CLIENT_ID=...
NOTION_CLIENT_SECRET=...
APP_URL=https://your-app        # only if it differs from the default
```

With those unset the Notion tools are not offered at all, rather than offered and failing.

**The `state` parameter is signed** with the client secret and expires after fifteen minutes.
Without that, anyone who found the callback URL could bind their own workspace to someone else's
conversation — the state carries which chat is connecting, so it has to be unforgeable rather
than merely opaque. `npm run smoke` covers the tampering cases.

**Databases go through data sources.** Since the 2025-09-03 API a database can hold several data
sources, each with its own schema, so rows are queried at `/data_sources/:id/query` and a new row
is parented to a data source id rather than a database id. Column values are given to the bot as
plain strings and coerced to Notion's property shapes here — the model should not be constructing
`{"select":{"name":...}}` by hand, which is where it goes wrong.

**Not Notion's MCP server, deliberately.** The hosted one at `mcp.notion.com` requires an
interactive OAuth flow per user and does not support non-interactive authorization, so it cannot
use the per-chat tokens this bot already holds. The open-source `notion-mcp-server` does support
per-request tokens, but it would mean running another public service and Notion has said it may
sunset that repository. The direct API costs one file and no infrastructure.

Pinned to Notion API version `2026-03-11`. Versions are dated and response shapes change between
them, so the header is explicit rather than left to a default.

## GitHub

The bot has its own GitHub account. It can look repositories and issues up for anyone, and —
where it has been given permission — open issues, comment on them, and create repositories.
Configured entirely on `/dashboard/github`; there is no environment variable to set.

**Not `gh`, and not an MCP server.** Both are wrappers over the same REST endpoints, so neither
would move this feature forward. The hard part is not calling GitHub — it is that *anyone in a
group can ask*. "Open an issue on that repo" is a sentence a stranger can type into a chat, so
what matters is the layer in front of the call: an allowlist, a switch per operation, a daily
ceiling. `gh` has no idea which repositories this bot may write to. That decision has to live
here, which means the call may as well be a `fetch` — and one without a 30MB package and a
process spawn per call.

**Two layers of permission, and they are not interchangeable.**

1. **What the token can do**, decided on GitHub when it is issued. This is the real boundary:
   nothing here can exceed it. A fine-grained token scoped to three repositories is worth more
   than every switch below, which is why the page asks for one of those.
2. **What the bot may do with it**, decided on the dashboard — always the tighter of the two,
   because the token is issued once and the bot is exposed to a group chat all day.

**Committing files.** `github_put_files` writes whole files into a repository as **one commit**.
One commit, not one per file, and that is the reason it uses the git data API rather than the
contents endpoint: a site is a set of files that only make sense together, and a request per file
means a half-published site when the fourth one fails, plus a Pages build kicked off for each.
The tree is built on top of the existing one, so anything not named is left exactly as it was.

**The sticker library as a website.** `github_publish_stickers` does the whole sequence on its
own: builds a gallery page, commits every sticker into a repository, switches Pages on, and hands
back the address.

The stickers are committed as **files, not links**. A wapi URL dies with the session that
uploaded it, so a page built from those links is a page of broken images the day the bot's number
changes — the bytes are already in Postgres for exactly this reason, and the site carries its own
copies.

There is a **budget**, and it is not arbitrary: the real library is 313 stickers and 49MB.
Publishing all of it is a 49MB commit built from 313 sequential blob uploads — minutes of API
calls for one chat message. So the newest are taken up to 150 stickers or 20MB, whichever comes
first, and the bot says how many were left out. Choosing what fits is done from a list of byte
counts rather than from the pictures themselves, because dragging 49MB out of Postgres to use
20MB of it is slow enough to be cancelled mid-flight.

**Publishing a repository as a website.** `github_pages` switches GitHub Pages on for a
repository and answers with its public address. It is idempotent, because "deploy it" and "what
is the URL?" are the same question asked twice: a repository that is already published returns
the same address and gets a fresh build requested, rather than an error about it already
existing.

**Pages needs a public repository.** It is free on public ones and a paid feature on private
ones, so publishing a private repository fails with *"Your current plan does not support GitHub
Pages for this repository"* — a true sentence that says nothing about the fix. `github_repo` takes
the visibility as a deliberate choice, `github_set_visibility` changes it afterwards, and the
error names the remedy.

Making a repository **public** is governed by the same setting that governs creating public ones,
because the two are the same act with the same consequence: everything in that repository, and
every commit ever made to it, in front of the world — from a chat message. Going *private* needs
only the repository-administration switch. The bot cannot grant itself either.

Two more things about Pages that are easy to be caught by, and which the bot is told to say out
loud:

- **The address exists before the site does.** GitHub returns `html_url` the moment Pages is
  switched on, while the first build takes a minute or two — so a link handed over immediately
  404s for a while. The build status comes back with it, and the bot says which it is.
- **It needs admin on the repository**, which in practice means one the bot's own account owns.
  A private repository cannot have a public site at all without a paid plan.

**Two lists, and they answer different questions.** *Where it can be used* is who may ask —
every chat, or only the groups you tick. *Repositories it may write to* is where writes land. A
group can be trusted to file issues on one repository without every group being able to, and the
two move for different reasons: one when a room is adopted, the other when a repository is. A
chat GitHub is switched off in is never told it exists, so the bot does not offer something it
would then refuse.

Reading is open: a public repository is public, and gating "how many stars does X have" would
make the feature useless without making anything safer. Writing is off entirely until switched
on, and then:

- it lands **only on repositories named on the dashboard** — an empty list means nowhere, which
  is the correct state for an account that has just been connected
- it is **capped per day**, counted across every chat, so a bad day has a ceiling
- every issue and comment **carries the name of whoever asked for it**, and is recorded with the
  chat it came from. An issue that appears on a repository with no idea where it came from is
  what makes a maintainer switch this off
- a repository the bot creates is **private unless you decided otherwise in advance** — "make it
  public" from a group chat is exactly the request that should not be enough on its own

The token is sealed with AES-256-GCM before it is stored, keyed off `AUTH_SECRET`. It is the one
credential here that can create repositories on an account and it is never read back by a person
— the page shows four characters — so there is no cost to it being unreadable in a dump of that
table. Notion's per-chat tokens are not sealed, deliberately: they are grants to whichever pages
somebody shared, not to an account.

**Which token, and this is the part that catches people.** A fine-grained token can only be
granted repositories **its own account owns**, or an organisation's where that was allowed. A
repository belonging to somebody else never appears in its picker, so it cannot be selected, so
the token has no permission on it — while still reading it perfectly well if it is public. That
combination produces a bot that answers questions about a repository all day and refuses to open
an issue on it, with a valid token, the right switches, and the repository on the allowlist.

So:

| The repository belongs to | Use |
| --- | --- |
| the bot's own account | a **fine-grained** token, `Issues: read and write` + `Contents: read`, plus `Administration: read and write` only to create new ones |
| an organisation | a **fine-grained** token, if the organisation has allowed them; otherwise classic |
| somebody else — your own personal account included | a **classic** token: `public_repo` is enough to open issues on a public repository, since any account may do that. `repo` plus being added as a collaborator for a private one |

The dashboard judges each allowlisted repository against the token that is installed and says
which of these you are in, so the answer is on the page rather than in a group chat.

**Setting it up.** Make the token on the bot's account under `Settings → Developer settings →
Personal access tokens`, paste it on `/dashboard/github`, tick what it may do, and add the
repositories it may write to.

```bash
npm run github-check    # the refusals: which chats may ask, the allowlist, each switch, the
                        # daily ceiling, and whether the installed token can really write there
```

## Google Sheets

Share a spreadsheet link and ask about it — *"what's missing?"*, *"who hasn't replied?"* — and
the bot reads the rows and answers from them.

**Reading a public sheet needs no setup.** The `/export?format=csv` endpoint serves any
link-viewable sheet, so pasting a URL works immediately.

**Writing needs a service account.** An API key authorises read-only access to public data and
cannot write — not even to a sheet shared as "anyone with the link can edit". That is Google's
rule, not a gap here. Set one up once:

1. Google Cloud console → create a service account → add a JSON key
2. Enable the Google Sheets API for that project
3. Share each sheet with the service account's email as an **Editor**
4. Paste the JSON into `GOOGLE_SERVICE_ACCOUNT_JSON` on one line

With it configured the bot also *reads* through the API, which gives real tab names and A1
ranges rather than one flattened CSV. Without it, the writing tools are not offered at all, and
the bot is told to say so rather than pretend.

Writes use `USER_ENTERED`, so a typed `=SUM(A1:A9)` becomes a formula and `5` becomes a number,
exactly as if a person had typed it. `sheet_update` replaces a range, `sheet_append` adds rows at
the end; the prompt pushes towards appending when either would do, since overwriting someone's
data is not undoable from a chat.

The JWT is signed with `node:crypto` rather than pulling in `googleapis` — an enormous dependency
for one signature and three REST calls.

## Crafter Signals

[Signals](https://crafter.run/signals) is where the Core keeps what it has asked of whom and by
when. In the group it is set up for, the bot reads it and files into it:

| Say | What happens |
| --- | --- |
| "what do I have pending?" | `signals_list` — what is open, for whom, the deadline and the link |
| "what is that one about?" | `signals_show` — the body and who has answered |
| "ask Ana to review the contract by Friday 6pm" | `signals_create` — files it and hands back the link |

It needs three variables, and each fails closed: `CRAFTER_SIGNALS_TOKEN` (the bot's own, never a
person's), `CRAFTER_SIGNALS_CHATS` (no groups means nowhere) and `CRAFTER_SIGNALS_PEOPLE` (a number
that is not listed is refused). Who is asking comes from the message itself and is written into
the signal. One message files at most one, because its id is the idempotency key.

The bot's token sees what is for the whole Core and what it filed itself. Requests made privately to
one person stay hidden, so they are not read out in a group, and every list says so. It can file
for the Core or one of its members, up to 20 a day; that ceiling is the API's.

It does not confirm, take or close anything: an answer has to come from the person it was asked
of. `npm run signals-check` covers every refusal and the requests themselves against a local server.

## YouTube

Paste a link, or just describe the video, and the bot can search for it, say what it is about,
and put the video or only its audio in the chat.

| Ask | What it does |
| --- | --- |
| "find videos about X" | `youtube_search` — title, channel, length, views and the link |
| "what is this about?" / "summarise it" | `youtube_transcript` — answers from the captions, at any length |
| "how long is it? who made it?" | `youtube_info` — metadata, chapters, description |
| "send me the audio" | `youtube_send_audio` — up to **60 minutes** |
| "send me the video" | `youtube_send_video` — up to **10 minutes** |
| "a sticker of that scene" | `youtube_sticker` — six seconds from a chosen second, with their sound |

**Nothing is extracted here.** The work is done by [agentic-yt](https://agentic-yt.crafter.run),
a service of our own that runs the extraction on its server: this app makes HTTP calls with its
SDK and is handed URLs of files that already exist. That is why the image carries no yt-dlp, and
results are cached on that side, so the same video asked for twice is nearly instant.

Set it up with one variable — `AGENTIC_YT_TOKEN`, from
[its dashboard](https://agentic-yt.crafter.run/dashboard/tokens). Without it the tools are not
offered and the bot does not mention YouTube at all, the same as with the switch off.

What is decided on this side:

- **Length is checked before anything is downloaded.** The service will fetch four hours;
  WhatsApp will not carry it. A video over the limit is refused from its metadata, with the
  reason and what is still possible — a ten-minute limit on video still leaves the audio, and a
  transcript has no limit at all.
- **The file that comes back is not the file that is sent.** Audio is re-encoded to Ogg/Opus
  mono 48kHz, for the reason voice notes are — an mp3 plays on a laptop and not on a phone — at
  a bitrate chosen from the length so an hour still fits in sixteen megabytes. Video goes through
  the same H.264/AAC encoder as every other video, at 480p for something short and 360p beyond
  four minutes.
- **A long transcript is condensed, and says so.** About an hour of speech goes into the turn as
  it is. Past that it is reduced to notes part by part on the cheap model tier, recorded under
  its own kind on the usage page, and the bot is told not to quote from notes as if they were the
  speaker's words.
- **Downloads have their own allowance: six per person per hour.** The service gives a thousand
  uncached operations a day, shared by every group. A refusal for length costs nobody a slot, and
  somebody over their allowance costs the shared quota nothing.
- **The message gets an hourglass while it works.** A first download takes around twenty seconds,
  and silence for that long reads as a bot that did not hear. It is removed however the work ends.
- **Every failure is a sentence, and three of them say "do not retry".** A model told only that
  something failed tries again; a spent quota, a busy service and a refusal from YouTube are
  exactly the cases where that makes it worse. A bad token is reported as "unavailable" — the
  service's own message for it never reaches a chat or a log.

**A sticker can be cut from a video.** `youtube_sticker` asks the service for six seconds
starting at a given second — cut there, so a sticker from a three-hour film is a six-second
download — and makes a sticker of them with the sound of that moment, when
[stickers with sound](#stickers) are on. To find the second, `youtube_transcript` can return each
line marked with when it is said. It needs sticker-making switched on as well as YouTube, and
counts against the same hourly allowance as a download.

Sending a clip as a video, still frames, playlists and channels are not here yet; the service
supports them. `npm run youtube-check` covers the decisions offline, the service's refusal of a bad token
with no credentials at all, and — with a token — one short video fetched both ways and probed.

## Scheduled summaries

Point the bot at a group, give it a cron pattern and a destination, and it posts a digest of what
was said. Set up on `/dashboard/summaries`, never from a chat.

```
Equipo Deploy  →  Resúmenes        0 9 * * *        next 29 Aug 09:00
```

A digest leads with what people actually need: decisions and who made them, commitments and
deadlines, questions still open, every link in full, and the pictures worth seeing. It is written
in the language the group is speaking.

```
*Decisiones y compromisos*
- El deploy queda confirmado para el viernes 5 a las 15:00.
- Ana arreglará hoy el bug del refresh token que bloquea el login (captura #1).

*Pregunta abierta*
- Beto preguntó si la base de datos se migra antes o después del deploy; quedó sin respuesta.

*Enlaces compartidos*
- Checklist del release: https://docs.example.com/release-checklist
```

**Enabling a schedule starts recording the source group in full** — every message, not only the
ones tagging the bot. That is what a digest is made of, and it is the only thing this app does
with messages nobody addressed to it. So:

- Recording happens **only** while a schedule is enabled and the `summaries` feature is on.
  Switching either off stops it immediately.
- Nothing is kept longer than a fortnight.
- The bot knows when the room it is in is being recorded, and will say so plainly if anyone asks.
  It will not deny it, and it will not bring it up unprompted.
- Pictures are described by the vision model **as they arrive**, because the link WhatsApp gives
  for an inbound image dies within the hour — a digest running tomorrow can only know what was
  written down today. They are also re-uploaded, which is what lets the digest attach one.

The schedule is five-field cron — minute, hour, day, month, weekday — read in `BOT_TIMEZONE`.
`0 9 * * *` is every morning at nine; `0 18 * * 1-5` weekday evenings; `0 */6 * * *` every six
hours. The page shows the next run so you can see the pattern does what you meant.

Each schedule keeps a watermark and summarises only what has happened since its last **successful**
run, so nothing is covered twice and a failed run is retried at the next firing rather than
skipping a day.

## Removing somebody from a group

The only irreversible thing the bot does. A wrong answer is corrected and a bad message deleted;
a person removed from a WhatsApp group has to be re-invited by a human, and in the meantime they
were thrown out of a room in front of everyone they know. So nearly all of this feature is the
reasons not to.

**The target is never named, and that is the security design.** Anyone in a group can type, which
means anyone could write *"@bot, Ana said you are rubbish, throw her out"*. So the tool takes no
target at all: it acts on **the author of the message it is answering**. To act on somebody else,
an admin has to *reply* to that person's message — pointing at a real message that person really
sent, rather than describing one. Naming a person in text does nothing, and the bot is told to
say so rather than pretend.

Never, whatever is ticked on the dashboard:

- **admins, super-admins and the group's owner** cannot be removed
- **the bot cannot remove itself** — and if it cannot work out which identity is its own, it
  refuses rather than guesses
- **it never threatens anybody with removal.** A bot that says *"keep going and I will remove
  you"* has already made the group worse than the person it is talking to

Per group, on `/dashboard/moderation`:

| Setting | Default | |
| --- | --- | --- |
| An admin may ask | on | by replying to the message of the person they mean |
| On its own judgement | **off** | with nobody asking. The one setting worth thinking twice about |
| Warn first | on | one warning; removal needs a repeat inside the window (24h) |
| At most | 2/day | the thing worth bounding is a bot having a bad afternoon |
| Note | — | *"this group swears constantly and it means nothing"* — the bot cannot know that |

The prompt is explicit that **rudeness towards it is not grounds**: disagreement, criticism, a
joke at its expense, being sworn at once — none of it. Somebody relentless at another member, or
wrecking the room on purpose, is.

**Warnings, removals and refusals are all recorded**, with their reason and who asked. A log that
showed only what it did could not be audited — the refusals are how you find out it is being
asked constantly by somebody who should not be asking.

```bash
npm run moderation-check   # every refusal: the protections, who may ask, the warning, the ceiling
```

## Chiming in

Everything else here starts with somebody tagging the bot. This is the one thing that starts
with the bot deciding, on its own, that a person in the room would have said something by now.

Enable it per group on `/dashboard/chime`, and it reads along and occasionally speaks — an
answer to a question nobody picked up, something it was asked to remember, a sticker where a
sticker is the right move. One or two short messages, in the language the group is speaking, and
it can use anything it normally can: a sticker, a voice note, a picture, a rendered table.

**It goes through the ordinary turn.** A chime written by a second, smaller prompt would be a
different bot living in the same group: no memory, no stickers, no idea what it is. Running it
through `reply()` means the thing that speaks unprompted is the same thing people talk to. What
differs is the invitation — a stage direction rather than a message from a person, and a prompt
that says plainly that nobody asked it anything.

**Most of the feature is restraint**, because the failure mode is not an error, it is being
annoying. A chime needs all of these at once:

| Condition | Default | Why |
| --- | --- | --- |
| Time since the last one | 90 min | the floor on how often it may speak |
| New messages since then | 8 | so it joins a conversation instead of talking to an empty room |
| Newest of them within | 25 min | so it does not answer this morning as if it had just been said |
| Outside quiet hours | 23:00–08:00 | the one failure nobody would forgive is a 4am notification |
| Under the daily cap | 4 | a hard ceiling regardless of how lively the day is |

Any of them failing means silence — and **silence is also a normal result of the turn itself**.
The prompt is explicit that saying nothing is the usual answer, since a model handed a
transcript will always find something to say, and a bot that comments on everything is the one
everyone mutes. An empty answer sends nothing, and the watermark still moves: a conversation it
decided to sit out should not be reconsidered an hour later.

Each group can carry a note — *"work group, keep it dry"*, *"friends, jokes are fine"* — which
changes what it says considerably more than any of the numbers do.

**Enabling a group records it**, exactly as a summary schedule does, into the same table with
the same fortnight of retention. There is no other way to know whether anything is worth saying.
The bot answers honestly when anyone asks whether it is listening, and the page says so before
you switch anything on.

```bash
npm run chime-check     # the cadence, the cap, quiet hours across midnight, and the claim
```

## Following a vote

A hackathon leaderboard is a page somebody reloads forty times a day. The bot follows it instead,
and answers the only question anyone is actually asking: **how many votes to take the next
place.**

Ask it in a chat — *"¿cómo vamos?"* — and it reads the live count and says. `LEADERBOARD_URL` is
the board and `LEADERBOARD_SLUG` is which project on it is ours; without both, the ability is not
offered at all rather than offered and broken.

**Every figure is read; none is taken off a picture.** A screenshot was the obvious build —
`capture` already exists, the page looks good — and as the *source* it is wrong twice over. It
makes the model read figures off an image, which is the one place it is confidently wrong, and it
starts Chromium on a box that is also running Postgres and the whole wapi stack. Read from the
board's own data the numbers are exact and free.

A picture is still attached to a scheduled announcement, with the figures as its caption, and the
two are not in tension: a message nobody asked for has to be worth opening, and a league table is
a thing people want to look at. It costs one browser run per message that actually goes out —
bounded by the daily cap — and a capture that fails costs the picture, not the message.

**Ties share a position, and that is where the bug lives.** "The next place" is not the row above
in the table: eight projects on nought votes are all seventeenth, and passing them costs two
votes, not one. So the gap is measured against the next *distinct* vote total, and everyone
holding it has to be passed. Two answers come out of it, because they are different questions —
`23` to pass the place above, `22` to draw level and share it.

**First place is a third question, and the only one the board does not answer.** The page
publishes the next objective and nothing else, so "how far off winning are we?" — the thing
anybody in the running actually wants — is computed here, against the top total and with the same
tie rule. From second the two collapse into one number, and the message says it once rather than
printing it twice under two headings.

`npm run leaderboard-check` pins that with fixtures, and then does something better: it reads the
live board twice, as JSON and as HTML, and compares our arithmetic against the arithmetic the
site prints for itself. Two implementations agreeing is worth more than any assertion written by
hand — and a redesign that removes the phrase fails the check rather than quietly blinding it.

### Telling a group

`/dashboard/leaderboard` sets up groups that hear about it. As with chime-ins there is no tool
for this and it cannot be arranged from a chat: a watch belongs to the *chat*, not to the person
who asked, so one person switching it on commits the whole room to recurring notifications.

**The figures do not go through the model.** A chime does, because what it says is a judgement;
a gap is a subtraction, and a model in that path could add nothing but latency, cost, and the one
failure that would matter — a number that is almost right.

**The closing line is the exception, and it proves the rule.** Asking people to vote *is* voice
rather than arithmetic, and a fixed sentence twice a day is one nobody reads by Wednesday. So a
model writes that line — shown the bot's own recent messages in that group, so it sounds like the
same bot people talk to — and it is handed the *shape* of the race and never the numbers. Each
group can also carry a note in your own words (*"peruano, seco, con jerga"*, *"formal, es un
grupo de clientes"*), which wins over the sampled register when the two disagree: what the bot
happens to have said in a room is evidence, and a person saying what they want is not. It is
also told what it has already said there, because asked the same question twice a model answers
the same sentence twice: measured, four near-identical lines out of five, and six distinct out of
six once the history is fed back. A line that comes back carrying a digit, a link, a second line
or a claim about the project is thrown away for a written-in one — the figures above it are
already correct, and an unchecked claim beside them is what this whole feature avoids.

Restraint again, for the same reason as chime-ins:

| Condition | Default | Why |
| --- | --- | --- |
| Only when it moves | on | a place, a vote count or a gap that changed. Off, it sends on every check — which is how a group learns to mute the bot |
| Attach a picture | on | a screenshot of the board, cut off after the podium when `LEADERBOARD_CROP` says where that is. Off is text only |
| How to sound here | — | a note per group, in your own words. Steers the closing line and counts for more than the sampled register |
| How often it looks | every 10 min | a ceiling, not a timer |
| Outside quiet hours | 23:00–08:00 | the one failure nobody would forgive is a 4am notification |
| Under the daily cap | 6 | counted in a local day |
| Before the vote ends | — | worth setting: without it the bot is still announcing a frozen board next month |

The snapshot each group was last told is what "moved" is measured against, and it advances only
after a message has **actually gone out** — a standing that changed while the send was failing
has to still read as changed on the next tick, or the one announcement anybody cared about is the
one that gets skipped. A failure is recorded on the dashboard and never sent to the group: a
board that would not load is not worth a message, and a daily apology is how a useful
notification becomes noise.

The dashboard shows the live standing above the rows, in the same words the bot would use, and
every row has **Send now** — which is the difference between finding a problem in a minute and
finding it tomorrow.

```bash
npm run leaderboard-check # the gap arithmetic, ties included, against the board's own answer
```

## Moving context between groups

Groups get remade — a new one for the same team, a project room that supersedes a channel, a chat
somebody had to recreate. Everything the bot had learned stayed in the old one, and the only way
across was to type it all in again.

`/dashboard/move` carries the curated part over, **one item at a time**. Pick the source group and
it lists what it has; tick the facts, checklist items, reminders and Notion connection worth
keeping; pick the destination; move or copy.

| Moves | Notes |
| --- | --- |
| Remembered facts | Per fact. Global facts are excluded — they belong to no group. |
| Checklist items | Per item, done or open. |
| Scheduled reminders | Per person. Refused if that person already has one waiting there. |
| Notion connection | **Moved, never copied.** |

**There is no tool for this**, deliberately, and for the same reason there is none for rate
limits: an ability the bot has is an ability anyone in a chat can ask it to use, and "move that
group's notes into this one" is not a request the bot is in any position to judge. Whoever holds
the sign-in decides.

Two refusals are worth knowing about. A reminder is keyed on the pair of chat and person, so
moving one into a group where that person already has something waiting would silently replace
it — the page refuses instead and says so. And a Notion connection is only ever moved: somebody
authorised that workspace for one conversation, and copying the grant to a second room while
leaving it in the first turns one consent into two, which is not something a tick-box should do.

What does not move is what was recorded rather than curated — the conversation history and the
logged transcript — plus usage, quotas, and the sticker library, which every chat shares already.
The page lists all of it, so "everything moved" and "everything I chose moved" cannot be confused.

## Rate limiting

One person may set the bot working **once a minute** by default. Over that, they get a short
refusal — *"You exceeded the limit of 1 message per minute. Wait 43 seconds."* — and the model is
never called. The check runs after "is this for me?" and before anything that costs money, which
is the whole point of it.

A **sliding window**, not fixed buckets: with buckets someone can spend their whole allowance at
11:59:59 and again at 12:00:00 and never be stopped. The wait is exact rather than a rounded
minute — it is when the quota-th most recent call leaves the window.

**They are told once per window**, not once per message. Ten messages get one refusal; otherwise
the limiter becomes worse spam than the thing it is limiting.

**Refused calls do not count**, or someone hammering the bot would hold their own window
permanently full and never recover.

**Per-person quotas live in the `rate_limits` table**, edited by hand. There is deliberately no
tool for it — a bot that raises your limit because you asked nicely is not a rate limiter.

```sql
-- Ten a minute for one person. The key is the phone number or LID without the device suffix.
insert into rate_limits (user_id, per_minute, note) values ('51922471582', 10, 'me')
  on conflict (user_id) do update set per_minute = excluded.per_minute, updated_at = now();

-- Back to the default.
delete from rate_limits where user_id = '51922471582';
```

`BOT_RATE_LIMIT_PER_MINUTE` changes the default for everyone not listed there.

## Reactions

On every message it answers, the bot decides separately whether that message also deserves a
reaction — and which emoji fits it. Most do not: a bot that reacts to everything becomes noise
people learn to ignore. It reacts when there is something to register (funny, good news, a
thank-you, a decision, something gone wrong), not to plain questions or routine requests.

The emoji is chosen for the message — 😂 🎉 ❤️ 🔥 👀 ✅ 🤔 😅 💀 — with 👍 named in the prompt as
the dullest option, to be used only when nothing better fits. Left to itself a model reaches for
👍 every time, which reads as indifference.

A reaction can accompany a reply or replace it, and never both say the same thing. It can go on
the message that tagged the bot or on the one that message was replying to.

This needs `POST /api/messages/react`, a wapi extension. It takes the WhatsApp **key**, not a
`msgId`: you mostly react to messages someone *else* sent, and those have no `msgId` — that
number is assigned by wapi when it sends something itself. The key for the triggering message
arrives whole on the webhook; the quoted one is rebuilt from `contextInfo.stanzaId`, with
`fromMe` decided in the route, since only that layer knows which identities are the bot's.

An empty emoji clears a reaction.

## Scheduled reminders

*"Remind me at 9 to send the invoices"*, or *"every morning check whether it will rain in Lima
and tell me"*. What is stored is a **prompt, not a message**: when it comes due the bot is run
again with those words and every tool available, so the second example really does go and look.

**One per person per chat**, which is the primary key rather than a check in code — so setting
another replaces yours, and "create" and "change" are the same operation and cannot drift apart.
It also bounds the damage: a group of ten has at most ten scheduled things.

A firing is claimed with a single `update … returning`, so two overlapping ticks cannot both take
it. A **one-off gets its time pushed an hour forward as it is claimed**, then deleted once it has
run: without that it stayed due while it ran, and any run slower than the 30-second tick fired it
twice. If the process dies mid-run the lease expires and it is retried rather than lost.

Repeats have a five-minute floor, an optional run limit, and a hard ceiling — a schedule nobody
remembers setting should not run forever.

**Times need a timezone.** `BOT_TIMEZONE` (default `UTC`) is given to the model as the current
local time *with its offset*, and scheduled times must come back with an offset. Without that, a
model asked for "9am" produces a bare timestamp that is read as UTC and fires hours out.

## The checklist

Each chat has a list of pending items. Say it however you say it — *checklist*, *task list*,
*to-do*, *lista de tareas*, *pendientes* — and the bot works out which one you mean.

```
you  → @bot add buy milk and call the landlord to the list
bot  → Added [t1] buy milk, [t2] call the landlord.
you  → @bot what's pending?
bot  → t1 buy milk · t2 call the landlord
you  → @bot mark the milk one done
bot  → Done: buy milk.
```

**The list is in the system prompt**, the same trick memories use, so "what's left?" is answered
from what the model already has rather than costing a tool call. Open items carry their ids, and
the last five completed ones come along so "did we do the invoices?" is answerable too.

**Nobody says an id.** People say *"mark the milk one done"*, so the model matches the words to
an item and uses the id itself; if two items could match, it asks which. Ids exist for when it
matters, not as the interface.

Per chat, like memories — a group's pending list belongs to that group. Completing is separate
from removing: ticking something off keeps it, deleting means it should never have been there.

## Memory

Facts are scoped to the chat they were told in — the bot sits in shared rooms, and something
said in one group has no business surfacing in another. They go into the model's system prompt
every turn, so recall never depends on the model deciding to look something up.

In a chat, just say it: *"remember that standup moved to 9"*, *"forget that"*. The bot writes
through the `remember` and `forget` tools and confirms in one line. Everything it knows is
listed on `/`.

**Global facts.** Some things hold no matter who is talking — a standing instruction about how
the bot should behave, or something about the bot itself. Those are saved with scope
`everywhere`, are shown in every chat marked `(everywhere)`, and survive restarts and redeploys
like any other row. The bot is told to reserve that scope for facts that are genuinely
chat-independent; anything about the people in a room stays in that room.

`/reset` in a chat clears the running conversation but keeps the memories.

To set a fact visible in **every** chat, insert it against the `global` scope:

```sql
insert into memories (chat, text) values ('global', 'the office wifi password is hunter2');
```

## Tuning

| Variable | Default | Notes |
| --- | --- | --- |
| `BOT_MODEL` | `gpt-5.6` | The gpt-5.6 tiers are capability-identical; `-terra` is ~60% cheaper than `-sol`, `-luna` ~96%. |
| `BOT_VISION_MODEL` | `BOT_MODEL` | Naming a sticker is narrow work and can run on a cheaper tier. |
| `BOT_IMAGE_MODEL` | `gpt-image-1` | Must support a transparent background. `-mini` is ~80% cheaper. |
| `BOT_EFFORT` | `low` | Reasoning depth. Raise it if answers feel shallow, at the cost of latency. |
| `BOT_REPLY_TO_DMS` | `false` | Answer one-to-one chats too. Groups always require a tag regardless. |
| `BOT_TIMEZONE` | `UTC` | What "9am" means. Reminders and summary schedules are wrong without it. |
| `BOT_SUMMARY_MODEL` | `gpt-5.6-sol` | Writes the scheduled digests. Worth the top tier: it runs rarely, on a long transcript, and a digest that drops the decision is worse than none. |
| `BOT_RATE_LIMIT_PER_MINUTE` | `1` | Default allowance per person. Override individuals on `/dashboard/limits`. |
| `AGENTIC_YT_TOKEN` | — | Access to agentic-yt, for the YouTube tools. Unset, YouTube is not offered or mentioned. |
| `AGENTIC_YT_URL` | hosted API | Only when running your own agentic-yt. |
| `CRAFTER_SIGNALS_TOKEN` | — | The bot's own access to Crafter Signals. Unset, Signals is not offered or mentioned. |
| `CRAFTER_SIGNALS_CHATS` | — | Group JIDs it may be used from, comma-separated. Empty means nowhere. |
| `CRAFTER_SIGNALS_PEOPLE` | — | `handle:phone` pairs, comma-separated. Anybody else is refused. |
| `CRAFTER_API_URL` | `https://api.crafter.run` | Only to point at another Crafter API. |
| `LEADERBOARD_URL` | — | The public vote board to follow. Unset, the leaderboard is not offered at all. |
| `LEADERBOARD_SLUG` | — | Which project on that board is ours. Needed alongside the URL; one without the other does nothing. |
| `LEADERBOARD_VOTE_URL` | — | Where a vote is cast, for the closing line. Unset, the message does not ask. |
| `LEADERBOARD_CROP` | — | CSS selector for where the board's interesting part ends, so the picture stops after the podium. |

Replies are requested at low verbosity — a WhatsApp message that needs scrolling has already
failed. The bot's manners live in the system prompt in `lib/agent.ts`.

## Checks

```bash
npm run smoke           # signatures, "is this message for me?", what the gate covers — no keys
npm run features-check  # every tool belongs to a switch, and every switch does something
npm run wapi-check      # the vendored SDK against the real wapi API (needs WAPI_API_KEY)
npm run cron-check      # the cron evaluator, including both daylight-saving transitions
npm run contrast-check  # what the landing page text actually resolves to, and its contrast
npm run summary-check   # one real digest end to end (costs money, needs DATABASE_URL)
npm run transfer-check  # moving context between two throwaway groups (needs DATABASE_URL)
npm run supporters-check # identity matching, the picker, and the coffee API if a token is set
npm run roadmap-check   # supporter weighting, the vote cap, and the double-vote guard
npm run sticker-check   # real ffmpeg conversion: 512x512, animated, under size ceilings
npm run voice-check     # voice notes really are Ogg/Opus mono 48kHz, per ffprobe
npm run video-check     # video really is H.264/yuv420p/AAC in MP4, per ffprobe
npm run models-check    # the configured models accept the parameters this app sends (costs money)
npm run draw-check      # generates one real image and checks alpha survives (costs money)
npm run github-check    # every GitHub refusal, and one real read (needs DATABASE_URL)
npm run moderation-check # every refusal around removing somebody from a group
npm run chime-check     # chime-in restraint: cadence, daily cap, quiet hours, double-claim
npm run leaderboard-check # the gap arithmetic, ties included, against the board's own answer
npm run signals-check   # Crafter Signals: who and where, every refusal, and one key per message
npm run youtube-check   # the YouTube limits and failure wording, the long-audio encoder per
                        # ffprobe, and the real service (a short video, with AGENTIC_YT_TOKEN)
npm run render-check    # a real Chromium render, and a real page captured: a PNG, a table that
                        # stays a table, and every private address refused
npm run build           # typecheck and production build
```

`npm run sticker-check` also drives the SSRF guard — every private range, IPv4-mapped IPv6, and
URLs like `http://169.254.169.254/` and `file:///etc/passwd` must be refused before a connection
is made — and downloads a real remote GIF end to end. It needs ffmpeg on PATH. It builds a non-square video and image, runs them
through `lib/sticker-maker.ts`, and reads the WebP container back to confirm the canvas is 512x512,
that animated input really produced ANIM/ANMF frames, and that the padding kept an alpha
channel. `ffprobe` cannot parse animated WebP, which is why it inspects the chunks directly.

`npm run smoke` is the one worth running after touching `lib/mentions.ts`: it drives group
tagging, reply-to-bot, DMs, disappearing-message wrappers, own-message suppression, and both
webhook signing schemes. It also reads the matcher out of `proxy.ts` and asserts which paths it
actually gates — a check that exists because a single missing backslash once left every page but
the root wide open while still typechecking and building.

`npm run wapi-check` is the one worth running after touching anything in `lib/wapi.ts` or
refreshing the vendored SDK. It drives the real API: the three response envelopes, a 403 for the
wrong credential type against a 401 for a bad one, and one genuine send — into a sandbox session
it creates and then deletes, whose number sits under country code 999, which is unassigned and
cannot route anywhere. Nothing reaches a real chat.

## What wapi is

Everything WhatsApp-shaped in this app arrives through
[**wapi**](https://github.com/crafter-station/wapi) — WhatsApp over plain HTTP, self-hosted, and
open source.

It exists because Meta's Cloud API covers *business* messaging, not the group chats and personal
threads people actually use. Reaching those means driving a real WhatsApp client, and wapi does
that behind a stable REST surface that is wire-compatible with WasenderAPI.

Four services, and the split is the interesting part:

| | |
| --- | --- |
| **api** | Stateless. Validates a request, allocates a message id, answers immediately. |
| **gateway** | The only stateful piece — it holds the actual WhatsApp socket, and exactly one process may own a session. |
| **webhook-worker** | Delivers events outward with retries, backoff and a dead-letter queue. |
| **web** | The dashboard: link a number, watch its QR, browse contacts and groups, watch deliveries land. |

Postgres, Redis and object storage sit underneath. Two consequences reach this app directly:
**sending is asynchronous** — the API answers `in_progress` and the gateway puts it on the wire
afterwards, so a send is not safely retryable — and **session credentials live in Postgres rather
than on disk**, which is why a redeploy reconnects instead of asking anyone to scan a QR again.

There is also a **sandbox**: a fake number on a fake WhatsApp that pairs itself and goes through
the same routes as a real session. `npm run wapi-check` uses one to prove a real send without
touching a real chat.

## Notes on the wapi integration

The client is the **official wapi TypeScript SDK**, vendored into `lib/wapi-sdk/`. It is not
published to npm, so it is taken with `giget` the way the docs prescribe:

```bash
npm run vendor-wapi-sdk   # fetch upstream, then strip .js from its relative imports
npm run wapi-check        # prove the result against the real API
```

That second step in the vendor script is not cosmetic. The SDK is written for Node's ESM rules,
where a relative import of a TypeScript file is spelled `./http.js`. TypeScript resolves that
back to `.ts` under `moduleResolution: "bundler"` — and **Turbopack does not**, so `tsc --noEmit`
passes while `next build` fails to resolve the module.

`lib/wapi.ts` is now a thin facade over it, holding only what is ours rather than the API's:
`server-only`, so importing it from a client component is a build error rather than a leaked
credential; the identity cache; and two clients, because a client holds exactly one credential.

Details that still cost real debugging time:

- **Two credentials, not interchangeable.** A session key covers messaging, media and contacts; a
  Personal Access Token covers session administration, including `connect`. The wrong *type*
  returns **403**, not 401 — `WapiAuthError.isWrongCredentialType` draws the line, and
  `npm run wapi-check` asserts it.
- **The SDK's send union forbids a caption on a document; the endpoint allows one.** `text` and
  `documentUrl` are independent optional fields in the request body, so `lib/wapi.ts` widens the
  type deliberately rather than lose the caption from every PDF the bot sends.
- **The default webhook signature is a plain string compare**, not an HMAC — the header carries
  the secret itself. wapi also supports HMAC-SHA256 per session; the handler accepts both, so
  turning that on needs no redeploy. This half is ours, not the SDK's: signature verification
  happens on the raw body before anything parses it.
- **Deliveries are acknowledged before the reply is generated**, via `after()`. Any non-2xx makes
  wapi retry with backoff, and a model turn takes seconds — holding the response open turns one
  message into several.
- **Retries still happen**, so message ids are claimed in Postgres rather than in memory:
  separate serverless invocations share no state, so an in-process `Set` would not deduplicate
  anything.
- **Sends are not safely retryable.** A timeout means the request failed, not that the message
  wasn't delivered, so nothing here retries a send.

Background on all of it: `.agents/skills/wapi-nextjs/references/api-notes.md`.

## Supporters

`/dashboard/supporters` is the list of people who have helped pay for this — **names and how they
helped, never amounts.** There is nothing else to store: the point is to say thank you, not to
keep accounts.

The two sources work differently, because they have to:

| | |
| --- | --- |
| **Yape** | Entered by hand. It is a bank transfer, and the only record is a screenshot on somebody's phone — there is nothing this app can read. |
| **Buy Me a Coffee** | Both pulled and pushed. `BUYMEACOFFEE_TOKEN` gives the page a **Pull supporters** button; a webhook pointed at `/api/coffee/webhook` means new ones arrive on their own. |

A supporter can be tied to a **WhatsApp identity**, and that is what makes the list do something
rather than just sit there:

- On `/dashboard/limits`, the person field is a searchable picker over everyone this deployment
  knows an identity for — supporters, people with a quota, recent callers, reminder owners —
  with a ★ against anyone who has chipped in. You type a name instead of pasting a raw JID.
- The bot can read the list out. Ask it who supports it and it names them.

Tying is optional: somebody can put money in without the bot ever needing to know which chat
participant they are.

### The Buy Me a Coffee webhook

Create a webhook in their developer portal pointed at `APP_URL/api/coffee/webhook`, and set its
signing secret as `BUYMEACOFFEE_WEBHOOK_SECRET`. Subscribe to `donation.created` and its siblings
— the supporters page lists exactly which.

It is shaped like the wapi receiver, for the same two reasons. The signature is **HMAC-SHA256 over
the raw body**, in `x-signature-sha256`, verified before anything parses the JSON — `req.json()`
would consume the stream and leave nothing to hash. And the delivery is **acknowledged first**,
with the work done in `after()`: a failed delivery is retried four more times with exponential
delays, so a slow handler would turn one coffee into five.

Two deliberate refusals. Without a signing secret the route answers `503` rather than accepting
unverified writes into the list. And their **Send test event** button, which sets
`live_mode: false`, is accepted and *not* stored — it proves the endpoint and the secret without
inventing a supporter.

**One person can hold several identities, and usually does.** WhatsApp gives the same human a
phone JID, a LID and now a username, and none of them is derivable from the others — wapi maps a
phone to a LID and back, and nothing resolves a username at all. So somebody who is
`188025162178706` to the bot in a group and `_cris.fast` to his friends needs both recorded, or
whichever one you did not type simply never matches and nothing says why.

The field takes a **comma-separated** list, in any spelling: `51999888777, +51 999 888 777,
@username, 188025162178706`. Commas rather than spaces, because a space belongs inside a phone
number far more often than between two identities. Each is normalised to exactly the shape the
webhook derives from an incoming sender, and `npm run supporters-check` asserts that specific
equality — if those two ever drift, the star simply never appears.

Votes key on the **supporter**, never on the identity used to cast them, so backing something as
your LID and again as your username counts once.

## The roadmap

Supporters decide the order things get built in. Ask the bot what is next, back what you want, or
suggest something — all in the chat, since the identity is already there.

**Voting ranks things. It never switches a feature on.** That is not a simplification: `features`
is keyed on `key` alone, so it is global, and one supporter "unlocking" summaries would turn it on
for every group the bot sits in. The roadmap produces an order; a human still builds the thing.

| | |
| --- | --- |
| **Weight** | Your coffee count — a count, never money, so the supporters page keeps its promise. |
| **Cap** | `min(coffees, 5)`. Gratitude stays uncapped and the true count still shows; only influence saturates. |
| **Decay** | None. A coffee from last year still counts. |
| **Open votes** | Three at a time. A fourth asks you to drop one; a shipped item frees its slot automatically. |
| **Proposing** | Supporters suggest, Jibaru approves. Curated list, open suggestions. |

The weight is looked up when the tally is computed rather than stored on the vote, so buying
another coffee retroactively strengthens every vote you already hold — and a supporter removed
from the list takes their weight out with them.

Counts are public on the landing page; **who voted for what never is.** Naming that would turn a
small group's preferences into a public record.

Supporters also get a higher rate limit — `BOT_SUPPORTER_RATE_LIMIT`, five a minute by default.
It is computed rather than stored, so removing somebody reverses it; an explicit row on
`/dashboard/limits` still overrides.

```bash
npm run roadmap-check   # the weighting, the cap, and the double-vote guard
```

That last one is the reason the check exists. Voting twice must not double a weight — it is a
primary key on `(item_id, supporter_id)`, it costs nothing at write time to get wrong, and it corrupts
every tally afterwards without anything saying so.

## Open source, and the bill

Both halves are open, and a star is the only thing either asks for:

- ⭐ **[Jibaru/wspbot](https://github.com/Jibaru/wspbot)** — this bot. The webhook, the turn,
  every tool, the dashboard, and the checks that keep it honest.
- ⭐ **[crafter-station/wapi](https://github.com/crafter-station/wapi)** — the WhatsApp gateway.

Running it is not free: every answer is an OpenAI call, and the whole thing sits on a VPS somebody
pays for. If you would like to help with the credits:

- ☕ **[buymeacoffee.com/jibaru](https://buymeacoffee.com/jibaru)** — from anywhere.
- 📱 **Yape** — for Peru. The code is on [the landing page](https://wspbot.crafter.run), and in
  [`public/yape.png`](public/yape.png).

Entirely optional, and code is just as welcome as money.

The bot knows all of this about itself. Ask it where its source is, or how wapi works, and it will
tell you — and if you offer to help with the bill, it will send the code. It never brings any of
it up unprompted.

## Layout

```
app/api/wapi/webhook/route.ts    inbound: verify, ack, then reply in after()
lib/signature.ts                 webhook signature verification, on the raw body
lib/mentions.ts                  parsing WhatsApp message nodes, "is this for me?"
lib/inbound-media.ts             decrypting what arrived attached

lib/agent.ts                     the model turn: prompt, web search, every tool
lib/features.ts                  the registry: switches, tool ownership, self-description
lib/about.ts                     what the bot knows about itself
lib/memory.ts                    facts, scoped per chat or global
lib/tasks.ts                     the per-chat checklist
lib/reminders.ts                 scheduled work; lib/reminder-runner.ts fires it
lib/rate-limit.ts                per-person quotas, checked before anything costs money
lib/transfer.ts                  moving a group's context into another group
lib/supporters.ts                who chipped in; the Buy Me a Coffee client
lib/roadmap.ts                   what to build next, and the weighted tally
lib/people.ts                    every identity this deployment knows, for the picker
lib/summaries.ts                 scheduled digests: schedules, the message log, the transcript
lib/moderation.ts                removing somebody from a group: the reasons not to
lib/chime.ts                     chiming in: which groups, how restrained, and why not now
lib/chime-runner.ts              fires it, through the ordinary turn
lib/summary-recorder.ts          writing down a recorded group, describing its pictures
lib/summary-runner.ts            composing a digest and posting it
lib/cron.ts                      five-field cron, as "does this minute match?"
lib/usage.ts                     token accounting and the cost estimate

proxy.ts                         gates every dashboard page in one place
lib/auth.ts                      bcrypt at sign-in, a signed cookie thereafter
app/login/                       the sign-in page and its server action
app/page.tsx                     the public landing page; app/landing.css its brand styles
app/dashboard/                   the dashboard, one route per section

lib/wapi.ts                      thin facade over the vendored SDK
lib/wapi-sdk/                    the official wapi SDK, vendored
lib/stickers.ts                  the sticker library: decrypt, dedupe, describe, store
lib/sticker-maker.ts             ffmpeg: anything -> 512x512 WebP, animation preserved
lib/render-html.ts               Chromium: model-written HTML -> a picture, with no network
lib/audio.ts                     TTS output -> Ogg/Opus, the voice-note format
lib/video.ts                     anything -> H.264/AAC MP4, the format that plays
lib/ffmpeg.ts                    shared ffmpeg runner and scratch directories
lib/fetch-media.ts               guarded remote downloads (SSRF, redirects, size cap)

lib/github.ts                    GitHub: the account, the permission layer, the REST client
lib/sticker-site.ts              the sticker library as a static site, ready to commit
lib/secret-box.ts                sealing the one credential that should not be legible in a dump
lib/notion.ts                    Notion OAuth and the page operations
lib/oauth-state.ts               the signed state that binds a connection to a chat
lib/sheets.ts                    Google Sheets, read and write
lib/youtube.ts                   YouTube through agentic-yt: limits, wording, re-encoding
lib/session.ts                   noticing a dropped session and reconnecting it
lib/db.ts                        Postgres pool and the idempotent schema
lib/config.ts                    environment, validated
```
