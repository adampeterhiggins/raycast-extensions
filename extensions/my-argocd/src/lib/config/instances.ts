/**
 * The instance registry. Instances are user data, not build-time configuration: a Raycast
 * preference cannot hold a variable number of entries, and hardcoding hostnames would put
 * internal topology in the repository.
 *
 * parseInstances reads storage a user can edit, so it repairs what it can and drops the rest
 * rather than throwing.
 */

import { describePortForward, parsePortForward, portForwardKey, type PortForward } from "../kube/portForward";

export type Environment = "prod" | "preprod" | "canary" | "dev";

/**
 * `sso` runs the browser login from the extension. `token` reads a token this extension stored.
 *
 * The original extension could also reuse the argocd CLI's session. That is left out on purpose:
 * it spends the CLI's refresh token without writing the new one back, and a provider that rotates
 * them, as the bundled Dex does, then ends the CLI's own session.
 */
export type AuthMode = "sso" | "token";

export type Connection = "direct" | "port-forward";

export interface ArgoInstance {
  id: string;
  name: string;
  /** Empty for an instance that has only ever been reached through a port forward. */
  baseUrl: string;
  /** Absent means direct. */
  connection?: Connection;
  /** Kept when the connection is direct, so switching back doesn't need the details again. */
  portForward?: PortForward;
  env: Environment;
  authMode: AuthMode;
  /** Ask the bundled Dex for a refresh token, at the cost of the argocd CLI's. */
  renewInBackground?: boolean;
  /** The Dex connector to sign in with, for a server that offers several. */
  connectorId?: string;
  allowWrite: boolean;
  enabled: boolean;
}

export interface InstanceDraft {
  id?: string;
  name: string;
  baseUrl?: string;
  connection?: Connection;
  portForward?: PortForward;
  env: Environment;
  authMode: AuthMode;
  renewInBackground?: boolean;
  connectorId?: string;
  allowWrite?: boolean;
  enabled?: boolean;
}

export class ValidationError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

const ENVIRONMENTS: readonly Environment[] = ["prod", "preprod", "canary", "dev"];
const CONNECTOR_ID = /^[A-Za-z0-9._-]{1,100}$/;
const AUTH_MODES: readonly AuthMode[] = ["sso", "token"];

/**
 * Loopback by name or by address, including the IPv6 form the URL parser hands back in
 * brackets. Not a substring match: an attacker-chosen `localhost.example.com` must not pass.
 */
export function isLoopback(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("The server URL is required.", "baseUrl");
  }

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new ValidationError("The server URL is not a valid URL.", "baseUrl");
  }

  // Cleartext and a dotless hostname are allowed for loopback only. Traffic to loopback
  // never leaves the machine, so https buys nothing there, and it is how ArgoCD is reached
  // locally: kubectl port-forward svc/argocd-server, then argocd login localhost:8080
  // --plaintext. Everything else must be https, which is what protects a real token.
  if (!isLoopback(url.hostname)) {
    if (url.protocol !== "https:") {
      throw new ValidationError("The server URL must use https, except on localhost.", "baseUrl");
    }
    if (url.hostname.length === 0 || !url.hostname.includes(".")) {
      throw new ValidationError("The server URL must carry a hostname.", "baseUrl");
    }
  } else if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ValidationError("The server URL must use http or https.", "baseUrl");
  }

  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

type Address = Pick<ArgoInstance, "baseUrl" | "connection" | "portForward">;

/** The forward an instance is reached through now, as opposed to one it merely remembers. */
export function activePortForward(instance: Address): PortForward | undefined {
  return instance.connection === "port-forward" ? instance.portForward : undefined;
}

/**
 * Identifies the server an instance points at. A credential belongs to one of these, and a port
 * forward's local address can't stand in for it because the port changes.
 */
export function serverKey(instance: Address): string {
  const forward = activePortForward(instance);
  return forward ? `port-forward:${portForwardKey(forward)}` : instance.baseUrl;
}

/** How an instance's address reads in a list. */
export function instanceAddress(instance: Address): string {
  const forward = activePortForward(instance);
  return forward ? describePortForward(forward) : instance.baseUrl;
}

/** What to call the server in a message. Every forward has the same host, so its name says more. */
export function instanceHost(instance: Address & Pick<ArgoInstance, "name">): string {
  return activePortForward(instance) ? instance.name : new URL(instance.baseUrl).host;
}

export function validateInstance(draft: InstanceDraft, existing: ArgoInstance[], newId: () => string): ArgoInstance {
  const name = draft.name.trim();
  if (name.length === 0) {
    throw new ValidationError("The name is required.", "name");
  }

  const connection = draft.connection ?? "direct";
  const forwarded = connection === "port-forward";
  const portForward = draft.portForward === undefined ? undefined : parsePortForward(draft.portForward);
  if (forwarded && !portForward) {
    throw new ValidationError("A port forward needs a valid namespace, service and port.", "service");
  }
  // The server address is optional behind a port forward, where nothing uses it.
  const baseUrl = forwarded && !draft.baseUrl?.trim() ? "" : normalizeBaseUrl(draft.baseUrl ?? "");
  const id = draft.id ?? newId();
  const key = serverKey({ baseUrl, connection, portForward });

  const others = existing.filter((candidate) => candidate.id !== id);
  if (others.some((candidate) => candidate.name.toLowerCase() === name.toLowerCase())) {
    throw new ValidationError("Another instance already uses this name.", "name");
  }
  if (others.some((candidate) => serverKey(candidate) === key)) {
    throw new ValidationError("Another instance already points at this server.", forwarded ? "service" : "baseUrl");
  }

  if (!ENVIRONMENTS.includes(draft.env)) {
    throw new ValidationError("Unknown environment.", "env");
  }
  if (!AUTH_MODES.includes(draft.authMode)) {
    throw new ValidationError("Unknown authentication mode.", "authMode");
  }

  const connectorId = draft.connectorId?.trim();
  if (connectorId && !CONNECTOR_ID.test(connectorId)) {
    throw new ValidationError("A connector ID has only letters, numbers, dots, dashes and underscores.", "connectorId");
  }

  return {
    id,
    name,
    baseUrl,
    connection,
    ...(portForward ? { portForward } : {}),
    env: draft.env,
    authMode: draft.authMode,
    renewInBackground: draft.renewInBackground ?? false,
    ...(connectorId ? { connectorId } : {}),
    // Any instance can be writable, production included. What stands between a stray keystroke
    // and a production sync is the confirmation, and Argo CD's own permissions behind it.
    allowWrite: draft.allowWrite ?? true,
    enabled: draft.enabled ?? true,
  };
}

/**
 * True when an edit invalidates whatever credential the instance already holds.
 *
 * An edit keeps the instance's id, so its stored session survives it. Point the instance at
 * another server, or switch its auth mode, and the old provider's token is still what gets
 * sent. The token reader cannot catch this on its common path: it returns a live session
 * without asking the server anything, which is what makes opening a command free, and
 * validating the provider binding there would cost a settings request on every read.
 *
 * So the invalidation happens here, once, at the edit.
 */
export function credentialsInvalidatedBy(previous: ArgoInstance, next: ArgoInstance): boolean {
  return serverKey(previous) !== serverKey(next) || previous.authMode !== next.authMode;
}

export function upsertInstance(instances: ArgoInstance[], instance: ArgoInstance): ArgoInstance[] {
  const index = instances.findIndex((candidate) => candidate.id === instance.id);
  if (index === -1) {
    return [...instances, instance];
  }
  const next = [...instances];
  next[index] = instance;
  return next;
}

/** Names the instance a shortcut opens. */
export interface InstanceReference {
  instanceId?: string;
  instanceName?: string;
}

/**
 * Finds the instance a shortcut was made for. By id first, so renaming it doesn't break the
 * shortcut, then by name, because the id differs on every Mac and Raycast can sync shortcuts.
 */
export function findInstance(instances: ArgoInstance[], reference: InstanceReference): ArgoInstance | undefined {
  const name = reference.instanceName?.toLowerCase();
  return (
    instances.find((candidate) => candidate.id === reference.instanceId) ??
    instances.find((candidate) => candidate.name.toLowerCase() === name)
  );
}

/** The instances an environment's own command searches. */
export function instancesIn(instances: ArgoInstance[], env: Environment): ArgoInstance[] {
  return instances.filter((candidate) => candidate.enabled && candidate.env === env);
}

export function removeInstance(instances: ArgoInstance[], id: string): ArgoInstance[] {
  return instances.filter((candidate) => candidate.id !== id);
}

function coerceInstance(raw: unknown): ArgoInstance | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const value = raw as Record<string, unknown>;
  const { id, name, baseUrl, env, authMode } = value;

  if (typeof id !== "string" || id.length === 0) return undefined;
  if (typeof name !== "string" || name.length === 0) return undefined;
  if (typeof baseUrl !== "string") return undefined;
  if (typeof env !== "string" || !ENVIRONMENTS.includes(env as Environment)) return undefined;
  if (typeof authMode !== "string" || !AUTH_MODES.includes(authMode as AuthMode)) return undefined;

  const connection: Connection = value.connection === "port-forward" ? "port-forward" : "direct";
  const portForward = parsePortForward(value.portForward);
  if (connection === "port-forward" && !portForward) return undefined;

  let normalized = "";
  try {
    normalized = normalizeBaseUrl(baseUrl);
  } catch {
    if (connection === "direct") return undefined;
  }

  return {
    id,
    name,
    baseUrl: normalized,
    connection,
    ...(portForward ? { portForward } : {}),
    env: env as Environment,
    authMode: authMode as AuthMode,
    renewInBackground: value.renewInBackground === true,
    ...(typeof value.connectorId === "string" && CONNECTOR_ID.test(value.connectorId)
      ? { connectorId: value.connectorId }
      : {}),
    allowWrite: value.allowWrite === true,
    enabled: value.enabled !== false,
  };
}

export function parseInstances(raw: string | undefined): ArgoInstance[] {
  if (!raw) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.map(coerceInstance).filter((instance): instance is ArgoInstance => instance !== undefined);
}

export function serializeInstances(instances: ArgoInstance[]): string {
  return JSON.stringify(instances);
}
