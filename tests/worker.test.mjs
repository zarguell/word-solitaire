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
