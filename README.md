# Word Solitaire

A daily and endless word-category solitaire for the web and Discord. Ships as a
Cloudflare Worker with static assets, a D1 database, and a full Discord
application: an Activity that runs inside Discord, a bot that posts daily
boards/results/milestones, and `/word-solitaire*` slash commands.

Production: **https://word-solitaire.sechostlab.com**
Source: **https://github.com/zarguell/word-solitaire**
Privacy: **https://word-solitaire.sechostlab.com/privacy/**
Terms: **https://word-solitaire.sechostlab.com/terms/**
Credits: **https://word-solitaire.sechostlab.com/credits/**
Discord page: **https://word-solitaire.sechostlab.com/discord/**
Discord setup: **[docs/discord-app.md](docs/discord-app.md)** (manual portal
steps; the game itself works without them).
Runtime and dependency policy: **[docs/runtime.md](docs/runtime.md)** (why
`.nvmrc` pins Node 24 and how the Node 26 upgrade is deferred).

The level manifest is reproducible, and every shipped board is checked by the
solver in the test suite.

## How the game works

The board has four empty foundation slots, a waste/stock row and four or five
tableau columns.

- A **category card** (gold border, crown badge, theme tab) is dragged, or tapped
  and then tapped onto a destination, from the tableau or waste to an empty
  foundation slot. That opens the category at 0 of N.
- **Word cards** are dragged onto the open category whose words they belong to.
  At N of N the category clears and the slot frees up. A wrong drop is free: the
  card shakes and snaps back. A grabbed face-up card takes every face-up card
  below it in the column, whatever their categories: the pile moves as one block
  and costs one move. Cards above it stay. A run of same-category words plays
  onto its open foundation as one move and can clear the whole category at once.
  A category card can also be parked on an empty column. A minority of mapped
  words (30%) render a Twemoji icon instead of the word; the label stays as the card's accessible name and
  tooltip, and the card plays like a text card.
- A column that loses its last exposed card flips the next face-down card for
  free.
- Tapping a card picks it up; tapping a slot or column attempts to send it
  there. The game never picks a destination and never marks which ones are
  legal: a held card makes every slot and column a destination, all looking
  alike, and a wrong one shakes and stays put. Knowing where a card belongs is
  the play. Dragging works the same way. Tapping the stock draws; an empty stock
  recycles the waste for one move.
- Clear every category before the moves run out. Undo and hints have a
  per-board budget.

**Daily** is one seeded board per Eastern calendar day (EST/EDT), identical for
everyone. It rolls over at midnight in `America/New_York`, so the reset follows
daylight saving: 05:00 UTC in winter, 04:00 UTC in summer. **Endless** is a
deterministic board per level with a difficulty ramp.

A category that appeared in one of the previous **20 levels** is kept off the
next board, so a climb does not serve the same theme twice in a row. The window
is `CATEGORY_REPEAT_WINDOW` in `public/js/level.js`; with six categories per
board it needs 120 distinct categories, and the pool has 139. If it ever has
fewer than that, the least recently seen categories return first rather than
the window failing outright.

## What Discord adds

| Feature | Behaviour |
| --- | --- |
| Install | `/discord/` page with an Add-to-Discord button; the invite is built client-side from the public client id in `/api/config`. |
| Activity | `/word-solitaire` or a **Play** button launches the game inside Discord. |
| Identity | OAuth via the Embedded App SDK; daily results and endless progress are linked to the Discord account. |
| Daily card | 00:05 ET: each enabled channel gets the daily embed + Play button. |
| Daily summary | 23:55 ET: each enabled channel gets that guild's results (players, solves, top five). |
| Player record | On a daily finish, the bot posts (or edits) the player's result card in the channel where the Activity was launched. |
| Milestones | Every 10th cleared endless level posts to the guild's configured channel, including one reached offline once the client syncs. |
| Commands | `/word-solitaire-setup` (Manage Server), `/word-solitaire-stats`, `/word-solitaire-forget`. |

Web players keep playing anonymously (local id, no Discord account) and are
counted in the global daily totals. Only Discord players get channel posts.

## Stack

| Piece | Where | Notes |
| --- | --- | --- |
| Game engine | `public/js/engine.js` | Pure reducer: `applyMove` returns a new state, plus an A* solver for precomputation. No DOM. |
| Level builder | `public/js/level.js` | Seeded PRNG, category selection, dealing, solvable-by-construction fallback. |
| Daily clock | `public/js/time.js` | Eastern date, daily number, previous date, next reset and countdown; shared by the client and the Worker. |
| Content bank | `public/js/content.js` | 60+ categories in 13 themes, 4-6 words each, stable ids. |
| Picture cards | `public/js/icons.js`, `public/js/icon-cache.js`, `public/icons/twemoji/`, `public/icon-qc/` | 394 vendored Twemoji SVGs (CC BY 4.0); 390 words mapped across the 139 categories, and 30% of mapped cards render the icon. Icons are fetched once and cached as data URIs, so a card shows its word rather than a blank face until the bytes are local. `/icon-qc/` lists every mapping, same-category duplicate icons and coverage. |
| UI | `public/js/app.js`, `public/styles.css` | Vanilla ES modules, pointer drag + tap-to-select, local save and sync outbox. |
| Activity auth | `public/js/discord.js` + `public/vendor/embedded-app-sdk.js` | Discord SDK handshake, code exchange, session token. |
| Level manifest | `public/data/levels.json` | 1,096 dailies + 500 endless levels, every natural board solver-checked. |
| Worker | `worker/index.js` | API, interactions, OAuth exchange, bot posts, cron. |
| Discord helpers | `worker/lib/discord.js`, `worker/lib/verify.js` | REST calls and Ed25519 request verification. |
| Data | D1 `word-solitaire` | Sessions, players, results, progress, channels, rate limits. |
| Legal | `public/privacy/`, `public/terms/`, `public/credits/`, `public/discord/`, `public/legal.css` | Static, public; the Discord page's only script is the invite builder. |

The client generates boards itself from the manifest (`seed` + category ids +
budget), so the Worker never solves a level at request time.

## Run locally

```bash
cd word-solitaire
cp .dev.vars.example .dev.vars        # Discord values optional for the web game
npx wrangler d1 migrations apply word-solitaire --local
npx wrangler dev
```

Open http://localhost:8787. Without Discord secrets the web game and the
anonymous API work; `/api/interactions` returns 501 and no bot messages are
posted. Set `DISCORD_API_BASE` in `.dev.vars` only to point the Worker's REST
calls at a mock during local tests.

Tests:

```bash
npm test
```

Covers the engine rules, deterministic boards, solver replay, the full manifest,
the picture-card map (every mapped word exists and its vendored SVG is present),
the Ed25519 interaction checks, launch responses, setup permissions, and the
anonymous web result path.

## Deploy

Pushes to `main` deploy through the **Cloudflare Workers Builds** integration
for this repository. The build command runs the tests, then the deploy command
runs `wrangler deploy`. No GitHub API token or repository secret is involved:
Cloudflare's Git connection authenticates the deploy, and the Discord Worker
secrets stay in Cloudflare. D1 migrations are applied separately (step 2) when
the schema changes; the build never touches the database.

One-time connection in the Cloudflare dashboard:

1. Workers & Pages → **word-solitaire** → **Settings** → **Builds**.
2. Connect `zarguell/word-solitaire`; production branch `main`.
3. Root directory `/`; build command `npm ci && npm test`; deploy command
   `npm run deploy`.
4. Save. Every push to `main` builds, tests and deploys.

`npm run deploy:ci` is an optional all-in-one
(`CI=true wrangler d1 migrations apply word-solitaire --remote && wrangler deploy`)
for a runner whose token can edit D1; the Workers Builds deploy stays Worker-only.

### Manual deploy (fallback)

1. Level manifest (committed; rebuild after editing content or difficulty):

   ```bash
   npm run build:levels
   node scripts/build-levels.mjs --days 30 --endless 30   # quick sample
   ```

   Every natural deal is solved; deals without a solution are rejected. The
   fallback deal is solvable by construction (one category per column, category
   card exposed). Deals promote two category cards to exposed column ends so the
   opening never forces a blind stock draw, then re-solve.

   Results are cached in `scripts/.level-cache.json`, keyed by a hash of
   `engine.js`, `level.js` and `content.js`. A rebuild only re-solves levels
   whose deal changed, so after a rule edit the first pass is full and later
   passes are seconds. Pass `--fresh` to ignore the cache.

2. Database:

   ```bash
   CI=1 npx wrangler d1 migrations apply word-solitaire --remote
   ```

3. Worker secrets and Discord portal settings: follow
   [docs/discord-app.md](docs/discord-app.md). The four secrets are
   `DISCORD_PUBLIC_KEY`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`,
   `DISCORD_BOT_TOKEN`.

4. Deploy (CI does this on push once the secrets are set):

   ```bash
   npx wrangler deploy
   ```

`wrangler.jsonc` binds `word-solitaire.sechostlab.com` as a Worker custom
domain; the DNS record and certificate are created on deploy. The board resets
at midnight Eastern, but cron triggers are UTC-only. Two expressions cover both
DST offsets for both events, and the Worker acts only when the Eastern clock
matches:

| Event | Cron | Eastern time |
| --- | --- | --- |
| Daily boards | `5 4,5 * * *` | 00:05 EDT / 00:05 EST |
| Daily summaries | `55 3,4 * * *` | 23:55 EDT / 23:55 EST |

That is four invocations a day and two triggers, under the Workers Free plan's
five-cron-per-account limit. The off-offset run is a no-op; the other acts, and
in the summer slot it doubles as a one-hour retry.

5. Register the commands:

   ```bash
   DISCORD_CLIENT_ID=<app id> DISCORD_BOT_TOKEN=<bot token> node scripts/register-commands.mjs
   ```

6. In a channel: `/word-solitaire-setup`. It posts today's daily immediately.

The game runs on the web before any of this; the Discord features activate once
the app exists and the secrets are set.

## Discord architecture

The Activity is a normal web page served through Discord's proxy
(`<app>.discordsays.com`), which maps `/` to this Worker. API calls travel the
same origin.

```
Discord client
  └── iframe: Activity page (our assets, proxied)
        ├── SDK ready → authorize → code
        ├── POST /api/token {code, guildId, channelId}
        │     Worker → Discord OAuth token → /oauth2/@me
        │     Worker → bot getChannel/getGuildMember → launch check → D1 session
        └── game API calls with Bearer <session token>
              Worker → D1 + bot messages
```

- The Worker keeps a random 32-byte session token, stores only its SHA-256, and
  expires it after 12 hours. The OAuth token is returned once to complete the
  SDK handshake and is never stored.
- The token exchange requires a recent launch recorded from a signed
  interaction, the bot must be able to see the channel, and the user must be in
  the guild.
- Every game write that carries a bearer token uses the Discord identity; an
  invalid or expired token returns 401 and is never silently downgraded to the
  anonymous id.
- Interaction signatures are Ed25519-verified over `timestamp + body`, with a
  300-second timestamp window.

### API

| Route | Purpose |
| --- | --- |
| `GET /api/config` | Public client id + whether the Discord app is configured |
| `GET /api/health` | Liveness + Discord configuration |
| `POST /api/interactions` | Discord interactions (PING, launch, setup, stats, forget, Play button) |
| `POST /api/token` | OAuth code exchange → session token |
| `POST /api/daily/result` | Record a daily result; post/edit the player card |
| `GET /api/progress` | Read the caller's climb and today's daily result, by session token or `?playerId=` |
| `POST /api/progress` | Record endless progress, including a chain replayed after a dead spot; milestone every 10 levels |

`POST /api/progress` takes `{ level, from? }`. `level` is the highest cleared
level; `from` is the first level of the run this device is claiming (an offline
climb sends several at once). The Worker requires the run to start at the
account's next level, advances to `level`, and posts every tenth level inside
the run. A missing `from` is a one-level claim, which is what older clients sent.
The run itself is still asserted by the client, so server-side replay
verification remains the integrity gap noted below.

`GET /api/progress` returns `{ level, cleared, date, daily }`. `date` is the
current Eastern daily date, and `daily` is the caller's result for it (or
`null`). The client uses it to restore a day it already played when its
`localStorage` copy is gone, so the once-per-account daily cannot be replayed.

## Level pipeline

- `seedFor(mode, key, attempt)` hashes to a 32-bit seed; shuffles use
  `mulberry32`, so builds are identical in Node, the browser and tests.
- Difficulty: 5 categories through level 15 then 6; 4 tableau columns then 5;
  face-down ratio 0.38 → 0.58; buffer 15 → 6. Daily is fixed at 5 categories, 4
  columns, 4 foundation slots.
- Manifest entries are `{ s: seed, m: maxMoves, c: [categoryIds], safe?: 1 }`.
  Past the manifest window (2029-11-27 or level 500) the client uses the safe
  builder, so endless mode never runs out.
- `maxMoves = solver baseline + difficulty buffer`. The builder replays the
  solver's path and fails if it does not win.
- Every generated board deals at least two category cards to distinct tableau
  columns and promotes them to exposed column ends, so the opening never
  requires a blind stock draw. The deal is re-solved after this adjustment.

## Quality signals

```bash
npm run audit:levels
```

Reads the committed manifest and prints: board shape and face-down ratio, the
solver baseline and move budget per tier, opening choices, how a simple greedy
player fares inside the budget, whether the optimal first move has winnable
alternatives, and content variety (category reuse, consecutive-day overlap,
duplicate word labels, word lengths, picture-card coverage). It is read-only and
not part of the build. For icon review, open `/icon-qc/`; it flags same-category
duplicate icons (for example, the old five identical Tennis balls).

The live signal is the daily result itself. Each `daily_results` row stores
`won`, `moves_used` and `moves_left`, and the Discord daily summary posts the
guild solve rate. A healthy daily sits in the 50-80% solve range with players
using most of the budget; the endless tiers should be checked against the same
data after launch. The current audit flags the late endless budgets as much
tighter than the daily (6 moves of slack vs 9, on a larger 6-category board).

## Offline and weak connections

The game is playable when the network is not. Three caches and one outbox keep
the board complete and the account in step:

| Piece | What it does | Cost |
| --- | --- | --- |
| Manifest cache | `/data/levels.json` is stored after the first load; an offline reload builds the same boards instead of falling back to procedural ones. | ~200 KB of `localStorage` |
| Full level save | The built level for each mode is stored beside its session, so a reload mid-level restores the exact board even if the manifest is missing, rebuilt, or a deploy behind. The fingerprint must still match. | 10-30 KB per mode |
| Icon cache | Each Twemoji SVG is fetched once and kept as a data URI; cards render the word until the icon is local, then swap. No card is ever blank. | ~1.5 KB per icon, capped at 260 entries |
| Sync outbox | Progress and daily writes are appended to a persisted outbox before the network is tried, retried on reconnect, on visibility change, on the 30-second tick and on page close (`keepalive`), and removed only when the Worker answers. | one merged entry per mode/day |

Preloading is deliberately small. On an idle tick the client builds the current
endless level, the next three, and today's daily, and warms only their picture
icons: roughly 40-60 tiny static SVG requests, no server work beyond cached
assets and no solver cost in the browser. Warming a whole manifest would mean
thousands of files for boards that may never be played.

Sync is last-writer-wins per field, with the account as the durable copy:

- **Server ahead** (new device, cleared storage): the client adopts the account's
  climb instead of starting over.
- **Local ahead** (played through a dead spot): the client sends the missing run
  of levels in one write, starting at the account's next level, and the Worker
  posts any milestone inside that run. A run that would skip levels the account
  never recorded is refused so the client resyncs rather than inventing them.
- **Both at the same level**: nothing moves; a replay is idempotent because both
  writes upsert.

The daily has the same problem and the same answer. `GET /api/progress` carries
the caller's result for the current Eastern date, and the client adopts it: the
home screen shows the day as played, the result is marked submitted so a second
write cannot land, and the daily button no longer deals a fresh board. If
`?mode=daily` already opened a board before the read arrived, the board is put
away and an "already played" sheet is shown instead, so a new device or a
cleared origin cannot replay the day.

A cleared level whose write has not landed yet shows as `not synced yet` on the
home screen, and the result sheet says the score is saved on the device. If
`localStorage` is unavailable at all (private mode, full quota), the game says so
rather than pretending the climb is durable.

What this cannot recover: a clear made with no connection, with storage
unavailable, and with the page closed before either the outbox write or a
`keepalive` delivery succeeds. Nothing on the server can know about a level it
was never told about; the outbox and the reconnect flush shrink that window to
the moment the game is closed.

## Persistence and privacy

- The client stores the current board, undo history (capped), endless progress,
  daily state, the level manifest, a capped icon cache and the sync outbox in
  `localStorage`. Sessions and levels are keyed by a board fingerprint, so a
  rebuilt manifest cannot restore a mismatched board.
- Web identities are anonymous UUIDs hashed before storage. Discord identities
  are the Discord user id, username and avatar. The worker stores no IP
  addresses, emails or OAuth tokens.
- Sessions are hashed; display names are trimmed to 24 characters; every bot
  payload disables mentions. Write APIs are rate-limited in D1 with a fixed
  60-second window: 30 results/progress calls per Discord user (or web IP) and
  20 token exchanges per IP, returning `429` with `Retry-After: 60`. Discord
  interactions are gated by Ed25519 signatures instead of IP limits (they arrive
  from Discord's shared egress); JSON bodies are capped at 4 KiB and
  interactions at 32 KiB.
- No raw IP addresses are stored: the rate limiter keeps a truncated SHA-256 of
  the request IP for at most 24 hours. Daily results are pruned after 400 days;
  anonymous endless progress is pruned after 400 days without an update.
  Discord sessions expire after 12 hours; launch records are pruned daily.
- `/word-solitaire-forget` deletes the caller's sessions, results, progress,
  milestones, launches and player row. Messages already posted in Discord stay
  in the channel (the bot would need to delete them individually).
- Results older than 400 days are pruned by the nightly cron, along with
  anonymous progress untouched for 400 days, expired sessions and old launches.
- Public legal pages: `/privacy/` and `/terms/` (also the URLs for the Discord
  app's General Information → Terms of Service / Privacy Policy fields).

## Design notes

- Cards stay words unless a mapped word falls inside the 30% picture rate: those
  cards render a Twemoji icon, keep the word as accessible name/tooltip, and
  follow the same category logic. Text cards stay fully readable; spacing
  compresses only when a column would exceed the board height.
- Category cards are distinguished by a gold border, crown badge and theme tab,
  not by color alone.
- Legal destinations are never highlighted, in a tap or a drag. Only the three
  per-board hints point at a move. A wrong drop is free, so a destination can be
  tried to test a guess; the trade-off is accepted deliberately, because the
  alternative (showing which drops are valid) plays the game for the player.
- Motion: deal-in, flips, foundation clears, rejected-drop wiggle, low-move
  pulse. Sound is synthesized WebAudio (off switch in Settings).
- CSP allows Discord framing (`frame-ancestors`) and blocks everything else;
  `X-Frame-Options` is intentionally absent so the Activity can load.
- `prefers-reduced-motion` is not yet honored.

## Follow-ups

- A public daily leaderboard page (the D1 rows exist).
- Server-side replay verification for competitive seasons (still the largest
  integrity gap: result/progress values are client-asserted).
- A web identity secret so an anonymous player id is an ownership proof, not
  just a write capability.
- A service worker for the app shell itself (boards and icons already replay
  from cache; the HTML/CSS/JS still need a network load).
- More picture-card mappings and optional alternate icon sets. The pruned
  corpus only ships the 390 icons the content bank maps; adding a word means
  vendoring one more file.
