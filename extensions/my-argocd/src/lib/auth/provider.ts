/**
 * Resolves the bearer token for an instance, from whichever store its auth mode names.
 *
 * The `sso` mode is the one that matters. Where the session can be renewed, that happens ahead of
 * expiry rather than on a 401, because a 401 is something the operator sees and a renewal a minute
 * early is something they never do.
 *
 * Every failure is an AuthError carrying the instance and the host, because the only useful
 * recovery is "log in to that host", and the UI needs both to offer it. No message ever
 * carries the token itself.
 */

import type { ArgoInstance } from "../config/instances";
import { instanceHost } from "../config/instances";

export class AuthError extends Error {
  /**
   * @param expired True when there was a session and it lapsed or was refused, as opposed to
   * no credential at all. The UI starts the sign-in again by itself only in that case: opening
   * a browser for an instance the operator never logged in to would be a surprise.
   */
  constructor(
    message: string,
    readonly instanceId: string,
    readonly host: string,
    readonly expired = false,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface TokenProviderDeps {
  readStoredToken: (instanceId: string) => Promise<string | undefined>;
  /** Reads the stored SSO session, renewing it silently when it is close to lapsing. */
  readSsoToken?: (instance: ArgoInstance) => Promise<string>;
}

export type TokenProvider = (instance: ArgoInstance) => Promise<string>;

export function createTokenProvider(deps: TokenProviderDeps): TokenProvider {
  return async (instance) => {
    const host = instanceHost(instance);

    if (instance.authMode === "sso") {
      if (!deps.readSsoToken) {
        throw new AuthError(`Single sign-on is not wired up in this context for ${instance.name}.`, instance.id, host);
      }
      return deps.readSsoToken(instance);
    }

    const token = await deps.readStoredToken(instance.id);
    if (!token) {
      throw new AuthError(
        `No API token stored for ${instance.name}. Add one from Manage Instances.`,
        instance.id,
        host,
      );
    }
    return token;
  };
}
