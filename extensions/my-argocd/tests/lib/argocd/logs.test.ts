import { describe, expect, it } from "vitest";
import { expandLine, logQuery, readLogStream, summarizeLine } from "../../../src/lib/argocd/logs";

async function* chunks(...parts: string[]) {
  yield* parts;
}

const line = (content: string, time = "2026-01-01T00:00:01Z", podName = "api-1") =>
  JSON.stringify({ result: { content, timeStampStr: time, podName } });

describe("readLogStream", () => {
  it("joins a line split between chunks, and gives repeated lines their own ids", async () => {
    const text = `${line("a")}\n${line("a")}\n`;
    const { lines } = await readLogStream(chunks(text.slice(0, 20), text.slice(20)));
    expect(lines.map((entry) => entry.text)).toEqual(["a", "a"]);
    expect(new Set(lines.map((entry) => entry.id)).size).toBe(2);
  });

  it("drops the end marker and anything that isn't a line", async () => {
    const end = JSON.stringify({ result: { content: "", last: true } });
    expect((await readLogStream(chunks(`not json\n${line("a")}\n${end}`))).lines).toHaveLength(1);
  });

  it("reads an error the server sends as a line", async () => {
    const { lines, error } = await readLogStream(chunks(line("no previous container", "0001-01-01T00:00:00Z", "")));
    expect(lines).toEqual([]);
    expect(error).toBe("no previous container");
  });
});

describe("summarizeLine", () => {
  it.each([
    ['{"level":"error","msg":"no database"}', "no database", "error"],
    ['{"severity":"WARNING","message":"slow"}', "slow", "warn"],
    ['{"level":30,"msg":"pino"}', "pino", "info"],
    ["2026-01-01 ERROR it broke", "2026-01-01 ERROR it broke", "error"],
    ["{not json", "{not json", undefined],
    ['{"port":80}', '{"port":80}', undefined],
  ])("%s", (text, message, level) => {
    expect(summarizeLine(text)).toEqual({ message, level });
  });
});

it("asks for a pod by name and for anything else by kind", () => {
  const request = { group: "apps", namespace: "shop", name: "api", tailLines: 5 };
  expect(logQuery({ ...request, kind: "Pod" })).toMatchObject({ podName: "api", tailLines: "5" });
  expect(logQuery({ ...request, kind: "Deployment", previous: true })).toMatchObject({
    kind: "Deployment",
    resourceName: "api",
    previous: "true",
  });
});

it("spreads out a structured line and leaves the rest alone", () => {
  expect(expandLine('{"a":1}')).toBe('{\n  "a": 1\n}');
  expect(expandLine("plain")).toBe("plain");
});
