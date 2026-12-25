/** Reads the pod log endpoint, and picks the useful part out of a line. */

import { asDict, asNumber, asString, dig } from "./json";

export interface LogLine {
  /** Stable across reloads, so the list keeps its selection while it follows. */
  id: string;
  time: string | undefined;
  pod: string | undefined;
  text: string;
}

export type LogLevel = "error" | "warn" | "info" | "debug";

export interface LogRequest {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  container?: string;
  tailLines: number;
  previous?: boolean;
  /** Text the server looks for, over everything `tailLines` covers. */
  filter?: string;
}

export function logQuery(request: LogRequest): Record<string, string> {
  const target: Record<string, string> =
    request.kind === "Pod"
      ? { podName: request.name }
      : { group: request.group, kind: request.kind, resourceName: request.name };
  return {
    ...target,
    namespace: request.namespace,
    tailLines: String(request.tailLines),
    follow: "false",
    ...(request.container ? { container: request.container } : {}),
    ...(request.previous ? { previous: "true" } : {}),
    ...(request.filter ? { filter: request.filter } : {}),
  };
}

/** The endpoint answers with one JSON object per line, and ends with an empty marker. */
export async function readLogStream(chunks: AsyncIterable<string>): Promise<{ lines: LogLine[]; error?: string }> {
  const lines: LogLine[] = [];
  const repeats = new Map<string, number>();
  let error: string | undefined;

  function take(raw: string): void {
    if (raw.trim().length === 0) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    error ??= asString(dig(parsed, "error", "message"));
    const entry = asDict(dig(parsed, "result"));
    const text = typeof entry?.content === "string" ? entry.content : undefined;
    if (!entry || text === undefined || entry.last === true) {
      return;
    }
    const time = asString(entry.timeStampStr) ?? asString(entry.timeStamp);
    const pod = asString(entry.podName);
    // The server reports a problem with one container as a line of its own, from no pod, in year 1.
    if (!pod && time?.startsWith("0001-")) {
      error ??= text;
      return;
    }
    const key = `${time ?? ""}/${pod ?? ""}/${text.slice(0, 200)}`;
    const seen = repeats.get(key) ?? 0;
    repeats.set(key, seen + 1);
    lines.push({ id: `${key}/${seen}`, time, pod, text });
  }

  let rest = "";
  for await (const chunk of chunks) {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    parts.forEach(take);
  }
  take(rest);
  return error === undefined ? { lines } : { lines, error };
}

const NUMERIC_LEVELS: readonly (readonly [min: number, level: LogLevel])[] = [
  [50, "error"],
  [40, "warn"],
  [30, "info"],
  [0, "debug"],
];

function toLevel(value: unknown): LogLevel | undefined {
  const number = asNumber(value);
  if (number !== undefined) {
    return NUMERIC_LEVELS.find(([min]) => number >= min)?.[1];
  }
  const text = asString(value)?.toLowerCase();
  if (!text) return undefined;
  if (/^(e|err|error|fatal|critical|crit|panic|alert|emergency)$/.test(text)) return "error";
  if (/^(w|warn|warning)$/.test(text)) return "warn";
  if (/^(i|info|notice)$/.test(text)) return "info";
  if (/^(d|debug|trace)$/.test(text)) return "debug";
  return undefined;
}

const LEVEL_WORD = /\b(FATAL|CRITICAL|PANIC|ERROR|WARNING|WARN|INFO|DEBUG|TRACE)\b/i;

/** Structured logs bury the message in JSON, so a list of raw lines would show only the braces. */
export function summarizeLine(text: string): { message: string; level: LogLevel | undefined } {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const entry = asDict(JSON.parse(trimmed));
      const message =
        asString(entry?.message) ?? asString(entry?.msg) ?? asString(entry?.event) ?? asString(entry?.error);
      if (entry && message) {
        return {
          message: message.split("\n")[0] ?? message,
          level: toLevel(entry.level ?? entry.severity ?? entry.levelname ?? entry.lvl ?? entry.status),
        };
      }
    } catch {
      // Not JSON after all, so it is shown as it came.
    }
  }
  return { message: trimmed, level: toLevel(LEVEL_WORD.exec(trimmed.slice(0, 120))?.[1]) };
}

/** A structured line, spread out. Anything else comes back unchanged. */
export function expandLine(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
