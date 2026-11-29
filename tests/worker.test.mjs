import test from "node:test";
import assert from "node:assert/strict";

import worker from "../worker/index.js";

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
        date: new Date().toISOString().slice(0, 10),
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
        date: new Date().toISOString().slice(0, 10),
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
    // 23:55 UTC on the summary cron.
    const scheduledAt = Date.UTC(2026, 5, 10, 23, 55);
    await worker.scheduled({ scheduledTime: scheduledAt, cron: "55 23 * * *" }, env, {}, {});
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
        date: new Date().toISOString().slice(0, 10),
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
        date: new Date().toISOString().slice(0, 10),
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
});
