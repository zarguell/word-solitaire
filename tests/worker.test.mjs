import test from "node:test";
import assert from "node:assert/strict";

import worker from "../worker/index.js";
import { dailyDate } from "../public/js/time.js";

const encoder = new TextEncoder();

async function makeKeys() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const hex = [...raw].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return { privateKey: pair.privateKey, publicKeyHex: hex };
}

async function sign(privateKey, body, timestamp = String(Math.floor(Date.now() / 1000))) {
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, privateKey, encoder.encode(timestamp + body)),
  );
  return { signature: [...signature].map((byte) => byte.toString(16).padStart(2, "0")).join(""), timestamp };
}

function interactionRequest(body, headers) {
  return new Request("https://word-solitaire.sechostlab.com/api/interactions", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function stubDb(calls) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ kind: "first", sql, args });
              return null;
            },
            async run() {
              calls.push({ kind: "run", sql, args });
              return { success: true };
            },
            async all() {
              calls.push({ kind: "all", sql, args });
              return { results: [] };
            },
          };
        },
      };
    },
  };
}

test("PING is verified with the Ed25519 public key", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const body = JSON.stringify({ type: 1 });
  const { signature, timestamp } = await sign(privateKey, body);
  const request = interactionRequest(body, {
    "x-signature-ed25519": signature,
    "x-signature-timestamp": timestamp,
  });
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKeyHex }, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: 1 });
});

test("a forged interaction signature is rejected", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const body = JSON.stringify({ type: 1 });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const request = interactionRequest(body, {
    "x-signature-ed25519": "00".repeat(64),
    "x-signature-timestamp": timestamp,
  });
  const response = await worker.fetch(request, { DISCORD_PUBLIC_KEY: publicKeyHex }, {});
  assert.equal(response.status, 401);

  // A valid signature over a different body must also fail.
  const { signature } = await sign(privateKey, body);
  const tampered = interactionRequest(JSON.stringify({ type: 1, extra: true }), {
    "x-signature-ed25519": signature,
    "x-signature-timestamp": timestamp,
  });
  const tamperedResponse = await worker.fetch(tampered, { DISCORD_PUBLIC_KEY: publicKeyHex }, {});
  assert.equal(tamperedResponse.status, 401);
});

test("stale timestamps are rejected", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const body = JSON.stringify({ type: 1 });
  const { signature, timestamp } = await sign(privateKey, body, String(Math.floor(Date.now() / 1000) - 3600));
  const response = await worker.fetch(
    interactionRequest(body, { "x-signature-ed25519": signature, "x-signature-timestamp": timestamp }),
    { DISCORD_PUBLIC_KEY: publicKeyHex },
    {},
  );
  assert.equal(response.status, 401);
});

test("the entry point responds with LAUNCH_ACTIVITY and records the launch", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const calls = [];
  const payload = {
    id: "999999999999999999",
    application_id: "123456789012345678",
    type: 2,
    token: "interaction-token",
    guild_id: "333333333333333333",
    channel_id: "222222222222222222",
    member: {
      user: { id: "111111111111111111", username: "Zac", avatar: null },
      permissions: "32",
    },
    data: { name: "word-solitaire", type: 1 },
  };
  const body = JSON.stringify(payload);
  const { signature, timestamp } = await sign(privateKey, body);
  const response = await worker.fetch(
    interactionRequest(body, { "x-signature-ed25519": signature, "x-signature-timestamp": timestamp }),
    { DISCORD_PUBLIC_KEY: publicKeyHex, DB: stubDb(calls) },
    {},
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: 12 });
  const insert = calls.find((call) => call.kind === "run" && call.sql.includes("INTO launches"));
  assert.ok(insert, "the launch must be recorded for the token exchange");
  assert.equal(insert.args[0], "111111111111111111");
});

test("the play button also launches the activity", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const payload = {
    type: 3,
    guild_id: "333333333333333333",
    channel_id: "222222222222222222",
    member: { user: { id: "111111111111111111", username: "Zac", avatar: null } },
    data: { custom_id: "ws:play" },
  };
  const body = JSON.stringify(payload);
  const { signature, timestamp } = await sign(privateKey, body);
  const response = await worker.fetch(
    interactionRequest(body, { "x-signature-ed25519": signature, "x-signature-timestamp": timestamp }),
    { DISCORD_PUBLIC_KEY: publicKeyHex, DB: stubDb([]) },
    {},
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: 12 });
});

test("setup requires Manage Server and is ephemeral", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const payload = {
    type: 2,
    guild_id: "333333333333333333",
    channel_id: "222222222222222222",
    member: { user: { id: "111111111111111111", username: "Zac", avatar: null }, permissions: "0" },
    data: { name: "word-solitaire-setup", type: 1 },
  };
  const body = JSON.stringify(payload);
  const { signature, timestamp } = await sign(privateKey, body);
  const response = await worker.fetch(
    interactionRequest(body, { "x-signature-ed25519": signature, "x-signature-timestamp": timestamp }),
    { DISCORD_PUBLIC_KEY: publicKeyHex, DB: stubDb([]) },
    {},
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.data.flags, 64);
  assert.match(json.data.content, /Manage Server/);
});

test("config reports whether the Discord app is configured", async () => {
  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/config"),
    { DISCORD_CLIENT_ID: "1", DISCORD_CLIENT_SECRET: "2", DISCORD_BOT_TOKEN: "3", DISCORD_PUBLIC_KEY: "4" },
    {},
  );
  const config = await response.json();
  assert.equal(config.clientId, "1");
  assert.equal(config.activity, true);

  const unconfigured = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/config"),
    {},
    {},
  );
  assert.equal((await unconfigured.json()).activity, false);
});

test("game writes reject a bogus bearer token instead of falling back to the body player id", async () => {
  const calls = [];
  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/daily/result", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${"ab".repeat(32)}` },
      body: JSON.stringify({
        playerId: "00000000-0000-4000-8000-000000000000",
        date: dailyDate(),
        won: true,
        movesUsed: 10,
        movesLeft: 2,
      }),
    }),
    { DB: stubDb(calls) },
    {},
  );
  assert.equal(response.status, 401);
  assert.equal(calls.some((call) => call.sql.includes("INTO daily_results")), false);
});

test("daily results still work anonymously on the web", async () => {
  const calls = [];
  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/daily/result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        playerId: "00000000-0000-4000-8000-000000000000",
        name: "Web",
        date: dailyDate(),
        won: true,
        movesUsed: 10,
        movesLeft: 2,
      }),
    }),
    { DB: stubDb(calls) },
    {},
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ok, true);
  assert.equal(result.discord, false);
  assert.ok(calls.some((call) => call.sql.includes("INTO daily_results")));
});

test("the kill switch answers 503 for gameplay calls but keeps PING working", async () => {
  const disabled = { ACTIVITY_DISABLED: "1" };

  const tokenResponse = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "code=abcdefghij",
    }),
    disabled,
    {},
  );
  assert.equal(tokenResponse.status, 503);

  const resultResponse = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/daily/result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ playerId: "00000000-0000-4000-8000-000000000000", won: true }),
    }),
    { ...disabled, DB: stubDb([]) },
    {},
  );
  assert.equal(resultResponse.status, 503);

  const { privateKey, publicKeyHex } = await makeKeys();
  const body = JSON.stringify({ type: 1 });
  const { signature, timestamp } = await sign(privateKey, body);
  const ping = await worker.fetch(
    interactionRequest(body, {
      "x-signature-ed25519": signature,
      "x-signature-timestamp": timestamp,
    }),
    { ...disabled, DISCORD_PUBLIC_KEY: publicKeyHex },
    {},
  );
  assert.equal(ping.status, 200);
  assert.deepEqual(await ping.json(), { type: 1 });
});

test("a launch under the kill switch is answered instead of opening the game", async () => {
  const { privateKey, publicKeyHex } = await makeKeys();
  const body = JSON.stringify({
    type: 2,
    guild_id: "123456789012345678",
    channel_id: "234567890123456789",
    member: { user: { id: "345678901234567890" } },
    data: { name: "word-solitaire" },
  });
  const { signature, timestamp } = await sign(privateKey, body);
  const response = await worker.fetch(
    interactionRequest(body, {
      "x-signature-ed25519": signature,
      "x-signature-timestamp": timestamp,
    }),
    { DISCORD_PUBLIC_KEY: publicKeyHex, ACTIVITY_DISABLED: "1", DB: stubDb([]) },
    {},
  );
  const payload = await response.json();
  assert.equal(payload.type, 4);
  assert.match(payload.data.content, /temporarily unavailable/);
});

test("the daily recap carries the launch button", async () => {
  const messages = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("COUNT(*) AS players")) return { players: 1, wins: 1 };
              return null;
            },
            async all() {
              if (sql.includes("FROM channels")) {
                return {
                  results: [
                    { channel_id: "234567890123456789", guild_id: "123456789012345678" },
                  ],
                };
              }
              if (sql.includes("ORDER BY moves_left DESC")) {
                return { results: [{ name: "Birder", moves_left: 4 }] };
              }
              return { results: [] };
            },
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  };
  const env = {
    DB: db,
    DISCORD_BOT_TOKEN: "bot-token",
    DISCORD_CLIENT_ID: "id",
    DISCORD_CLIENT_SECRET: "secret",
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    messages.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    // 23:55 EDT on the summary tick (03:55 UTC the next day).
    const scheduledAt = Date.UTC(2026, 5, 11, 3, 55);
    await worker.scheduled({ scheduledTime: scheduledAt, cron: "55 3,4 * * *" }, env, {}, {});
    assert.equal(messages.length, 1);
    const post = messages[0].body;
    assert.deepEqual(post.components, [
      { type: 1, components: [{ type: 2, style: 1, label: "Play daily", custom_id: "ws:play" }] },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the daily count is scoped to the player's guild, not the whole platform", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ sql, args });
              if (sql.includes("FROM sessions")) {
                return {
                  discord_id: "345678901234567890",
                  guild_id: "123456789012345678",
                  channel_id: "234567890123456789",
                  expires_at: Date.now() + 60000,
                  username: "Birder",
                  avatar: null,
                };
              }
              if (sql.includes("FROM daily_results WHERE date = ? AND player_hash = ?")) return null;
              if (sql.includes("COUNT(*) AS players")) return { players: 2, wins: 1 };
              return { count: 1 };
            },
            async all() {
              return { results: [] };
            },
            async run() {
              calls.push({ sql, args });
              return { success: true };
            },
          };
        },
      };
    },
  };

  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/daily/result", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${"cd".repeat(32)}`,
      },
      body: JSON.stringify({
        date: dailyDate(),
        won: true,
        movesUsed: 10,
        movesLeft: 2,
      }),
    }),
    { DB: db },
    {},
  );

  assert.equal(response.status, 200);
  const countQuery = calls.find((call) => call.sql.includes("COUNT(*) AS players"));
  assert.ok(countQuery, "the count runs");
  assert.match(countQuery.sql, /guild_id = \?/, "count is guild-scoped");
  assert.equal(countQuery.args[0], "123456789012345678");
});

test("a storage error in the rate limiter does not reject the result", async () => {
  // The limiter is a quota guard. Failing closed turned one D1 hiccup into a
  // 429 for everyone in the window and silently dropped their daily results.
  const db = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes("INTO rate_limits")) throw new Error("d1_unavailable");
              if (sql.includes("FROM daily_results WHERE date = ? AND player_hash = ?")) return null;
              if (sql.includes("COUNT(*) AS players")) return { players: 0, wins: 0 };
              return null;
            },
            async all() {
              return { results: [] };
            },
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  };

  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/daily/result", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        playerId: "00000000-0000-4000-8000-000000000000",
        name: "Web",
        date: dailyDate(),
        won: true,
        movesUsed: 4,
        movesLeft: 9,
      }),
    }),
    { DB: db },
    {},
  );

  assert.equal(response.status, 200);
});

test("progress can be read back for a signed-in player", async () => {
  // A climb lives on the server, so the client must be able to fetch it after a
  // reload instead of showing whatever this device's localStorage happens to
  // hold. Without this the Activity reported "Level 1" for a level-10 climb.
  const token = "a".repeat(64);
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ sql, args });
              if (sql.includes("FROM sessions")) {
                return {
                  discord_id: "318894381551845388",
                  guild_id: "g1",
                  channel_id: "c1",
                  expires_at: Date.now() + 60000,
                  username: "chuckieeeee",
                  avatar: null,
                };
              }
              if (sql.includes("FROM progress")) return { level: 10 };
              return null;
            },
            async run() {
              return { success: true };
            },
            async all() {
              return { results: [] };
            },
          };
        },
      };
    },
  };

  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/progress", {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    }),
    { DB: db },
    {},
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.cleared, 10);
  // The client plays the next uncleared level.
  assert.equal(data.level, 11);
  // No daily row for this player: the client must not invent one.
  assert.equal(data.date, dailyDate());
  assert.equal(data.daily, null);
});

/* ------------------------------------------------- progress catch-up */

function progressDb(state) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM sessions")) {
                return {
                  discord_id: "318894381551845388",
                  guild_id: "g1",
                  channel_id: "c1",
                  expires_at: Date.now() + 60000,
                  username: "chuckieeeee",
                  avatar: null,
                };
              }
              if (sql.includes("FROM progress")) return state.level ? { level: state.level } : null;
              if (sql.includes("FROM channels")) return null;
              return null;
            },
            async all() {
              if (sql.includes("FROM milestones")) {
                const [, from, to] = args;
                return {
                  results: [...state.milestones]
                    .filter((level) => level >= Number(from) && level <= Number(to))
                    .map((level) => ({ level })),
                };
              }
              return { results: [] };
            },
            async run() {
              if (sql.includes("INSERT INTO progress")) state.level = Number(args[2]);
              if (sql.includes("INTO milestones")) state.milestones.add(Number(args[1]));
              return { success: true };
            },
          };
        },
      };
    },
  };
}

function progressRequest(body) {
  return new Request("https://word-solitaire.sechostlab.com/api/progress", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${"a".repeat(64)}` },
    body: JSON.stringify({ name: "Birder", ...body }),
  });
}

const PROGRESS_ENV = { DISCORD_BOT_TOKEN: "bot-token", DISCORD_API_BASE: "https://discord.invalid/api/v10" };

test("a climb played through a dead spot is repaired after reconnect", async () => {
  // Reported case: the account last recorded level 17, the device cleared up to
  // 22 with no signal. The client replays the missing tail (18..22) in one
  // write, the account moves to 22, and the level-20 milestone that was reached
  // in the dead spot is posted now instead of being lost.
  const state = { level: 17, milestones: new Set() };
  const messages = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    messages.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await worker.fetch(
      progressRequest({ level: 22, from: 18 }),
      { ...PROGRESS_ENV, DB: progressDb(state) },
      {},
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.level, 22);
    assert.deepEqual(data.milestones, [20]);
    assert.equal(state.level, 22);
    assert.ok(state.milestones.has(20));
    assert.equal(messages.length, 1);
    assert.match(messages[0].body.embeds[0].title, /Level 20/);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("replaying a chain the account already has does not move it backwards", async () => {
  const state = { level: 22, milestones: new Set([20]) };
  const response = await worker.fetch(
    progressRequest({ level: 20, from: 18 }),
    { ...PROGRESS_ENV, DB: progressDb(state) },
    {},
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.level, 22);
  assert.equal(state.level, 22);
});

test("a chain that starts past the account's next level is refused", async () => {
  // `from` above before+1 means this device cleared levels the account never
  // recorded. The client resyncs instead of the server inventing progress.
  const state = { level: 10, milestones: new Set() };
  const response = await worker.fetch(
    progressRequest({ level: 21, from: 13 }),
    { ...PROGRESS_ENV, DB: progressDb(state) },
    {},
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_level");
  assert.equal(state.level, 10);
});

test("a milestone whose post failed is retried by the next write", async () => {
  const state = { level: 19, milestones: new Set() };
  const previousFetch = globalThis.fetch;
  let fail = true;
  const messages = [];
  globalThis.fetch = async (url, init = {}) => {
    if (fail) throw new Error("discord_unreachable");
    messages.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "2" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const first = await worker.fetch(
      progressRequest({ level: 20, from: 20 }),
      { ...PROGRESS_ENV, DB: progressDb(state) },
      {},
    );
    assert.equal(first.status, 200);
    assert.deepEqual((await first.json()).milestones, []);
    assert.equal(state.level, 20, "the level is still recorded");
    assert.equal(state.milestones.size, 0, "a failed post is not marked as delivered");

    fail = false;
    // The client replays the same write until the server acknowledges it; the
    // equal-level path is where the missed milestone is picked up.
    const second = await worker.fetch(
      progressRequest({ level: 20, from: 20 }),
      { ...PROGRESS_ENV, DB: progressDb(state) },
      {},
    );
    assert.equal(second.status, 200);
    assert.deepEqual((await second.json()).milestones, [20]);
    assert.ok(state.milestones.has(20));
    assert.equal(messages.length, 1);

    // Delivered once only: another replay posts nothing.
    const third = await worker.fetch(
      progressRequest({ level: 20, from: 20 }),
      { ...PROGRESS_ENV, DB: progressDb(state) },
      {},
    );
    assert.deepEqual((await third.json()).milestones, []);
    assert.equal(messages.length, 1);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("a stale milestone is not revived by a later write", async () => {
  // The account is at 100 with the 100 milestone delivered. An older missing
  // row (level 60) must not turn a routine replay into a stale announcement.
  const state = { level: 100, milestones: new Set([100]) };
  const previousFetch = globalThis.fetch;
  const messages = [];
  globalThis.fetch = async (url, init = {}) => {
    messages.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "3" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await worker.fetch(
      progressRequest({ level: 100, from: 100 }),
      { ...PROGRESS_ENV, DB: progressDb(state) },
      {},
    );
    const data = await response.json();
    assert.equal(data.level, 100);
    assert.deepEqual(data.milestones, []);
    assert.equal(messages.length, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("a web player can read the climb it recorded, by anonymous id", async () => {
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ sql, args });
              if (sql.includes("FROM progress")) return { level: 7 };
              return null;
            },
            async all() {
              return { results: [] };
            },
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  };
  const response = await worker.fetch(
    new Request(
      "https://word-solitaire.sechostlab.com/api/progress?playerId=00000000-0000-4000-8000-000000000000",
      { method: "GET" },
    ),
    { DB: db },
    {},
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.cleared, 7);
  assert.equal(data.level, 8);
});

/* ----------------------------------------------------- Eastern daily cron */

function cronDb({ channels = [{ channel_id: "234567890123456789", guild_id: "123456789012345678" }], calls = [], players = 1 } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ kind: "first", sql, args });
              if (sql.includes("COUNT(*) AS players")) return { players, wins: players ? 1 : 0 };
              return null;
            },
            async all() {
              calls.push({ kind: "all", sql, args });
              if (sql.includes("FROM channels")) return { results: channels };
              if (sql.includes("ORDER BY moves_left DESC")) {
                return { results: [{ name: "Birder", moves_left: 4 }] };
              }
              return { results: [] };
            },
            async run() {
              calls.push({ kind: "run", sql, args });
              return { success: true };
            },
          };
        },
      };
    },
  };
}

function recordDiscordPosts() {
  const messages = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    messages.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { messages, restore: () => (globalThis.fetch = originalFetch) };
}

test("the daily challenge posts at Eastern midnight, not UTC midnight", async () => {
  const calls = [];
  const env = { DB: cronDb({ calls }), DISCORD_BOT_TOKEN: "bot-token" };
  const discord = recordDiscordPosts();
  try {
    // 23:05 EST the night before: the UTC-side cron must not post yet.
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 10, 4, 5), cron: "5 4,5 * * *" }, env, {}, {});
    assert.equal(discord.messages.length, 0);

    // 00:05 EST: this is the Eastern reset.
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 10, 5, 5), cron: "5 4,5 * * *" }, env, {}, {});
    assert.equal(discord.messages.length, 1);
    const embed = discord.messages[0].body.embeds[0];
    assert.match(embed.title, /Daily #\d+/);
    const resets = embed.fields.find((field) => field.name === "Resets");
    assert.equal(resets.value, "midnight ET");
    const stored = calls.find((call) => call.kind === "run" && call.sql.includes("INTO channel_posts"));
    assert.ok(stored);
    assert.equal(stored.args[1], "2026-12-10");
  } finally {
    discord.restore();
  }
});

test("a summary after midnight reports the Eastern day that just ended", async () => {
  const calls = [];
  const env = { DB: cronDb({ calls }), DISCORD_BOT_TOKEN: "bot-token" };
  const discord = recordDiscordPosts();
  try {
    // 00:55 EDT on Jun 11 (the retry slot) still summarizes Jun 10, the day the
    // players actually played.
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 5, 11, 4, 55), cron: "55 3,4 * * *" }, env, {}, {});
    assert.equal(discord.messages.length, 1);
    assert.equal(discord.messages[0].body.embeds[0].footer.text, "Jun 10, 2026");
    const counted = calls.find((call) => call.kind === "first" && call.sql.includes("COUNT(*) AS players"));
    assert.equal(counted.args[1], "2026-06-10", "the summary reads the previous Eastern date");

    // 22:55 EST (03:55 UTC) is too early: that run must do nothing.
    discord.messages.length = 0;
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 10, 3, 55), cron: "55 3,4 * * *" }, env, {}, {});
    assert.equal(discord.messages.length, 0);
  } finally {
    discord.restore();
  }
});

test("today's daily result comes back with the climb", async () => {
  const today = dailyDate();
  const token = "a".repeat(64);
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("FROM sessions")) {
                return {
                  discord_id: "318894381551845388",
                  guild_id: "g1",
                  channel_id: "c1",
                  expires_at: Date.now() + 60000,
                  username: "chuckieeeee",
                  avatar: null,
                };
              }
              if (sql.includes("FROM progress")) return { level: 4 };
              if (sql.includes("FROM daily_results")) {
                return { date: today, won: 1, moves_used: 37, moves_left: 6 };
              }
              return null;
            },
            async run() {
              return { success: true };
            },
            async all() {
              return { results: [] };
            },
          };
        },
      };
    },
  };

  const response = await worker.fetch(
    new Request("https://word-solitaire.sechostlab.com/api/progress", {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    }),
    { DB: db },
    {},
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.date, today);
  assert.deepEqual(data.daily, { date: today, won: true, movesUsed: 37, movesLeft: 6 });
});

test("the primary DST slots post from the two targeted crons", async () => {
  // Summer daily: 04:05 UTC is 00:05 EDT.
  const dailyCalls = [];
  const dailyEnv = { DB: cronDb({ calls: dailyCalls }), DISCORD_BOT_TOKEN: "bot-token" };
  const dailyPosts = recordDiscordPosts();
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 6, 5, 4, 5), cron: "5 4,5 * * *" }, dailyEnv, {}, {});
    assert.equal(dailyPosts.messages.length, 1);
    assert.match(dailyPosts.messages[0].body.embeds[0].title, /Daily #\d+/);
  } finally {
    dailyPosts.restore();
  }

  // Winter summary: 04:55 UTC is 23:55 EST on Jan 14.
  const summaryCalls = [];
  const summaryEnv = { DB: cronDb({ calls: summaryCalls }), DISCORD_BOT_TOKEN: "bot-token" };
  const summaryPosts = recordDiscordPosts();
  try {
    await worker.scheduled({ scheduledTime: Date.UTC(2026, 0, 15, 4, 55), cron: "55 3,4 * * *" }, summaryEnv, {}, {});
    assert.equal(summaryPosts.messages.length, 1);
    assert.equal(summaryPosts.messages[0].body.embeds[0].footer.text, "Jan 14, 2026");
  } finally {
    summaryPosts.restore();
  }
});
