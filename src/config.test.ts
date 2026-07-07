import { test } from "node:test";
import assert from "node:assert/strict";

const CONFIG_ENV_KEYS = [
  "TELEGRAM_BOT_TOKEN",
  "LICHESS_TOKEN",
  "TELEGRAM_ALLOWED_CHAT_ID",
  "DEBUG_LICHESS",
] as const;

interface Config {
  telegramToken: string;
  lichessToken: string;
  allowedChatId: number | undefined;
  debugLichess: boolean;
}

// config.ts reads process.env at module-evaluation time, so each case clears the relevant
// variables, sets the ones under test, and re-imports with a unique query string to force a
// fresh evaluation instead of the module cache.
let importCounter = 0;
async function loadConfig(env: Partial<Record<(typeof CONFIG_ENV_KEYS)[number], string>>): Promise<Config> {
  for (const key of CONFIG_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  const mod = await import(`./config.ts?case=${importCounter++}`);
  return mod.config as Config;
}

test("config", async (t) => {
  await t.test("throws when TELEGRAM_BOT_TOKEN is missing", async () => {
    await assert.rejects(
      () => loadConfig({ LICHESS_TOKEN: "lichess" }),
      /Missing required environment variable: TELEGRAM_BOT_TOKEN/,
    );
  });

  await t.test("throws when LICHESS_TOKEN is missing", async () => {
    await assert.rejects(
      () => loadConfig({ TELEGRAM_BOT_TOKEN: "telegram" }),
      /Missing required environment variable: LICHESS_TOKEN/,
    );
  });

  await t.test("treats an empty required variable as missing", async () => {
    await assert.rejects(
      () => loadConfig({ TELEGRAM_BOT_TOKEN: "", LICHESS_TOKEN: "lichess" }),
      /Missing required environment variable: TELEGRAM_BOT_TOKEN/,
    );
  });

  await t.test("exposes the required tokens", async () => {
    const config = await loadConfig({ TELEGRAM_BOT_TOKEN: "telegram", LICHESS_TOKEN: "lichess" });
    assert.equal(config.telegramToken, "telegram");
    assert.equal(config.lichessToken, "lichess");
  });

  await t.test("leaves allowedChatId undefined when not set", async () => {
    const config = await loadConfig({ TELEGRAM_BOT_TOKEN: "telegram", LICHESS_TOKEN: "lichess" });
    assert.equal(config.allowedChatId, undefined);
  });

  await t.test("parses allowedChatId as a number when set", async () => {
    const config = await loadConfig({
      TELEGRAM_BOT_TOKEN: "telegram",
      LICHESS_TOKEN: "lichess",
      TELEGRAM_ALLOWED_CHAT_ID: "12345",
    });
    assert.equal(config.allowedChatId, 12345);
  });

  await t.test("parses negative chat ids (group chats)", async () => {
    const config = await loadConfig({
      TELEGRAM_BOT_TOKEN: "telegram",
      LICHESS_TOKEN: "lichess",
      TELEGRAM_ALLOWED_CHAT_ID: "-1001234567890",
    });
    assert.equal(config.allowedChatId, -1001234567890);
  });

  await t.test("debugLichess is true only when DEBUG_LICHESS is exactly \"1\"", async () => {
    const on = await loadConfig({
      TELEGRAM_BOT_TOKEN: "telegram",
      LICHESS_TOKEN: "lichess",
      DEBUG_LICHESS: "1",
    });
    assert.equal(on.debugLichess, true);

    const off = await loadConfig({
      TELEGRAM_BOT_TOKEN: "telegram",
      LICHESS_TOKEN: "lichess",
      DEBUG_LICHESS: "true",
    });
    assert.equal(off.debugLichess, false);

    const unset = await loadConfig({ TELEGRAM_BOT_TOKEN: "telegram", LICHESS_TOKEN: "lichess" });
    assert.equal(unset.debugLichess, false);
  });
});
