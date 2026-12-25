import { execFile, spawn } from "child_process";
import fs from "fs";
import http from "http";
import https from "https";
import { homedir } from "os";
import path from "path";

export interface PortForward {
  kubeconfig?: string;
  context?: string;
  namespace: string;
  service: string;
  port: number;
  protocol: "http" | "https";
}

interface ForwardState {
  target: string;
  supervisorPid: number;
  kubectlPid: number;
  localPort: number;
}

const HOST = "127.0.0.1";
const IDLE_MINUTES = 30;
const START_TIMEOUT_MS = 20_000;
const ANSWER_TIMEOUT_MS = 5_000;

// Raycast doesn't load the shell profile, so look where kubectl and the cloud login plugins are usually installed
const SEARCH_PATH = [
  path.join(homedir(), "google-cloud-sdk/bin"),
  "/opt/homebrew/share/google-cloud-sdk/bin",
  "/usr/local/share/google-cloud-sdk/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(homedir(), ".local/bin"),
  path.join(homedir(), "bin"),
  ...(process.env.PATH ?? "").split(":"),
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].filter((entry, index, all) => entry && all.indexOf(entry) === index);

// Raycast stops the command when its window closes, so a detached shell owns kubectl. It stops kubectl once the lease
// file is removed or hasn't been touched for a while.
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
trap 'kill "$child" "$watcher" 2>/dev/null; exit 0' TERM INT HUP
wait "$child"
kill "$watcher" 2>/dev/null
`;

export class PortForwardError extends Error {}

const KUBERNETES_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export function isKubernetesName(value: string): boolean {
  return KUBERNETES_NAME.test(value);
}

export function isPort(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value < 65536;
}

// Checks details that came from outside the settings form, e.g. a deeplink
export function parsePortForward(input: unknown): PortForward {
  const candidate = input as PortForward;
  const protocol = candidate?.protocol ?? "http";
  const optionalStrings = [candidate?.kubeconfig, candidate?.context];
  if (
    !isKubernetesName(String(candidate?.namespace)) ||
    !isKubernetesName(String(candidate?.service)) ||
    !isPort(candidate.port) ||
    !["http", "https"].includes(protocol) ||
    optionalStrings.some((value) => value !== undefined && typeof value !== "string")
  ) {
    throw new Error("A port forward needs a valid namespace, service and port");
  }
  const { kubeconfig, context, namespace, service, port } = candidate;
  return { kubeconfig, context, namespace, service, port, protocol };
}

export function describePortForward({ service, namespace, port }: PortForward): string {
  return `${service}.${namespace}:${port} (port forward)`;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function files(dir: string) {
  return {
    state: path.join(dir, "state.json"),
    lease: path.join(dir, "lease"),
    pid: path.join(dir, "kubectl.pid"),
    log: path.join(dir, "kubectl.log"),
  };
}

function read(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function readState(dir: string): ForwardState | undefined {
  try {
    return JSON.parse(read(files(dir).state)) as ForwardState;
  } catch {
    return undefined;
  }
}

function processInfo(pid: number): Promise<{ parent: number; command: string } | undefined> {
  return new Promise((resolve) =>
    execFile("/bin/ps", ["-ww", "-o", "ppid=,command=", "-p", String(pid)], (error, stdout) => {
      const match = error ? null : stdout.trim().match(/^(\d+)\s+(.*)$/s);
      resolve(match ? { parent: Number(match[1]), command: match[2] } : undefined);
    })
  );
}

// kubectl holds the local port for as long as it runs, so finding our own kubectl alive means the port is still ours
// and it's safe to send a token there
async function isOurs(state: ForwardState): Promise<boolean> {
  const kubectl = await processInfo(state.kubectlPid);
  return kubectl?.parent === state.supervisorPid && kubectl.command.includes("port-forward");
}

function urlFor(forward: PortForward, localPort: number): string {
  return `${forward.protocol}://${HOST}:${localPort}`;
}

// Any reply from Vault's health endpoint will do: a sealed or standby Vault answers with an error status
function vaultAnswers(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = (url.startsWith("https:") ? https : http).get(
      `${url}/v1/sys/health`,
      { timeout: ANSWER_TIMEOUT_MS, agent: false },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve(body.includes('"initialized"')));
        response.on("error", () => resolve(false));
      }
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(false));
  });
}

function findKubectl(): string {
  const kubectl = SEARCH_PATH.map((dir) => path.join(dir, "kubectl")).find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!kubectl) {
    throw new PortForwardError("Could not find kubectl. Install it, then try again.");
  }
  return kubectl;
}

function explain(log: string): string {
  if (/gcloud auth login|reauth|invalid_grant|failed to retrieve access token/i.test(log)) {
    return "Your Google Cloud login has expired. Run `gcloud auth login` in a terminal, then try again.";
  }
  if (/unauthorized|must be logged in/i.test(log)) {
    return "The Kubernetes cluster rejected your login. Sign in to it again, then try again.";
  }
  const lastLine = log.trim().split("\n").pop();
  return lastLine
    ? `kubectl could not start the port forward: ${lastLine}`
    : "kubectl could not start the port forward.";
}

export async function stopPortForward(dir: string): Promise<void> {
  const { lease, state: stateFile, pid } = files(dir);
  const state = readState(dir);
  fs.rmSync(lease, { force: true });
  if (state) {
    const [supervisor, kubectl] = await Promise.all([processInfo(state.supervisorPid), processInfo(state.kubectlPid)]);
    if (supervisor?.command.includes(lease)) {
      process.kill(state.supervisorPid);
    } else if (kubectl?.command.includes(`port-forward --address ${HOST}`)) {
      process.kill(state.kubectlPid);
    }
  }
  fs.rmSync(stateFile, { force: true });
  fs.rmSync(pid, { force: true });
}

export async function isPortForwardRunning(dir: string): Promise<boolean> {
  const state = readState(dir);
  return state !== undefined && (await isOurs(state));
}

async function start(dir: string, forward: PortForward): Promise<string> {
  const kubectl = findKubectl();
  const { state: stateFile, lease, pid: pidFile, log: logFile } = files(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(lease, "");

  const args = ["port-forward", "--address", HOST, "--namespace", forward.namespace];
  if (forward.kubeconfig) {
    args.push("--kubeconfig", forward.kubeconfig.replace(/^~(?=\/)/, homedir()));
  }
  if (forward.context) {
    args.push("--context", forward.context);
  }
  // No local port, so kubectl picks a free one
  args.push(`service/${forward.service}`, `:${forward.port}`);

  const log = fs.openSync(logFile, "w", 0o600);
  const supervisor = spawn(
    "/bin/sh",
    ["-c", SUPERVISOR, "vault-port-forward", lease, pidFile, String(IDLE_MINUTES), kubectl, ...args],
    { detached: true, stdio: ["ignore", log, log], env: { ...process.env, PATH: SEARCH_PATH.join(":") } }
  );
  let exited = false;
  supervisor.on("exit", () => (exited = true));
  supervisor.on("error", () => (exited = true));
  supervisor.unref();
  fs.closeSync(log);

  const deadline = Date.now() + START_TIMEOUT_MS;
  let state: ForwardState | undefined;
  while (Date.now() < deadline) {
    const output = read(logFile);
    const localPort = Number(output.match(/Forwarding from 127\.0\.0\.1:(\d+)/)?.[1]);
    const kubectlPid = Number(read(pidFile));
    if (localPort && kubectlPid && supervisor.pid) {
      state = { target: JSON.stringify(forward), supervisorPid: supervisor.pid, kubectlPid, localPort };
      fs.writeFileSync(stateFile, JSON.stringify(state));
      break;
    }
    if (exited) {
      throw new PortForwardError(explain(output));
    }
    await wait(100);
  }

  if (!state) {
    // Removing the lease makes the supervisor stop kubectl
    fs.rmSync(lease, { force: true });
    throw new PortForwardError("Timed out connecting to the Kubernetes cluster.");
  }
  const url = urlFor(forward, state.localPort);
  if (!(await vaultAnswers(url)) || !(await isOurs(state))) {
    const output = read(logFile);
    await stopPortForward(dir);
    throw new PortForwardError(
      /error/i.test(output)
        ? explain(output)
        : `Connected to ${forward.service}, but Vault didn't answer over ${forward.protocol.toUpperCase()}.`
    );
  }
  return url;
}

const answeredAt = new Map<string, number>();
const pending = new Map<string, Promise<string>>();

// Returns the local url for a vault, starting its port forward or replacing one that has stopped working
export function ensurePortForward(dir: string, forward: PortForward, onStart?: () => unknown): Promise<string> {
  let connection = pending.get(dir);
  if (!connection) {
    connection = connect(dir, forward, onStart).finally(() => pending.delete(dir));
    pending.set(dir, connection);
  }
  return connection;
}

async function connect(dir: string, forward: PortForward, onStart?: () => unknown): Promise<string> {
  const state = readState(dir);
  if (state?.target === JSON.stringify(forward) && (await isOurs(state))) {
    const url = urlFor(forward, state.localPort);
    // The tunnel can die while kubectl keeps running, e.g. after sleep, so check it still answers every so often
    if (Date.now() - (answeredAt.get(url) ?? 0) < 10_000 || (await vaultAnswers(url))) {
      answeredAt.set(url, Date.now());
      fs.writeFileSync(files(dir).lease, "");
      return url;
    }
  }
  await onStart?.();
  await stopPortForward(dir);
  const url = await start(dir, forward);
  answeredAt.set(url, Date.now());
  return url;
}
