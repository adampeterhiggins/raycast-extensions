/**
 * The local web server a browser sign-in comes back to.
 *
 * It listens for one sign-in only and answers the callback that carries that sign-in's `state`.
 * When the browser cannot load the server's own callback address it also serves a page that
 * explains what to do and takes the address by paste.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { OidcError, escapeHtml, parseCallback } from "./oidc";
import { replayCallback } from "./replay";

export const CALLBACK_PATH = "/auth/callback";
const REPLAY_PATH = "/replay";
const MAX_BODY_BYTES = 32_768;

export interface PasteOptions {
  instanceName: string;
  authorizeUrl: string;
  serverUrl: string;
  baseUrl: string;
  fetch: typeof globalThis.fetch;
}

export interface SignInServerOptions {
  port: number;
  state: string;
  timeoutMs: number;
}

export interface SignInServer {
  /** The address of the page that takes the pasted address. */
  pageUrl: string;
  redirectUri: string;
  /** Turns on the page. Set after listening, because the sign-in address needs `redirectUri`. */
  acceptPaste(options: PasteOptions): void;
  /** Resolves with the authorization code. */
  code: Promise<string>;
  close(): void;
}

function page(body: string, autoClose = false): string {
  // A browser lets a script close a tab only when the tab has a single history entry, which is
  // the case when the identity provider redirected straight back (a session still open there).
  const script = autoClose ? "<script>setTimeout(function(){window.close()},500)</script>" : "";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>My Argo CD</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 -apple-system,sans-serif;max-width:38rem;margin:3rem auto;padding:0 1.5rem}
li{margin:.75rem 0}input{font:inherit;width:100%;box-sizing:border-box;padding:.5rem;margin:.5rem 0}
button{font:inherit;padding:.5rem 1rem}.error{color:#c0392b}</style><body>${body}${script}</body></html>`;
}

function pastePage(options: PasteOptions, error?: string): string {
  const name = escapeHtml(options.instanceName);
  return page(`<h1>Sign in to ${name}</h1>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<p>${name} is not on the internet, so the sign-in ends on a page your browser can't open. That is expected.</p>
<ol><li><a href="${escapeHtml(options.authorizeUrl)}" target="_blank" rel="noreferrer">Sign in in a new tab</a></li>
<li>When that tab says the page can't be reached, copy its whole address.</li>
<li><form method="post" action="${REPLAY_PATH}"><label for="address">Paste the address here:</label>
<input id="address" name="address" autocomplete="off" spellcheck="false" required autofocus>
<button>Finish signing in</button></form></li></ol>`);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > MAX_BODY_BYTES) {
        reject(new Error("too large"));
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

export function startSignInServer(options: SignInServerOptions): Promise<SignInServer> {
  let paste: PasteOptions | undefined;
  let origin = "";
  let settle: { resolve: (code: string) => void; reject: (error: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  // The caller may still be opening the browser when this fails, and awaits it only after that.
  code.catch(() => undefined);

  function send(response: ServerResponse, status: number, html: string): void {
    response.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // Not no-referrer, which would blank the Origin header that the paste form is checked by.
      "Referrer-Policy": "same-origin",
    });
    response.end(html);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", origin);
    // Refuses a page elsewhere that has pointed its own hostname at this Mac.
    if (request.headers.host !== new URL(origin).host) {
      response.writeHead(403).end();
      return;
    }

    if (request.method === "GET" && url.pathname === CALLBACK_PATH) {
      // Anything without this sign-in's state did not come from it, so it must not end it either.
      if (url.searchParams.get("state") !== options.state) {
        send(response, 400, page("<p>This is not the sign-in that is waiting. Start it again from Raycast.</p>"));
        return;
      }
      try {
        const callback = parseCallback(url.toString());
        send(response, 200, page("<p>Signed in. You can close this tab and go back to Raycast.</p>", true));
        settle.resolve(callback.code);
      } catch (error) {
        const { message } = error as Error;
        send(response, 400, page(`<p class="error">The sign-in did not complete: ${escapeHtml(message)}</p>`));
        settle.reject(error as Error);
      }
      return;
    }

    if (paste && request.method === "GET" && url.pathname === "/") {
      send(response, 200, pastePage(paste));
      return;
    }

    if (paste && request.method === "POST" && url.pathname === REPLAY_PATH) {
      if (request.headers.origin !== origin) {
        response.writeHead(403).end();
        return;
      }
      try {
        const address = new URLSearchParams(await readBody(request)).get("address") ?? "";
        const location = await replayCallback({ ...paste, address, redirectUri: `${origin}${CALLBACK_PATH}` });
        response.writeHead(303, { Location: location, "Cache-Control": "no-store" }).end();
      } catch (error) {
        send(response, 400, pastePage(paste, (error as Error).message));
      }
      return;
    }

    response.writeHead(404).end();
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  });

  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new OidcError(
              `Port ${options.port} is already in use, so the sign-in has nowhere to come back to. Close whatever is listening on it, an argocd login in another window for instance, and try again.`,
              "port_in_use",
            )
          : error,
      );
    });

    // 127.0.0.1 rather than every interface: the only client that should ever reach this is a
    // browser on this Mac.
    server.listen(options.port, "127.0.0.1", () => {
      // `localhost` rather than the address, because that is how Dex registers the callback.
      origin = `http://localhost:${(server.address() as AddressInfo).port}`;
      const timer = setTimeout(() => {
        settle.reject(
          new OidcError("The sign-in was not completed in time. Run it again and finish it in the browser.", "timeout"),
        );
      }, options.timeoutMs);

      resolve({
        pageUrl: `${origin}/`,
        redirectUri: `${origin}${CALLBACK_PATH}`,
        acceptPaste: (value) => (paste = value),
        code,
        close() {
          clearTimeout(timer);
          server.close();
          settle.reject(new OidcError("The sign-in was cancelled.", "cancelled"));
        },
      });
    });
  });
}
