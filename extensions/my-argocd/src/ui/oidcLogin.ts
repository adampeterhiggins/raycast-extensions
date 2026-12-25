/**
 * Runs one browser sign-in. The decisions are made in `lib/auth`, which is tested; what is left
 * here is Raycast, the browser and the order of things.
 *
 * The port is 8085 and the path is /auth/callback, matching what the argocd CLI uses. That is
 * deliberate: it is the one redirect address the bundled Dex accepts, and for any other provider
 * registering it once serves both the CLI and this extension.
 */

import { createHash, randomBytes } from "node:crypto";
import { closeMainWindow, open, PopToRootType } from "@raycast/api";
import { answersAsArgo } from "../lib/argocd/probe";
import { fetchOidcSettings } from "../lib/argocd/settings";
import { fixedLocalPort, moveOrigin, signInScopes } from "../lib/auth/endpoints";
import { buildAuthorizeUrl, createPkce, exchangeCode } from "../lib/auth/oidc";
import { sessionFromTokens, type SsoSession } from "../lib/auth/session";
import { startSignInServer } from "../lib/auth/signInServer";
import { activePortForward, serverKey, type ArgoInstance } from "../lib/config/instances";
import { discoverEndpoints, getBaseUrl } from "./deps";

const CALLBACK_PORT = 8085;
const LOGIN_TIMEOUT_MS = 180_000;
/** Copying an address across takes longer than a sign-in that comes back by itself. */
const PASTE_TIMEOUT_MS = 600_000;
const SERVER_CHECK_MS = 4_000;

/**
 * Runs the whole browser login for one instance and returns the session to store.
 *
 * The provider configuration comes from the instance itself, so the extension carries none and
 * pointing it at another Argo CD needs nothing but its address.
 */
export async function loginWithSso(instance: ArgoInstance): Promise<SsoSession> {
  const settings = await fetchOidcSettings(await getBaseUrl(instance), { fetch: globalThis.fetch });

  // A server configured with an address on this Mac needs the forward on that exact port, because
  // that is where the identity provider will send the browser.
  const baseUrl = await getBaseUrl(instance, fixedLocalPort(settings.dexUrl));
  const endpoints = await discoverEndpoints(instance, settings);

  // Behind a forward, the browser may not be able to load the page the provider sends it back to.
  const { dexUrl } = settings;
  const needsPaste =
    dexUrl !== undefined &&
    activePortForward(instance) !== undefined &&
    !(await answersAsArgo(dexUrl, { fetch: globalThis.fetch, timeoutMs: SERVER_CHECK_MS }));

  const pkce = createPkce({
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
    sha256: (input) => new Uint8Array(createHash("sha256").update(input).digest()),
  });
  const state = randomBytes(16).toString("base64url");
  const server = await startSignInServer({
    port: CALLBACK_PORT,
    state,
    timeoutMs: needsPaste ? PASTE_TIMEOUT_MS : LOGIN_TIMEOUT_MS,
  });

  try {
    const { authorizationEndpoint } = endpoints;
    const authorizeUrl = buildAuthorizeUrl({
      endpoints: {
        authorizationEndpoint: needsPaste ? moveOrigin(authorizationEndpoint, dexUrl, baseUrl) : authorizationEndpoint,
      },
      clientId: settings.clientId,
      redirectUri: server.redirectUri,
      scopes: signInScopes(settings, instance.renewInBackground === true),
      pkce,
      state,
      connectorId: dexUrl === undefined ? undefined : instance.connectorId,
    });
    if (needsPaste) {
      server.acceptPaste({
        instanceName: instance.name,
        authorizeUrl,
        serverUrl: dexUrl,
        baseUrl,
        fetch: globalThis.fetch,
      });
    }

    // The callback server lives in this command's process: a pop to root while the user is in
    // the browser unloads it and the redirect hits a closed port. Do NOT drop the Suspended.
    await closeMainWindow({ popToRootType: PopToRootType.Suspended });
    await open(needsPaste ? server.pageUrl : authorizeUrl);

    const code = await server.code;
    // Asked again, because the forward may have been replaced while the browser was open.
    const { tokenEndpoint } = await discoverEndpoints(instance, settings);
    const tokens = await exchangeCode(
      {
        endpoints: { tokenEndpoint },
        clientId: settings.clientId,
        redirectUri: server.redirectUri,
        code,
        verifier: pkce.verifier,
      },
      { fetch: globalThis.fetch, now: () => Date.now() },
    );
    return sessionFromTokens(tokens, settings.issuer, settings.clientId, serverKey(instance));
  } finally {
    server.close();
  }
}
