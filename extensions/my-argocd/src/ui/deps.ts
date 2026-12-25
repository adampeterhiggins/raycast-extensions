/**
 * The single place where the pure lib layer is wired to the real world: the Raycast runtime,
 * the filesystem, the network and kubectl. Everything below src/lib takes these as
 * arguments, which is what keeps it testable.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { environment } from "@raycast/api";
import { join } from "node:path";
import { ArgoClient, type ClientDeps } from "../lib/argocd/client";
import { fetchOidcSettings, type OidcSettings } from "../lib/argocd/settings";
import { discoveryIssuer, reachableEndpoints } from "../lib/auth/endpoints";
import { discover, refreshTokens, type OidcEndpoints } from "../lib/auth/oidc";
import { parseSession, serializeSession, type SsoSession } from "../lib/auth/session";
import { createSsoTokenReader } from "../lib/auth/sso";
import { probeInstance, type Reachability } from "../lib/argocd/probe";
import { ProjectionCache } from "../lib/cache/store";
import {
  clearInstanceSecrets,
  clearSession,
  readSessionRaw,
  readToken,
  writeSessionRaw,
  writeToken,
} from "../lib/auth/secrets";
import { createTokenProvider } from "../lib/auth/provider";
import { activePortForward, type ArgoInstance } from "../lib/config/instances";
import { createPortForwarder } from "../lib/kube/portForward";
import { readPreferences } from "./preferences";
import { secretStore } from "./storage";

/**
 * The credential accessors. Both live in Raycast's encrypted, extension-private storage, and
 * the SSO session is renewed here rather than anywhere the operator can see. Nothing about the
 * provider is hardcoded: it all comes from the instance's own settings endpoint.
 */
export async function readSsoSession(instanceId: string): Promise<SsoSession | undefined> {
  return parseSession(await readSessionRaw(secretStore, instanceId));
}

export async function writeSsoSession(instanceId: string, session: SsoSession): Promise<void> {
  await writeSessionRaw(secretStore, instanceId, serializeSession(session));
}

export async function clearSsoSession(instanceId: string): Promise<void> {
  await clearSession(secretStore, instanceId);
}

export function readApiToken(instanceId: string): Promise<string | undefined> {
  return readToken(secretStore, instanceId);
}

export function writeApiToken(instanceId: string, raw: string): Promise<void> {
  return writeToken(secretStore, instanceId, raw);
}

/** Called when an instance is removed, so nothing it owned is left behind. */
export function clearSecrets(instanceId: string): Promise<void> {
  return clearInstanceSecrets(secretStore, instanceId);
}

const forwarder = createPortForwarder();

function forwardDir(instanceId: string): string {
  return join(environment.supportPath, "port-forwards", instanceId);
}

/**
 * Where the extension reaches an instance right now. For one behind a port forward that starts
 * the forward, or checks that the running one is still ours, so it is asked before every request
 * rather than remembered.
 */
export async function getBaseUrl(instance: ArgoInstance, localPort?: number): Promise<string> {
  const forward = activePortForward(instance);
  return forward ? forwarder.ensure(forwardDir(instance.id), forward, { localPort }) : instance.baseUrl;
}

/** Keeps the forward up for a working day, for a web page the extension can't see being used. */
export function holdPortForward(instance: ArgoInstance): void {
  forwarder.hold(forwardDir(instance.id), 8);
}

export function isPortForwardRunning(instanceId: string): Promise<boolean> {
  return forwarder.isRunning(forwardDir(instanceId));
}

export function stopPortForward(instanceId: string): Promise<void> {
  return forwarder.stop(forwardDir(instanceId));
}

export async function discoverEndpoints(instance: ArgoInstance, settings: OidcSettings): Promise<OidcEndpoints> {
  const baseUrl = await getBaseUrl(instance);
  const endpoints = await discover(discoveryIssuer(settings, baseUrl), { fetch: globalThis.fetch });
  return reachableEndpoints(endpoints, settings, baseUrl);
}

/** Nothing about the provider is hardcoded: it all comes from the instance's settings endpoint. */
const readSsoToken = createSsoTokenReader({
  readSession: readSsoSession,
  writeSession: writeSsoSession,
  clearSession: clearSsoSession,
  readSettings: async (instance) => fetchOidcSettings(await getBaseUrl(instance), { fetch: globalThis.fetch }),
  discover: discoverEndpoints,
  refresh: (endpoints, clientId, refreshToken, scopes) =>
    refreshTokens({ endpoints, clientId, refreshToken, scopes }, { fetch: globalThis.fetch, now: Date.now }),
  now: () => Date.now(),
});

export const getToken = createTokenProvider({
  readStoredToken: readApiToken,
  readSsoToken,
});

export function makeClient(instance: ArgoInstance): ArgoClient {
  const { requestTimeoutSeconds } = readPreferences();
  const deps: ClientDeps = {
    fetch: globalThis.fetch,
    getToken,
    getBaseUrl: (target) => getBaseUrl(target),
    timeoutMs: requestTimeoutSeconds * 1000,
  };
  return new ArgoClient(instance, deps);
}

export function makeCache(): ProjectionCache {
  return new ProjectionCache(join(environment.supportPath, "cache"), {
    readFile: (path) => readFile(path, "utf8"),
    writeFile: (path, data) => writeFile(path, data, { encoding: "utf8", mode: 0o600 }),
    rename,
    mkdir: async (path) => {
      await mkdir(path, { recursive: true });
    },
    now: () => Date.now(),
  });
}

export function probe(instance: ArgoInstance): Promise<Reachability> {
  const { probeTimeoutSeconds } = readPreferences();
  return probeInstance(instance, {
    fetch: globalThis.fetch,
    now: () => Date.now(),
    timeoutMs: probeTimeoutSeconds * 1000,
    getBaseUrl: (target) => getBaseUrl(target),
  });
}
