import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startSignInServer, type SignInServer } from "../../../src/lib/auth/signInServer";

const SERVER_URL = "https://argocd.example.com";
const BASE_URL = "http://127.0.0.1:50001";
const STATE = "the-state";

let running: SignInServer | undefined;

async function start(timeoutMs = 5_000): Promise<SignInServer> {
  running = await startSignInServer({ port: 0, state: STATE, timeoutMs });
  return running;
}

function acceptPaste(server: SignInServer, dex: typeof globalThis.fetch): void {
  server.acceptPaste({
    instanceName: "<Prod>",
    authorizeUrl: `${BASE_URL}/api/dex/auth?state=${STATE}&x="`,
    serverUrl: SERVER_URL,
    baseUrl: BASE_URL,
    fetch: dex,
  });
}

/** Dex as it answers a callback: to its approval path first, then to the extension. */
function dexThatFinishesAt(landing: string) {
  return vi.fn(async (input: string | URL) => {
    const { pathname } = new URL(String(input));
    const location = pathname === "/api/dex/callback" ? "/api/dex/approval?req=1&hmac=2" : landing;
    return new Response(null, { status: 303, headers: { Location: location } });
  });
}

function paste(server: SignInServer, address: string, headers: Record<string, string> = {}): Promise<Response> {
  const origin = new URL(server.pageUrl).origin;
  return fetch(`${origin}/replay`, {
    method: "POST",
    headers: { Origin: origin, ...headers },
    body: new URLSearchParams({ address }),
    redirect: "manual",
  });
}

/** fetch sets Host itself, so this goes lower. */
function statusWithHost(url: string, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    request(url, { headers: { Host: host } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    })
      .on("error", reject)
      .end();
  });
}

afterEach(() => running?.close());

describe("a sign-in that comes back by itself", () => {
  it("yields the code", async () => {
    const server = await start();
    const response = await fetch(`${server.redirectUri}?code=the-code&state=${STATE}`);
    expect(response.status).toBe(200);
    await expect(server.code).resolves.toBe("the-code");
  });

  it("is not ended by a callback from some other sign-in", async () => {
    const server = await start();
    const stray = await fetch(`${server.redirectUri}?error=access_denied&state=another`);
    expect(stray.status).toBe(400);
    await fetch(`${server.redirectUri}?code=the-code&state=${STATE}`);
    await expect(server.code).resolves.toBe("the-code");
  });

  it("reports the provider's refusal", async () => {
    const server = await start();
    await fetch(`${server.redirectUri}?error=access_denied&error_description=not+a+member&state=${STATE}`);
    await expect(server.code).rejects.toThrowError(/not a member/);
  });

  it("gives up in time", async () => {
    const server = await start(20);
    await expect(server.code).rejects.toThrowError(/not completed in time/);
  });

  it("serves no paste page unless one is needed", async () => {
    const server = await start();
    expect((await fetch(server.pageUrl)).status).toBe(404);
    expect((await paste(server, "x")).status).toBe(404);
  });

  it("refuses a request made under another hostname", async () => {
    const server = await start();
    expect(await statusWithHost(`${server.redirectUri}?code=x&state=${STATE}`, "evil.example.com")).toBe(403);
  });
});

describe("a sign-in whose callback the browser can't open", () => {
  it("is finished by the pasted address, through the port forward", async () => {
    const server = await start();
    const dex = dexThatFinishesAt(`${server.redirectUri}?code=the-code&state=${STATE}`);
    acceptPaste(server, dex as unknown as typeof fetch);

    const response = await paste(server, ` ${SERVER_URL}/api/dex/callback?code=provider&state=dex-state `);
    expect(response.status).toBe(303);
    expect(dex.mock.calls.map(([url]) => String(url))).toEqual([
      `${BASE_URL}/api/dex/callback?code=provider&state=dex-state`,
      `${BASE_URL}/api/dex/approval?req=1&hmac=2`,
    ]);

    await fetch(response.headers.get("location")!);
    await expect(server.code).resolves.toBe("the-code");
  });

  it("explains itself, with everything on the page escaped", async () => {
    const server = await start();
    acceptPaste(server, vi.fn() as unknown as typeof fetch);
    const html = await (await fetch(server.pageUrl)).text();
    expect(html).toContain("&lt;Prod&gt;");
    expect(html).toContain("&amp;x=&quot;");
    expect(html).not.toContain("<Prod>");
  });

  it.each([
    "not an address",
    "https://evil.example.com/api/dex/callback?code=a&state=b",
    `${SERVER_URL}/api/v1/applications?state=b`,
    `${SERVER_URL}/api/dex/callback`,
  ])("refuses %s without sending it anywhere, and can be tried again", async (address) => {
    const server = await start();
    const dex = vi.fn();
    acceptPaste(server, dex as unknown as typeof fetch);
    const response = await paste(server, address);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("not the address the sign-in ends on");
    expect(dex).not.toHaveBeenCalled();
  });

  it("does not follow Dex off the port forward", async () => {
    const server = await start();
    const dex = dexThatFinishesAt("https://evil.example.com/");
    acceptPaste(server, dex as unknown as typeof fetch);
    const response = await paste(server, `${SERVER_URL}/api/dex/callback?code=a&state=b`);
    expect(response.status).toBe(400);
    expect(dex).toHaveBeenCalledTimes(2);
  });

  it("takes the form only from its own page", async () => {
    const server = await start();
    const dex = vi.fn();
    acceptPaste(server, dex as unknown as typeof fetch);
    const address = `${SERVER_URL}/api/dex/callback?code=a&state=b`;
    expect((await paste(server, address, { Origin: "https://evil.example.com" })).status).toBe(403);
    expect(dex).not.toHaveBeenCalled();
  });
});

it("says so when the port is taken", async () => {
  const first = await start();
  const port = Number(new URL(first.pageUrl).port);
  await expect(startSignInServer({ port, state: STATE, timeoutMs: 1_000 })).rejects.toThrowError(/already in use/);
});
