/**
 * Runs the real supervisor against a stand-in `kubectl`: a script that serves Argo CD's version
 * endpoint on a local port and prints what kubectl prints.
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPortForwarder,
  parsePortForward,
  portForwardKey,
  type PortForward,
  type PortForwarder,
} from "../../../src/lib/kube/portForward";

const FORWARD: PortForward = {
  kubeconfig: "/tmp/kube config",
  context: "one",
  namespace: "argocd",
  service: "argocd-server",
  port: 80,
  protocol: "http",
};

let root: string;
let dir: string;
let forwarder: PortForwarder;

const starts = () => readFileSync(join(root, "starts"), "utf8").trim().split("\n");
const lease = () =>
  join(
    dir,
    readdirSync(dir).find((name) => name.endsWith(".lease"))!,
  );
const pidOf = (url: string) =>
  Number(execFileSync("/usr/sbin/lsof", ["-ti", `tcp:${new URL(url).port}`, "-sTCP:LISTEN"], { encoding: "utf8" }));

function installKubectl(body: string): void {
  const file = join(root, "kubectl");
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

const WORKING = (answer: string) => `
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify("ROOT")} + "/starts", JSON.stringify(args) + "\\n");
const local = Number(args[args.length - 1].split(":")[0]) || 0;
const server = require("node:http").createServer((_, res) => res.end(${JSON.stringify(answer)}));
server.on("error", () => {
  console.error("error: unable to listen on any of the requested ports: bind: address already in use");
  process.exit(1);
});
server.listen(local, "127.0.0.1", () => console.log("Forwarding from 127.0.0.1:" + server.address().port + " -> 8080"));
`;

function installWorking(answer = '{"Version":"v3.5.1"}'): void {
  installKubectl(WORKING(answer).replace("ROOT", root));
}

async function answers(url: string): Promise<boolean> {
  return fetch(url).then(
    () => true,
    () => false,
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "port-forward-"));
  dir = join(root, "instance");
  forwarder = createPortForwarder({ searchPath: [root], startTimeoutMs: 5_000, answerTimeoutMs: 1_000 });
  installWorking();
});

afterEach(async () => {
  await forwarder.stop(dir);
  rmSync(root, { recursive: true, force: true });
});

describe("starting", () => {
  it("runs kubectl for the service, on this Mac only and on any free port", async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(starts().map((line) => JSON.parse(line) as string[])).toEqual([
      [
        "port-forward",
        "--address",
        "127.0.0.1",
        "--namespace",
        "argocd",
        "--kubeconfig",
        "/tmp/kube config",
        "--context",
        "one",
        "service/argocd-server",
        ":80",
      ],
    ]);
    await expect(forwarder.isRunning(dir)).resolves.toBe(true);
  });

  it("reuses the one that is running, from another command too", async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    await expect(forwarder.ensure(dir, FORWARD)).resolves.toBe(url);
    await expect(createPortForwarder({ searchPath: [root] }).ensure(dir, FORWARD)).resolves.toBe(url);
    expect(starts()).toHaveLength(1);
  });

  it("starts once for callers that ask together", async () => {
    const urls = await Promise.all([1, 2, 3].map(() => forwarder.ensure(dir, FORWARD)));
    expect(new Set(urls).size).toBe(1);
    expect(starts()).toHaveLength(1);
  });

  it("moves to a fixed port when asked for one, then stays there", async () => {
    const free = await forwarder.ensure(dir, FORWARD);
    const port = Number(new URL(free).port) - 1;
    const fixed = await forwarder.ensure(dir, FORWARD, { localPort: port });
    expect(fixed).toBe(`http://127.0.0.1:${port}`);
    await expect(forwarder.ensure(dir, FORWARD)).resolves.toBe(fixed);
  });
});

describe("replacing", () => {
  it("starts another when kubectl has died", async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    process.kill(pidOf(url), "SIGKILL");
    await expect.poll(() => forwarder.isRunning(dir)).toBe(false);
    await expect(answers(await forwarder.ensure(dir, FORWARD))).resolves.toBe(true);
    expect(starts()).toHaveLength(2);
  });

  it("never hands out the port once something else holds it", async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    process.kill(pidOf(url), "SIGKILL");
    await expect.poll(() => answers(url)).toBe(false);
    const impostor = createServer().listen(Number(new URL(url).port), "127.0.0.1");
    try {
      await expect(forwarder.ensure(dir, FORWARD)).resolves.not.toBe(url);
    } finally {
      impostor.close();
    }
  });

  it("starts another, and stops the first, when the target changes", async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    await forwarder.ensure(dir, { ...FORWARD, context: "two" });
    await expect.poll(() => answers(url)).toBe(false);
    expect(starts()).toHaveLength(2);
  });
});

describe("stopping", () => {
  it("stops kubectl and leaves nothing running", async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    await forwarder.stop(dir);
    await expect.poll(() => answers(url)).toBe(false);
    await expect(forwarder.isRunning(dir)).resolves.toBe(false);
  });

  it("does nothing when there is nothing to stop", async () => {
    await expect(forwarder.stop(dir)).resolves.toBeUndefined();
  });

  it("stops by itself once its lease is gone", { timeout: 15_000 }, async () => {
    const url = await forwarder.ensure(dir, FORWARD);
    rmSync(lease());
    await expect.poll(() => answers(url), { timeout: 10_000 }).toBe(false);
  });

  it("is held open for a page in the browser, which using it does not cut short", async () => {
    await forwarder.ensure(dir, FORWARD);
    forwarder.hold(dir, 8);
    await forwarder.ensure(dir, FORWARD);
    expect(statSync(lease()).mtimeMs).toBeGreaterThan(Date.now() + 7 * 3_600_000);
  });
});

describe("failing", () => {
  const failing = (message: string) => installKubectl(`console.error(${JSON.stringify(message)}); process.exit(1);`);

  it.each([
    ["ERROR: Please run: gcloud auth login", /gcloud auth login/],
    ["error: You must be logged in to the server (Unauthorized)", /rejected your login/],
    ['Error from server (NotFound): services "argocd-server" not found', /not found/],
  ])("explains %s", async (message, expected) => {
    failing(message);
    await expect(forwarder.ensure(dir, FORWARD)).rejects.toThrowError(expected);
    await expect(forwarder.isRunning(dir)).resolves.toBe(false);
  });

  it("names the port when a fixed one is taken", async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { port } = other.address() as { port: number };
    try {
      await expect(forwarder.ensure(dir, FORWARD, { localPort: port })).rejects.toThrowError(
        new RegExp(`Port ${port} on this Mac is in use`),
      );
    } finally {
      other.close();
    }
  });

  it("refuses a service that is not Argo CD, and stops the forward", async () => {
    installWorking("hello");
    await expect(forwarder.ensure(dir, FORWARD)).rejects.toThrowError(/Argo CD didn't answer/);
    await expect(forwarder.isRunning(dir)).resolves.toBe(false);
  });

  it("says when kubectl is missing", async () => {
    const nowhere = createPortForwarder({ searchPath: [join(root, "none")] });
    await expect(nowhere.ensure(dir, FORWARD)).rejects.toThrowError(/Could not find kubectl/);
    expect(existsSync(dir)).toBe(false);
  });

  it("gives up on a cluster that never answers", async () => {
    installKubectl("setInterval(() => {}, 1000);");
    const hasty = createPortForwarder({ searchPath: [root], startTimeoutMs: 300 });
    await expect(hasty.ensure(dir, FORWARD)).rejects.toThrowError(/Timed out/);
  });
});

describe("parsePortForward", () => {
  it("defaults to HTTP and leaves out what is empty", () => {
    expect(parsePortForward({ namespace: "argocd", service: "argocd-server", port: 80, context: "" })).toEqual({
      namespace: "argocd",
      service: "argocd-server",
      port: 80,
      protocol: "http",
    });
  });

  it("refuses names that could pass as flags, and ports that are not", () => {
    const bad = [
      { service: "--all" },
      { namespace: "a b" },
      { port: "80" },
      { port: 70_000 },
      { protocol: "ftp" },
      { kubeconfig: 1 },
    ];
    for (const change of bad) {
      expect(parsePortForward({ ...FORWARD, ...change })).toBeUndefined();
    }
  });

  it("tells clusters apart", () => {
    expect(portForwardKey(FORWARD)).not.toBe(portForwardKey({ ...FORWARD, context: "two" }));
  });
});
