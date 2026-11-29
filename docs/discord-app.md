# Discord app setup (Activity + bot)

The game at https://word-solitaire.sechostlab.com works on the web without
Discord. This checklist turns on the Discord application: the Activity that
plays inside Discord, the bot that posts daily boards/results/milestones, and
the `/word-solitaire*` commands.

Only a Discord application owner can create the app and set its portal URLs, so
these steps are manual. Everything in code is already wired.

## 0. What the Worker expects

| Secret | Where it comes from |
| --- | --- |
| `DISCORD_PUBLIC_KEY` | Developer portal → General Information → Public Key |
| `DISCORD_CLIENT_ID` | Developer portal → General Information → Application ID |
| `DISCORD_CLIENT_SECRET` | Developer portal → OAuth2 → Client Secret |
| `DISCORD_BOT_TOKEN` | Developer portal → Bot → Reset Token |

`DISCORD_API_BASE` is a local-testing override only. Never set it in production.

## 1. Create the application

1. https://discord.com/developers/applications → **New Application** →
   `Word Solitaire`.
2. **General Information**: copy the **Application ID** and **Public Key**.
   Set the public policy URLs there as well:
   - Terms of Service URL: `https://word-solitaire.sechostlab.com/terms/`
   - Privacy Policy URL: `https://word-solitaire.sechostlab.com/privacy/`
3. **OAuth2**: copy the **Client Secret**. Add `https://127.0.0.1` as a
   redirect and save. The Embedded App SDK's `authorize` call fails without a
   configured redirect (Discord verifies the parameter even though the Activity
   handshake is a postMessage exchange).
4. **Bot** → **Reset Token** and copy it. The bot needs no privileged intents.

## 2. Set the Worker secrets before the interactions URL

The interactions endpoint verifies every request with the public key. Discord
verifies the endpoint immediately when you save it in the portal, so set the
secrets first:

```bash
cd word-solitaire
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
```

`/api/health` should now report `"discord": true` (it does not expose the
values). The daily-posting bot and the Activity are both driven by these.

## 3. Enable the Activity

In the application:

1. **Activities → Settings → Enable Activities**.
2. **Supported Platforms**: tick **Web**, **iOS** and **Android**. Only Web is
   on by default; phones otherwise get “this activity is unsupported on this OS”.
3. **URL Mappings**:

   | Prefix | Target |
   | --- | --- |
   | `/` | `https://word-solitaire.sechostlab.com/` |

   The game calls `/api/*` on the same origin, so the single mapping also carries
   the Worker API through Discord's proxy.

4. Do **not** create a normal chat command named `word-solitaire`; the entry
   point command must be the primary entry point. The registration script
   deletes a conflicting CHAT_INPUT command if one exists.

## 4. Interactions endpoint

**General Information → Interactions Endpoint URL**:

```
https://word-solitaire.sechostlab.com/api/interactions
```

Saving must succeed. Discord sends a signed PING; the Worker answers with a
pong. A failure means the public key secret, the deployment, or the domain is
wrong. Do not continue until it saves.

## 5. Install the app

Open this as a server owner (or someone with Manage Server), replacing the app
id:

```
https://discord.com/oauth2/authorize?client_id=<app id>&scope=bot%20applications.commands&permissions=54272
```

`54272` = View Channel (1024) + Send Messages (2048) + Embed Links (16384) +
Attach Files (32768). The bot appears offline: it is HTTP-interactions and REST
only, with no gateway connection.

Private channels still need an explicit View Channel overwrite for the bot.

## 6. Register the commands

```bash
DISCORD_CLIENT_ID=<app id> DISCORD_BOT_TOKEN=<bot token> node scripts/register-commands.mjs
```

This registers:

| Command | Purpose |
| --- | --- |
| `/word-solitaire` | Primary entry point; launches the Activity |
| `/word-solitaire-setup` | Manage Server: daily board + results in this channel (option `enabled:false` turns it off) |
| `/word-solitaire-stats` | Ephemeral record: dailies, wins, best, streak, endless best |
| `/word-solitaire-forget` | Deletes the caller's stored data |

Re-run the script after changing command names or options.

## 7. Turn on a channel

In the channel where daily posts should live:

```
/word-solitaire-setup
```

The channel is stored in D1 and immediately gets today's daily card with a
**Play daily** button. The button and `/word-solitaire` both launch the
Activity.

The board resets at midnight Eastern (EST/EDT, so 05:00 UTC in winter and 04:00
UTC in summer). The bot posts the new daily to every enabled channel at 00:05
Eastern and the guild summary at 23:55 Eastern. Cron triggers are UTC-only, so
two expressions (`5 4,5 * * *` and `55 3,4 * * *`) cover both DST offsets and
the Worker posts only when the Eastern clock matches. Every 10th cleared endless level also posts a milestone.

## 8. Play

- Inside Discord: `/word-solitaire` or any **Play** button.
- On the web: https://word-solitaire.sechostlab.com.

The same board fingerprint is used in both places for a given day; Discord
results are linked to the Discord account and posted in the launch channel,
while web results stay anonymous but count in the daily totals.

## How the auth works

1. Discord launches the Activity iframe and the vendored Embedded App SDK
   completes its handshake.
2. The SDK returns a one-time OAuth code. The client POSTs it to `/api/token`
   with the guild/channel from the SDK context.
3. The Worker exchanges the code with the client secret, verifies the OAuth
   audience, checks that the bot can see the channel and that the user is in
   the guild, and requires a recent launch recorded from a signed interaction.
4. The Worker creates its own 12-hour session token (SHA-256 hashed in D1) and
   returns it with the OAuth token. The client calls `sdk.commands.authenticate`
   and then uses only the session token for game API calls.
5. Game endpoints resolve the bearer token to the Discord user; a bad or expired
   token is rejected, never silently downgraded to the anonymous id. The client
   holds the same rule: inside an Activity a write with no session token is
   refused and queued rather than sent anonymously, and `S.daily.submitted` is
   only set once the write actually landed. Before that, a slow handshake made
   the daily land under the anonymous `playerId` hash with no channel post and
   no retry.

## Turning the game off

Set `ACTIVITY_DISABLED=1` on the Worker to answer 503 for `/api/token` and the
gameplay endpoints, and to reply "temporarily unavailable" to `/word-solitaire`
and the Play button. The interactions endpoint keeps verifying (PING still
answers PONG) and the static site still loads. Remove the variable to re-enable.

```bash
npx wrangler secret put ACTIVITY_DISABLED   # value: 1
npx wrangler secret delete ACTIVITY_DISABLED
```

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| “This activity is unsupported on this OS” | Supported Platforms missing Web/iOS/Android |
| Saving the interactions URL fails | Public key secret missing/mismatched; Worker not deployed |
| Clicking Play shows “interaction failed” | The command is not the PRIMARY_ENTRY_POINT, or the Activity URL mapping is wrong |
| Token exchange 403 | The user is not in the guild, the bot cannot see the channel, or the Activity was not launched through a signed interaction |
| No daily posts | `/word-solitaire-setup` not run, bot missing View/Send permissions, or `DISCORD_BOT_TOKEN` unset |
| Interactions work but the Activity is blank | URL mapping `/` missing or pointing at the wrong host; check the browser console inside Discord |
| Game says "temporarily unavailable" | `ACTIVITY_DISABLED=1` is set on the Worker |
