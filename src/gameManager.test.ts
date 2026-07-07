import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Chess } from "chess.js";

// GameManager -> lichessClient -> config requires these at module-evaluation time.
process.env.TELEGRAM_BOT_TOKEN = "test-telegram-token";
process.env.LICHESS_TOKEN = "test-lichess-token";

const { GameManager } = await import("./gameManager.js");
type GameManager = InstanceType<typeof GameManager>;

// Minimal view of the private state a few tests set up directly to reach code paths that would
// otherwise require driving a full live game through the network stream.
interface Internals {
  accountId: string | null;
  gameId: string | null;
  myColor: "white" | "black" | null;
  chess: Chess;
  whiteTimeMs: number | null;
  blackTimeMs: number | null;
  opponentOfferedDraw: boolean;
  lastMoveSan: string | null;
}

function internals(manager: GameManager): Internals {
  return manager as unknown as Internals;
}

// Routed fetch stub. Tests set `playingResponse` / `gameStreamLines` / `postStatus` to shape it.
let playingGameId: string | null = null;
let gameStreamLines: string[] = [];
let seekStreamLines: string[] = [];
let postStatus = 200;
const calls: string[] = [];

function ndjsonResponse(lines: string[]): Response {
  return new Response(lines.map((l) => l + "\n").join(""), { status: 200 });
}

const originalFetch = globalThis.fetch;
const originalConsoleLog = console.log;
const originalConsoleError = console.error;

beforeEach(() => {
  calls.length = 0;
  playingGameId = null;
  gameStreamLines = [];
  seekStreamLines = [];
  postStatus = 200;
  globalThis.fetch = ((input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    if (url.endsWith("/api/account/playing")) {
      const nowPlaying = playingGameId ? [{ gameId: playingGameId }] : [];
      return Promise.resolve(new Response(JSON.stringify({ nowPlaying }), { status: 200 }));
    }
    if (url.endsWith("/api/account")) {
      return Promise.resolve(new Response(JSON.stringify({ id: "me", username: "Me" }), { status: 200 }));
    }
    if (url.includes("/api/board/game/stream/")) {
      return Promise.resolve(ndjsonResponse(gameStreamLines));
    }
    if (url.endsWith("/api/board/seek")) {
      return Promise.resolve(ndjsonResponse(seekStreamLines));
    }
    // move / resign / draw endpoints
    return Promise.resolve(new Response(postStatus === 200 ? "{}" : "rejected", { status: postStatus }));
  }) as typeof fetch;
  console.log = () => {};
  console.error = () => {};
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("with no active game", async (t) => {
  const messages: string[] = [];
  const manager = new GameManager((m) => messages.push(m));

  await t.test("reports no active game", () => {
    assert.equal(manager.hasActiveGame(), false);
    assert.equal(manager.getActiveGameLink(), null);
  });

  await t.test("guards handleUserMove / resign / draws / status", async () => {
    assert.match(await manager.handleUserMove("e4"), /No active game/);
    assert.equal(await manager.resign(), "No active game.");
    assert.equal(await manager.offerDraw(), "No active game.");
    assert.equal(await manager.declineDraw(), "No active game.");
    assert.match(manager.getStatus(), /No active game/);
  });
});

test("syncActiveGame", async (t) => {
  await t.test("reports when nothing is in progress", async () => {
    const manager = new GameManager(() => {});
    assert.equal(await manager.syncActiveGame(), "No game in progress on lichess right now.");
  });

  await t.test("reports when already tracking a game", async () => {
    const manager = new GameManager(() => {});
    internals(manager).gameId = "existing";
    assert.equal(await manager.syncActiveGame(), "Already tracking a game: https://lichess.org/existing");
  });

  await t.test("attaches to a found game and drives it through to the end", async () => {
    const messages: string[] = [];
    const manager = new GameManager((m) => messages.push(m));
    internals(manager).accountId = "me";
    playingGameId = "g1";
    gameStreamLines = [
      JSON.stringify({
        type: "gameFull",
        id: "g1",
        white: { id: "me", name: "Me" },
        black: { name: "Rival" },
        state: { moves: "", wtime: 600000, btime: 600000, status: "started" },
      }),
      JSON.stringify({ type: "gameState", moves: "e2e4 e7e5", wtime: 599000, btime: 598000, status: "started" }),
      JSON.stringify({ type: "gameState", moves: "e2e4 e7e5", bdraw: true, status: "started" }),
      JSON.stringify({ type: "gameState", moves: "e2e4 e7e5 g1f3", status: "resign", winner: "white" }),
    ];

    const result = await manager.syncActiveGame();
    assert.match(result, /Found a game in progress, connecting: https:\/\/lichess\.org\/g1/);

    await waitFor(() => internals(manager).gameId === null);
    const joined = messages.join("\n");
    assert.match(joined, /Game started/);
    assert.match(joined, /playing \*white\* against Rival/);
    assert.match(joined, /Opponent played:\* e5/);
    assert.match(joined, /Opponent offers a draw/);
    assert.match(joined, /Game over:\* resignation\. You won! 🎉/);
  });
});

test("handleGameFull identifies the opponent", async (t) => {
  await t.test("names a human opponent and falls back for anonymous / AI players", async () => {
    // black to move as us; opponent is white named "Rival"
    const humanMessages: string[] = [];
    const human = new GameManager((m) => humanMessages.push(m));
    internals(human).accountId = "me";
    playingGameId = "g2";
    gameStreamLines = [
      JSON.stringify({
        type: "gameFull",
        id: "g2",
        white: { name: "Rival" },
        black: { id: "me", name: "Me" },
        state: { moves: "", status: "aborted" },
      }),
    ];
    await human.syncActiveGame();
    await waitFor(() => internals(human).gameId === null);
    assert.match(humanMessages.join("\n"), /playing \*black\* against Rival/);
    assert.match(humanMessages.join("\n"), /Game over:\* aborted\./);

    const aiMessages: string[] = [];
    const ai = new GameManager((m) => aiMessages.push(m));
    internals(ai).accountId = "me";
    playingGameId = "g3";
    gameStreamLines = [
      JSON.stringify({
        type: "gameFull",
        id: "g3",
        white: { id: "me", name: "Me" },
        black: { aiLevel: 5 },
        state: { moves: "", status: "started" },
      }),
      JSON.stringify({ type: "gameState", moves: "e2e4 e7e5 g1f3 b8c6 f1b5", status: "draw" }),
    ];
    await ai.syncActiveGame();
    await waitFor(() => internals(ai).gameId === null);
    assert.match(aiMessages.join("\n"), /against Stockfish \(level 5\)/);
    // no winner -> plain game-over line
    assert.match(aiMessages.join("\n"), /Game over:\* draw\.$/m);
  });

  await t.test("maps an unknown terminal status through verbatim", async () => {
    const messages: string[] = [];
    const manager = new GameManager((m) => messages.push(m));
    internals(manager).accountId = "me";
    playingGameId = "g4";
    gameStreamLines = [
      JSON.stringify({
        type: "gameFull",
        id: "g4",
        white: { id: "me", name: "Me" },
        black: { name: "Rival" },
        state: { moves: "", status: "unknownStatus" },
      }),
    ];
    await manager.syncActiveGame();
    await waitFor(() => internals(manager).gameId === null);
    assert.match(messages.join("\n"), /Game over:\* unknownStatus\./);
  });
});

test("handleUserMove with a live game", async (t) => {
  function liveManager(messages: string[]): GameManager {
    const manager = new GameManager((m) => messages.push(m));
    const s = internals(manager);
    s.gameId = "live";
    s.myColor = "white";
    s.chess = new Chess();
    return manager;
  }

  await t.test("sends a legal move and reports it in SAN", async () => {
    const manager = liveManager([]);
    const reply = await manager.handleUserMove("e4");
    assert.equal(reply, "✅ *Move sent:* e4");
    assert.ok(calls.some((u) => u.endsWith("/api/board/game/live/move/e2e4")));
  });

  await t.test("includes the clock when times are known", async () => {
    const manager = liveManager([]);
    internals(manager).whiteTimeMs = 65000;
    internals(manager).blackTimeMs = 130000;
    const reply = await manager.handleUserMove("e2e4");
    assert.equal(reply, "✅ *Move sent:* e4 (⏱ white: 1:05, black: 2:10)");
  });

  await t.test("rejects a move when it is not our turn", async () => {
    const manager = liveManager([]);
    internals(manager).myColor = "black"; // white to move at the start position
    assert.equal(await manager.handleUserMove("e4"), "⏳ It's not your turn.");
  });

  await t.test("reports an unparseable / illegal move", async () => {
    const manager = liveManager([]);
    assert.match(await manager.handleUserMove("zzzz"), /Couldn't parse move/);
  });

  await t.test("surfaces a rejection from lichess", async () => {
    const manager = liveManager([]);
    postStatus = 400;
    assert.match(await manager.handleUserMove("e4"), /Lichess rejected the move/);
  });
});

test("resign / draw offers against a live game", async (t) => {
  function liveManager(): GameManager {
    const manager = new GameManager(() => {});
    internals(manager).gameId = "live";
    internals(manager).myColor = "white";
    internals(manager).chess = new Chess();
    return manager;
  }

  await t.test("resign", async () => {
    const manager = liveManager();
    assert.equal(await manager.resign(), "🏳️ You resigned.");
    postStatus = 500;
    assert.match(await manager.resign(), /Failed to resign/);
  });

  await t.test("offerDraw reflects whether the opponent already offered", async () => {
    const offering = liveManager();
    assert.equal(await offering.offerDraw(), "🤝 Draw offer sent.");

    const accepting = liveManager();
    internals(accepting).opponentOfferedDraw = true;
    assert.equal(await accepting.offerDraw(), "🤝 Draw accepted.");

    const failing = liveManager();
    postStatus = 500;
    assert.match(await failing.offerDraw(), /Failed to offer a draw/);
  });

  await t.test("declineDraw", async () => {
    const manager = liveManager();
    assert.equal(await manager.declineDraw(), "Draw offer declined.");
    postStatus = 500;
    assert.match(await manager.declineDraw(), /Failed to decline the draw/);
  });
});

test("getStatus renders a live game", async (t) => {
  await t.test("shows the link, turn, clock, last move and board", () => {
    const manager = new GameManager(() => {});
    const s = internals(manager);
    s.gameId = "live";
    s.myColor = "white";
    s.chess = new Chess();
    s.whiteTimeMs = 300000;
    s.blackTimeMs = 250000;
    s.lastMoveSan = "e4";
    const status = manager.getStatus();
    assert.match(status, /Game: https:\/\/lichess\.org\/live/);
    assert.match(status, /You're playing: white/);
    assert.match(status, /🟢 \*Your turn\*/);
    assert.match(status, /Clock: white 5:00 — black 4:10/);
    assert.match(status, /Last move: e4/);
    assert.match(status, /FEN: /);
  });

  await t.test("shows the opponent's turn when it is not ours", () => {
    const manager = new GameManager(() => {});
    const s = internals(manager);
    s.gameId = "live";
    s.myColor = "black";
    s.chess = new Chess(); // white to move
    assert.match(manager.getStatus(), /⏳ \*Opponent's turn\*/);
  });
});

test("seekOpponent", async (t) => {
  await t.test("returns immediately while the seek runs in the background", async () => {
    const manager = new GameManager(() => {});
    const reply = await manager.seekOpponent({ minutes: 15, increment: 10, rated: false });
    assert.equal(reply, "🔎 Looking for an opponent (15+10)... I'll message you here the moment it matches.");
    await waitFor(() => calls.some((u) => u.endsWith("/api/board/seek")));
  });

  await t.test("refuses to seek while already tracking a game", async () => {
    const manager = new GameManager(() => {});
    internals(manager).gameId = "existing";
    assert.equal(
      await manager.seekOpponent({ minutes: 15, increment: 10, rated: false }),
      "Already tracking a game: https://lichess.org/existing",
    );
  });
});
