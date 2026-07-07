export function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** Both players' remaining clock times as display strings, or null if either is still unknown. */
export function formatClockPair(
  whiteMs: number | null,
  blackMs: number | null,
): { white: string; black: string } | null {
  if (whiteMs === null || blackMs === null) return null;
  return { white: formatClock(whiteMs), black: formatClock(blackMs) };
}

/** The ` (⏱ white: …, black: …)` suffix appended to move notifications; "" when times are unknown. */
export function formatClockSuffix(whiteMs: number | null, blackMs: number | null): string {
  const pair = formatClockPair(whiteMs, blackMs);
  return pair ? ` (⏱ white: ${pair.white}, black: ${pair.black})` : "";
}

/** Message of an unknown thrown value, without assuming it's an `Error`. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Escapes legacy Telegram Markdown special characters in untrusted text (names, error bodies)
 * before it's interpolated into a message sent with parse_mode: "Markdown". */
export function escapeMd(text: string): string {
  return text.replace(/([_*`[])/g, "\\$1");
}
