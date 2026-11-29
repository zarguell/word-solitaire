// Build the bot invite from the public client id exposed by /api/config. The
// client id is public; the bot token and client secret never reach the page.
// Permissions: View Channels (1024) + Send Messages (2048) + Embed Links
// (16384) + Read Message History (65536) = 84992.

const INVITE_PERMISSIONS = "84992";
const INVITE_SCOPE = "bot applications.commands";
const button = document.querySelector("[data-discord-invite]");
const note = document.querySelector("[data-discord-invite-note]");

function fail(message) {
  if (button) {
    button.textContent = "Discord app not configured yet";
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("href", "/discord/");
  }
  if (note) note.textContent = message;
}

async function main() {
  if (!button) return;
  try {
    const response = await fetch("/api/config", { cache: "no-store" });
    if (!response.ok) throw new Error("config_unavailable");
    const config = await response.json();
    if (typeof config?.clientId !== "string" || !/^\d{17,20}$/.test(config.clientId)) {
      throw new Error("activity_not_configured");
    }

    const invite = new URL("https://discord.com/oauth2/authorize");
    invite.searchParams.set("client_id", config.clientId);
    invite.searchParams.set("permissions", INVITE_PERMISSIONS);
    invite.searchParams.set("scope", INVITE_SCOPE);

    button.href = invite.toString();
    button.removeAttribute("aria-disabled");
    if (note) {
      note.textContent = "The bot asks for View Channels, Send Messages, Embed Links and Read Message History.";
    }
  } catch {
    fail("Add the Discord secrets to the Worker, then reload this page.");
  }
}

main();
