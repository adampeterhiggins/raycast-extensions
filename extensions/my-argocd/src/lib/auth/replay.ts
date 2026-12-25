/**
 * Finishes a sign-in whose callback address the browser could not load.
 *
 * With the server off the internet, the identity provider still sends the browser to
 * `<url>/api/dex/callback?code=…&state=…`, and the page fails. The address is all that is needed:
 * Dex keeps the rest of the sign-in on the server, so sending the same request through the port
 * forward finishes it. Dex then answers with a redirect to the extension, which is returned here
 * for the browser to follow.
 */

import { moveOrigin } from "./endpoints";
import { OidcError } from "./oidc";

const MAX_STEPS = 6;

export interface ReplayOptions {
  /** The address the browser ended up on, as pasted. */
  address: string;
  /** The address Argo CD is configured with, which the provider sends the browser back to. */
  serverUrl: string;
  /** Where the extension reaches the same server. */
  baseUrl: string;
  /** Where Dex sends the browser once the sign-in is complete. */
  redirectUri: string;
  fetch: typeof globalThis.fetch;
  timeoutMs?: number;
}

export function callbackAddress(serverUrl: string): string {
  return `${serverUrl.replace(/\/+$/, "")}/api/dex/callback`;
}

export async function replayCallback(options: ReplayOptions): Promise<string> {
  const { serverUrl, baseUrl, redirectUri } = options;
  const address = options.address.trim();
  const expected = new URL(callbackAddress(serverUrl));
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url || url.origin !== expected.origin || url.pathname !== expected.pathname || !url.searchParams.has("state")) {
    throw new OidcError(
      `That is not the address the sign-in ends on. It starts with ${expected.toString()} and carries a long code.`,
      "callback",
    );
  }

  let next = moveOrigin(url.toString(), serverUrl, baseUrl);
  for (let step = 0; step < MAX_STEPS; step++) {
    let response: Response;
    try {
      response = await options.fetch(next, {
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
    } catch {
      throw new OidcError("Could not reach Argo CD through the port forward.", "unreachable");
    }
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) {
      break;
    }
    const target = new URL(location, next);
    const landing = new URL(redirectUri);
    if (target.origin === landing.origin && target.pathname === landing.pathname) {
      return target.toString();
    }
    const moved = new URL(moveOrigin(target.toString(), serverUrl, baseUrl));
    if (moved.origin !== new URL(baseUrl).origin) {
      break;
    }
    next = moved.toString();
  }
  throw new OidcError(
    "Argo CD did not accept that address. Each one works once and only for a few minutes, so start the sign-in again. If it keeps happening, your account may not have access.",
    "callback",
  );
}
