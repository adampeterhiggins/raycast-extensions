/**
 * Works out where each half of a sign-in goes when the server is reached through a port forward.
 *
 * Argo CD builds every sign-in address from its own configured `url`. The extension reaches the
 * same server at another address, so its own requests move there. The browser half is different:
 * the identity provider sends the browser back to `<url>/api/dex/callback`, whatever address the
 * sign-in started from, so what matters is whether the browser can load the configured `url`.
 */

import type { OidcSettings } from "../argocd/settings";
import type { OidcEndpoints } from "./oidc";

/** Moves an address from one origin to another, leaving anything on a third origin alone. */
export function moveOrigin(address: string, from: string, to: string): string {
  const url = new URL(address);
  const target = new URL(to);
  if (url.origin !== new URL(from).origin) {
    return address;
  }
  url.protocol = target.protocol;
  url.hostname = target.hostname;
  // Set on its own, because assigning a host that has no port keeps the old one.
  url.port = target.port;
  return url.toString();
}

/**
 * The fixed local port a server expects to be reached on, when its own `url` is an address on
 * this Mac. Undefined for a server with any other address.
 */
export function fixedLocalPort(serverUrl: string | undefined): number | undefined {
  if (!serverUrl || !URL.canParse(serverUrl)) {
    return undefined;
  }
  const url = new URL(serverUrl);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return local && url.protocol === "http:" && url.port !== "" ? Number(url.port) : undefined;
}

/** Where to read the provider metadata from: the bundled Dex is served by Argo CD itself. */
export function discoveryIssuer(settings: OidcSettings, baseUrl: string): string {
  return settings.dexUrl ? moveOrigin(settings.issuer, settings.dexUrl, baseUrl) : settings.issuer;
}

/** The token endpoint is only ever called by the extension, so it goes where the extension can reach it. */
export function reachableEndpoints(endpoints: OidcEndpoints, settings: OidcSettings, baseUrl: string): OidcEndpoints {
  return settings.dexUrl
    ? { ...endpoints, tokenEndpoint: moveOrigin(endpoints.tokenEndpoint, settings.dexUrl, baseUrl) }
    : endpoints;
}

/**
 * Dex keeps one refresh token per person, provider and client. Signing in with `offline_access`
 * deletes the one before it, and the client is the same `argo-cd-cli` that the argocd command
 * uses. So asking for one here would end the CLI session on this and every other Mac. Without it,
 * a sign-in lasts as long as its token and touches nothing else.
 */
export function signInScopes(settings: OidcSettings, renewInBackground: boolean): string[] {
  const scopes = settings.scopes.length > 0 ? settings.scopes : ["openid", "profile", "email", "groups"];
  const base = scopes.filter((scope) => scope !== "offline_access");
  if (!base.includes("openid")) {
    base.unshift("openid");
  }
  return settings.dexUrl && !renewInBackground ? base : [...base, "offline_access"];
}
