// Discord Activity bootstrap. The web game never imports the SDK: when the
// page is not inside Discord's Activity proxy this module resolves null and the
// anonymous web identity is used instead.
//
// Inside Discord:
//   1. read the public client id from /api/config
//   2. load the vendored Embedded App SDK and complete its handshake
//   3. authorize (identify + guilds) and POST the one-time code to the Worker
//   4. the Worker exchanges it and returns an OAuth token plus its own session
//      token; the SDK is authenticated and the app keeps only the session token.

const CACHE_KEY = "ws.discord.session";
const CACHE_TTL_MS = 60 * 60 * 1000;
const AUTH_TIMEOUT_MS = 12000;

let context = null;
let ready = null;

export function isDiscordActivity(locationLike = globalThis.location) {
  try {
    const host = String(locationLike?.hostname || "").toLowerCase();
    if (host.endsWith(".discordsays.com")) return true;
    return new URLSearchParams(locationLike?.search || "").get("activity") === "1";
  } catch {
    return false;
  }
}

function readCache() {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value.token !== "string" || !value.user?.id || typeof value.at !== "number") return null;
    if (Date.now() - value.at > CACHE_TTL_MS) return null;
    return value;
  } catch {
    return null;
  }
}

function writeCache(value) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(value));
  } catch {
    /* storage is an optimization here */
  }
}

function withTimeout(promise, ms) {
  let timer = 0;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function bootstrap() {
  const cached = readCache();
  if (cached) {
    context = cached;
    document.documentElement.classList.add("is-activity");
    return cached;
  }

  const configResponse = await fetch("/api/config", { cache: "no-store" });
  if (!configResponse.ok) throw new Error("config_unavailable");
  const config = await configResponse.json();
  if (!config?.clientId) throw new Error("activity_not_configured");

  const { DiscordSDK } = await import("/vendor/embedded-app-sdk.js");
  const sdk = new DiscordSDK(config.clientId);
  await sdk.ready();

  const authorization = await sdk.commands.authorize({
    client_id: config.clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    scope: ["identify", "guilds"],
  });
  const code = authorization?.code;
  if (typeof code !== "string" || !code) throw new Error("no_authorization_code");
  const redirectUri = authorization?.redirect_uri ?? sdk.configuration?.redirectUri ?? "";

  const params = new URLSearchParams({
    code,
    redirect_uri: typeof redirectUri === "string" ? redirectUri : "",
    guild_id: typeof sdk.guildId === "string" ? sdk.guildId : "",
    channel_id: typeof sdk.channelId === "string" ? sdk.channelId : "",
  });
  const tokenResponse = await fetch("/api/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  if (!tokenResponse.ok) throw new Error(`token_${tokenResponse.status}`);
  const tokenData = await tokenResponse.json();
  if (!tokenData?.session?.token || !tokenData?.access_token) throw new Error("no_session");

  await sdk.commands.authenticate({ access_token: tokenData.access_token });

  context = {
    token: tokenData.session.token,
    user: tokenData.session.user,
    guildId: tokenData.session.guildId,
    channelId: tokenData.session.channelId,
    at: Date.now(),
  };
  writeCache(context);
  document.documentElement.classList.add("is-activity");
  return context;
}

export function initDiscord() {
  if (!isDiscordActivity()) return Promise.resolve(null);
  if (!ready) {
    ready = withTimeout(bootstrap(), AUTH_TIMEOUT_MS).catch((error) => {
      console.warn("Discord Activity unavailable:", error?.message || error);
      return null;
    });
  }
  return ready;
}

export function getDiscordContext() {
  return context;
}
