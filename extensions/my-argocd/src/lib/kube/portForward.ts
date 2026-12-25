/**
 * Runs `kubectl port-forward` for an instance that is only reachable inside its cluster.
 *
 * Raycast stops a command when its window closes, including while the browser is open for a
 * sign-in, so the command cannot own `kubectl`. A small detached shell does. It stops `kubectl`
 * once its lease file is removed, or has not been touched for half an hour.
 *
 * Nothing here imports Raycast, so the tests run the real thing against a stand-in `kubectl`.
 */

import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export interface PortForward {
  kubeconfig?: string;
  context?: string;
  namespace: string;
  service: string;
  port: number;
  /** What Argo CD speaks inside the cluster: http when it runs with `server.insecure`. */
  protocol: "http" | "https";
}

export class PortForwardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortForwardError";
  }
}

interface ForwardState {
  target: string;
  supervisorPid: number;
  kubectlPid: number;
  localPort: number;
  /** One per start, so two commands starting a forward at once can't keep each other's alive. */
  lease: string;
}

export interface EnsureOptions {
  /** Needed when the server's own address is a fixed port on this Mac. Otherwise any free port will do. */
  localPort?: number;
}

export interface PortForwarder {
  /** The local URL for the forward, starting it, or replacing one that has stopped working. */
  ensure(dir: string, forward: PortForward, options?: EnsureOptions): Promise<string>;
  /** Keeps a running forward open for a while without further use, for a page open in the browser. */
  hold(dir: string, hours: number): void;
  isRunning(dir: string): Promise<boolean>;
  stop(dir: string): Promise<void>;
}

export interface PortForwarderOptions {
  searchPath?: string[];
  idleMinutes?: number;
  startTimeoutMs?: number;
  answerTimeoutMs?: number;
}

const HOST = "127.0.0.1";
const RECHECK_MS = 10_000;

// Raycast doesn't load the shell profile, so look where kubectl and the cloud login plugins are usually installed.
export const DEFAULT_SEARCH_PATH = [
  join(homedir(), "google-cloud-sdk/bin"),
  "/opt/homebrew/share/google-cloud-sdk/bin",
  "/usr/local/share/google-cloud-sdk/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".local/bin"),
  join(homedir(), "bin"),
  ...(process.env.PATH ?? "").split(delimiter),
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].filter((entry, index, all) => entry.length > 0 && all.indexOf(entry) === index);

const SUPERVISOR = `
lease=$1; pidfile=$2; idle=$3; shift 3
"$@" &
child=$!
echo "$child" > "$pidfile"
(
  while [ -e "$lease" ] && [ -z "$(/usr/bin/find "$lease" -mmin "+$idle")" ]; do /bin/sleep 5; done
  kill "$child"
) >/dev/null 2>&1 &
watcher=$!
trap 'kill "$child" "$watcher" 2>/dev/null; /bin/rm -f "$lease" "$pidfile"; exit 0' TERM INT HUP
wait "$child"
kill "$watcher" 2>/dev/null
/bin/rm -f "$lease" "$pidfile"
`;

const KUBERNETES_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export function isKubernetesName(value: string): boolean {
  return KUBERNETES_NAME.test(value);
}

export function isPort(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value < 65536;
}

function optionalString(value: unknown): string | undefined | null {
  if (value === undefined || value === "") {
    return undefined;
  }
  return typeof value === "string" ? value : null;
}

/** Reads a forward from storage or a deeplink. Undefined when any part of it is not usable. */
export function parsePortForward(input: unknown): PortForward | undefined {
  if (typeof input !== "object" || input === null) {
    return undefined;
  }
  const raw = input as Record<string, unknown>;
  const { namespace, service, port, protocol = "http" } = raw;
  const kubeconfig = optionalString(raw.kubeconfig);
  const context = optionalString(raw.context);
  if (typeof namespace !== "string" || !isKubernetesName(namespace)) return undefined;
  if (typeof service !== "string" || !isKubernetesName(service)) return undefined;
  if (typeof port !== "number" || !isPort(port)) return undefined;
  if (protocol !== "http" && protocol !== "https") return undefined;
  if (kubeconfig === null || context === null) return undefined;
  return {
    ...(kubeconfig === undefined ? {} : { kubeconfig }),
    ...(context === undefined ? {} : { context }),
    namespace,
    service,
    port,
    protocol,
  };
}

/** Identifies the server a forward leads to, whatever local port it happens to use. */
export function portForwardKey(forward: PortForward): string {
  const { kubeconfig = "", context = "", namespace, service, port, protocol } = forward;
  return JSON.stringify([kubeconfig, context, namespace, service, port, protocol]);
}

export function describePortForward({ service, namespace, port }: PortForward): string {
  return `${service}.${namespace}:${port} (port forward)`;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function read(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function stateFile(dir: string): string {
  return join(dir, "state.json");
}

function readState(dir: string): ForwardState | undefined {
  try {
    return JSON.parse(read(stateFile(dir))) as ForwardState;
  } catch {
    return undefined;
  }
}

function processInfo(pid: number): Promise<{ parent: number; command: string } | undefined> {
  return new Promise((resolve) =>
    execFile("/bin/ps", ["-ww", "-o", "ppid=,command=", "-p", String(pid)], (error, stdout) => {
      const match = error ? null : /^(\d+)\s+(.*)$/s.exec(stdout.trim());
      resolve(match ? { parent: Number(match[1]), command: match[2] ?? "" } : undefined);
    }),
  );
}

function kill(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // Already gone, which is what was wanted.
  }
}

/**
 * kubectl holds the local port for as long as it runs. So while our own kubectl is alive the port
 * is still ours, and it is safe to send a token there.
 */
async function isOurs(state: ForwardState): Promise<boolean> {
  const kubectl = await processInfo(state.kubectlPid);
  return kubectl?.parent === state.supervisorPid && kubectl.command.includes(`port-forward --address ${HOST}`);
}

function explain(log: string, localPort: number | undefined): string {
  if (/gcloud auth login|reauth|invalid_grant|failed to retrieve access token/i.test(log)) {
    return "Your Google Cloud login has expired. Run `gcloud auth login` in a terminal, then try again.";
  }
  if (/unauthorized|must be logged in/i.test(log)) {
    return "The Kubernetes cluster rejected your login. Sign in to it again, then try again.";
  }
  if (localPort !== undefined && /address already in use/i.test(log)) {
    return `Port ${localPort} on this Mac is in use, perhaps by a port forward you started yourself. Stop it, then try again.`;
  }
  const lastLine = log.trim().split("\n").pop();
  return lastLine
    ? `kubectl could not start the port forward: ${lastLine}`
    : "kubectl could not start the port forward.";
}

export function createPortForwarder(options: PortForwarderOptions = {}): PortForwarder {
  const searchPath = options.searchPath ?? DEFAULT_SEARCH_PATH;
  const idleMinutes = options.idleMinutes ?? 30;
  const startTimeoutMs = options.startTimeoutMs ?? 20_000;
  const answerTimeoutMs = options.answerTimeoutMs ?? 5_000;

  const answeredAt = new Map<string, number>();
  const pending = new Map<string, { localPort: number | undefined; url: Promise<string> }>();

  function findKubectl(): string {
    for (const dir of searchPath) {
      const file = join(dir, "kubectl");
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        // Not here, so try the next directory.
      }
    }
    throw new PortForwardError("Could not find kubectl. Install it, then try again.");
  }

  async function argoAnswers(url: string): Promise<boolean> {
    try {
      const response = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(answerTimeoutMs) });
      return (await response.text()).includes('"Version"');
    } catch {
      return false;
    }
  }

  function touch(lease: string): void {
    // A held lease is dated in the future, and using the forward must not shorten that.
    const now = new Date();
    try {
      if (fs.statSync(lease).mtime < now) {
        fs.utimesSync(lease, now, now);
      }
    } catch {
      // The forward has just stopped. The next use starts another.
    }
  }

  async function stop(dir: string): Promise<void> {
    const state = readState(dir);
    fs.rmSync(stateFile(dir), { force: true });
    if (!state) {
      return;
    }
    const [supervisor, kubectl] = await Promise.all([processInfo(state.supervisorPid), processInfo(state.kubectlPid)]);
    if (supervisor?.command.includes(state.lease)) {
      kill(state.supervisorPid);
    } else if (kubectl?.command.includes(`port-forward --address ${HOST}`)) {
      kill(state.kubectlPid);
    }
    fs.rmSync(state.lease, { force: true });
  }

  async function start(dir: string, forward: PortForward, localPort: number | undefined): Promise<string> {
    const kubectl = findKubectl();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const lease = join(dir, `${id}.lease`);
    const pidFile = join(dir, `${id}.pid`);
    const logFile = join(dir, "kubectl.log");
    fs.writeFileSync(lease, "", { mode: 0o600 });

    const args = ["port-forward", "--address", HOST, "--namespace", forward.namespace];
    if (forward.kubeconfig) {
      args.push("--kubeconfig", forward.kubeconfig.replace(/^~(?=\/)/, homedir()));
    }
    if (forward.context) {
      args.push("--context", forward.context);
    }
    // With no local port, kubectl picks a free one.
    args.push(`service/${forward.service}`, `${localPort ?? ""}:${forward.port}`);

    fs.rmSync(logFile, { force: true });
    const log = fs.openSync(logFile, "w", 0o600);
    const supervisor = spawn(
      "/bin/sh",
      ["-c", SUPERVISOR, "argocd-port-forward", lease, pidFile, String(idleMinutes), kubectl, ...args],
      { detached: true, stdio: ["ignore", log, log], env: { ...process.env, PATH: searchPath.join(delimiter) } },
    );
    let exited = false;
    supervisor.on("exit", () => (exited = true));
    supervisor.on("error", () => (exited = true));
    supervisor.unref();
    fs.closeSync(log);

    const deadline = Date.now() + startTimeoutMs;
    let state: ForwardState | undefined;
    while (!state && Date.now() < deadline) {
      const output = read(logFile);
      const port = Number(/Forwarding from 127\.0\.0\.1:(\d+)/.exec(output)?.[1]);
      const kubectlPid = Number(read(pidFile));
      if (port && kubectlPid && supervisor.pid) {
        state = { target: portForwardKey(forward), supervisorPid: supervisor.pid, kubectlPid, localPort: port, lease };
        fs.writeFileSync(stateFile(dir), JSON.stringify(state), { mode: 0o600 });
      } else if (exited) {
        throw new PortForwardError(explain(output, localPort));
      } else {
        await wait(100);
      }
    }
    if (!state) {
      // Removing the lease makes the supervisor stop kubectl.
      fs.rmSync(lease, { force: true });
      throw new PortForwardError("Timed out connecting to the Kubernetes cluster.");
    }

    const url = `${forward.protocol}://${HOST}:${state.localPort}`;
    if (!(await argoAnswers(url)) || !(await isOurs(state))) {
      const output = read(logFile);
      await stop(dir);
      throw new PortForwardError(
        /error/i.test(output)
          ? explain(output, localPort)
          : `Connected to ${forward.service}, but Argo CD didn't answer over ${forward.protocol.toUpperCase()}.`,
      );
    }
    answeredAt.set(url, Date.now());
    return url;
  }

  async function connect(dir: string, forward: PortForward, localPort: number | undefined): Promise<string> {
    const state = readState(dir);
    if (
      state?.target === portForwardKey(forward) &&
      (localPort === undefined || state.localPort === localPort) &&
      (await isOurs(state))
    ) {
      const url = `${forward.protocol}://${HOST}:${state.localPort}`;
      // The connection to the cluster can die while kubectl keeps running, after sleep for instance.
      if (Date.now() - (answeredAt.get(url) ?? 0) < RECHECK_MS || (await argoAnswers(url))) {
        answeredAt.set(url, Date.now());
        touch(state.lease);
        return url;
      }
    }
    await stop(dir);
    return start(dir, forward, localPort);
  }

  function ensure(dir: string, forward: PortForward, { localPort }: EnsureOptions = {}): Promise<string> {
    const current = pending.get(dir);
    if (current && (localPort === undefined || current.localPort === localPort)) {
      return current.url;
    }
    const url = (current?.url.catch(() => undefined) ?? Promise.resolve())
      .then(() => connect(dir, forward, localPort))
      .finally(() => {
        if (pending.get(dir)?.url === url) {
          pending.delete(dir);
        }
      });
    pending.set(dir, { localPort, url });
    return url;
  }

  return {
    ensure,
    stop,
    hold(dir, hours) {
      const state = readState(dir);
      if (state) {
        const until = new Date(Date.now() + hours * 3_600_000);
        try {
          fs.utimesSync(state.lease, until, until);
        } catch {
          // The forward has just stopped, so there is nothing to keep open.
        }
      }
    },
    async isRunning(dir) {
      const state = readState(dir);
      return state !== undefined && (await isOurs(state));
    },
  };
}
