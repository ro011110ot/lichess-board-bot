import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

// lichessClient depends on config, which requires these at module-evaluation time. Set them
// (and enable debug logging so those branches are exercised) before the dynamic import below.
process.env.TELEGRAM_BOT_TOKEN = "test-telegram-token";
process.env.LICHESS_TOKEN = "test-lichess-token";
process.env.DEBUG_LICHESS = "1";

const client = await import("./lichessClient.js");

interface FetchCall {
  url: string;
  init: RequestInit;
}

const calls: FetchCall[] = [];
let fetchImpl: (url: string, init: RequestInit) => Response = () => new Response("{}", { status: 200 });

const originalFetch = globalThis.fetch;
const originalConsoleLog = console.log;

beforeEach(() => {
  calls.length = 0;
  fetchImpl = () => new Response("{}", { status: 200 });
  globalThis.fetch = ((input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init });
    return Promise.resolve(fetchImpl(url, init));
  }) as typeof fetch;
  // DEBUG_LICHESS=1 makes the client chatty; keep the test output clean.
  console.log = () => {};
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.log = originalConsoleLog;
});

async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of gen) out.push(item);
  return out;
}

test("getAccount", async (t) => {
  await t.test("returns the parsed account and sends the bearer token", async () => {
    fetchImpl = () => new Response(JSON.stringify({ id: "abc", username: "Magnus" }), { status: 200 });
    const account = await client.getAccount();
    assert.deepEqual(account, { id: "abc", username: "Magnus" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://lichess.org/api/account");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer test-lichess-token");
  });

  await t.test("throws with status and body when the response is not ok", async () => {
    fetchImpl = () => new Response("nope", { status: 401 });
    await assert.rejects(() => client.getAccount(), /failed: 401 nope/);
  });
});

test("getCurrentGameId", async (t) => {
  await t.test("returns the id of the first game in progress", async () => {
    fetchImpl = () =>
      new Response(JSON.stringify({ nowPlaying: [{ gameId: "game1" }, { gameId: "game2" }] }), { status: 200 });
    assert.equal(await client.getCurrentGameId(), "game1");
    assert.equal(calls[0].url, "https://lichess.org/api/account/playing");
  });

  await t.test("returns null when no game is in progress", async () => {
    fetchImpl = () => new Response(JSON.stringify({ nowPlaying: [] }), { status: 200 });
    assert.equal(await client.getCurrentGameId(), null);
  });
});

test("move and game-control endpoints POST to the right path", async (t) => {
  await t.test("makeMove", async () => {
    await client.makeMove("game1", "e2e4");
    assert.equal(calls[0].url, "https://lichess.org/api/board/game/game1/move/e2e4");
    assert.equal(calls[0].init.method, "POST");
  });

  await t.test("resignGame", async () => {
    await client.resignGame("game1");
    assert.equal(calls[0].url, "https://lichess.org/api/board/game/game1/resign");
    assert.equal(calls[0].init.method, "POST");
  });

  await t.test("offerOrAcceptDraw", async () => {
    await client.offerOrAcceptDraw("game1");
    assert.equal(calls[0].url, "https://lichess.org/api/board/game/game1/draw/yes");
    assert.equal(calls[0].init.method, "POST");
  });

  await t.test("declineDraw", async () => {
    await client.declineDraw("game1");
    assert.equal(calls[0].url, "https://lichess.org/api/board/game/game1/draw/no");
    assert.equal(calls[0].init.method, "POST");
  });

  await t.test("propagates a rejection from lichess", async () => {
    fetchImpl = () => new Response("bad move", { status: 400 });
    await assert.rejects(() => client.makeMove("game1", "e2e5"), /failed: 400 bad move/);
  });
});

test("seekGame", async (t) => {
  await t.test("posts rated/time/increment and drains the response stream", async () => {
    fetchImpl = () => new Response("chunk1\n\nchunk2\n", { status: 200 });
    await client.seekGame({ minutes: 15, increment: 10, rated: false });
    assert.equal(calls[0].url, "https://lichess.org/api/board/seek");
    assert.equal(calls[0].init.method, "POST");
    const body = (calls[0].init.body as URLSearchParams).toString();
    assert.equal(body, "rated=false&time=15&increment=10");
  });

  await t.test("resolves without error when there is no response body", async () => {
    fetchImpl = () => new Response(null, { status: 200 });
    await client.seekGame({ minutes: 15, increment: 10, rated: true });
  });
});

test("challengeUser", async (t) => {
  await t.test("converts minutes to clock seconds and url-encodes the username", async () => {
    await client.challengeUser("Dr Nykter?", { minutes: 15, increment: 10, rated: true });
    assert.equal(calls[0].url, "https://lichess.org/api/challenge/Dr%20Nykter%3F");
    const body = (calls[0].init.body as URLSearchParams).toString();
    assert.equal(body, "rated=true&clock.limit=900&clock.increment=10");
  });
});

test("streamEvents / streamGame NDJSON parsing", async (t) => {
  await t.test("yields one parsed object per non-empty line, skipping heartbeats", async () => {
    fetchImpl = () => new Response('{"type":"gameStart"}\n\n{"type":"gameFinish"}\n', { status: 200 });
    const events = await collect(client.streamEvents());
    assert.deepEqual(events, [{ type: "gameStart" }, { type: "gameFinish" }]);
    assert.equal(calls[0].url, "https://lichess.org/api/stream/event");
  });

  await t.test("buffers partial lines split across chunks", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode('{"type":"game'));
        controller.enqueue(enc.encode('State","moves":"e2e4"}\n'));
        controller.close();
      },
    });
    fetchImpl = () => new Response(stream, { status: 200 });
    const msgs = await collect(client.streamGame("game1"));
    assert.deepEqual(msgs, [{ type: "gameState", moves: "e2e4" }]);
    assert.equal(calls[0].url, "https://lichess.org/api/board/game/stream/game1");
  });

  await t.test("throws when the stream response has no body", async () => {
    fetchImpl = () => new Response(null, { status: 200 });
    await assert.rejects(() => collect(client.streamGame("game1")), /returned no body/);
  });
});
