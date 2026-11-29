// Discord REST helpers. Every helper takes the Worker env so tests can point
// DISCORD_API_BASE at a local mock; production leaves it unset.

export class DiscordError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

function apiBase(env) {
  const raw = env?.DISCORD_API_BASE;
  if (typeof raw === "string" && raw) {
    try {
      const url = new URL(raw);
      const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
      if (url.protocol === "https:" || local) return url.toString().replace(/\/+$/, "");
    } catch {
      /* fall through to production */
    }
  }
  return "https://discord.com/api/v10";
}

export async function discordFetch(env, auth, path, { method = "GET", body } = {}) {
  const headers = { accept: "application/json" };
  if (auth?.token) headers.authorization = auth.bot ? `Bot ${auth.token}` : `Bearer ${auth.token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  let response;
  try {
    response = await fetch(`${apiBase(env)}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new DiscordError("discord_unreachable", 0);
  }

  if (!response.ok) {
    throw new DiscordError(`discord_api_${response.status}`, response.status);
  }
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    throw new DiscordError("discord_invalid_response", 0);
  }
}

export async function exchangeCode(env, code, redirectUri) {
  const params = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    client_secret: env.DISCORD_CLIENT_SECRET,
    grant_type: "authorization_code",
    code,
  });
  if (redirectUri) params.set("redirect_uri", redirectUri);

  let response;
  try {
    response = await fetch(`${apiBase(env)}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
  } catch {
    throw new DiscordError("discord_unreachable", 0);
  }
  if (!response.ok) throw new DiscordError("token_exchange_failed", response.status);
  const data = await response.json().catch(() => null);
  if (!data || typeof data.access_token !== "string") throw new DiscordError("token_exchange_failed", 0);
  return data.access_token;
}

export async function getOauthUser(env, accessToken) {
  const data = await discordFetch(env, { token: accessToken }, "/oauth2/@me");
  if (!data || data.application?.id !== env.DISCORD_CLIENT_ID) {
    throw new DiscordError("token_audience_mismatch", 0);
  }
  const user = data.user;
  if (!user || typeof user.id !== "string" || typeof user.username !== "string") {
    throw new DiscordError("discord_invalid_response", 0);
  }
  return {
    id: user.id,
    username: user.username,
    avatar: typeof user.avatar === "string" ? user.avatar : null,
  };
}

export async function getChannel(env, channelId) {
  return discordFetch(env, { token: env.DISCORD_BOT_TOKEN, bot: true }, `/channels/${encodeURIComponent(channelId)}`);
}

export async function getGuildMember(env, guildId, userId) {
  return discordFetch(
    env,
    { token: env.DISCORD_BOT_TOKEN, bot: true },
    `/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}`,
  );
}

export async function createMessage(env, channelId, payload) {
  return discordFetch(env, { token: env.DISCORD_BOT_TOKEN, bot: true }, `/channels/${encodeURIComponent(channelId)}/messages`, {
    method: "POST",
    body: payload,
  });
}

export async function editMessage(env, channelId, messageId, payload) {
  return discordFetch(
    env,
    { token: env.DISCORD_BOT_TOKEN, bot: true },
    `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
    { method: "PATCH", body: payload },
  );
}
