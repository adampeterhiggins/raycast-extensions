import { describe, expect, it, vi } from "vitest";
import { AuthError, createTokenProvider, type TokenProviderDeps } from "../../../src/lib/auth/provider";
import type { ArgoInstance } from "../../../src/lib/config/instances";

const SECRET = "the-bearer-value";

function instance(overrides: Partial<ArgoInstance> = {}): ArgoInstance {
  return {
    id: "i1",
    name: "dev",
    baseUrl: "https://argocd.example.com",
    env: "dev",
    authMode: "sso",
    allowWrite: false,
    enabled: true,
    ...overrides,
  };
}

function deps(overrides: Partial<TokenProviderDeps> = {}): TokenProviderDeps {
  return {
    readStoredToken: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("single sign-on mode", () => {
  it("returns the session's token and never reads the stored one", async () => {
    const d = deps({ readSsoToken: vi.fn().mockResolvedValue(SECRET) });
    await expect(createTokenProvider(d)(instance())).resolves.toBe(SECRET);
    expect(d.readStoredToken).not.toHaveBeenCalled();
  });
});

describe("token auth mode", () => {
  it("returns the stored token and never touches the session", async () => {
    const d = deps({ readStoredToken: vi.fn().mockResolvedValue(SECRET), readSsoToken: vi.fn() });
    await expect(createTokenProvider(d)(instance({ authMode: "token" }))).resolves.toBe(SECRET);
    expect(d.readSsoToken).not.toHaveBeenCalled();
  });

  it("throws when the store holds nothing", async () => {
    const provider = createTokenProvider(deps());
    await expect(provider(instance({ authMode: "token" }))).rejects.toThrowError(/Manage Instances/);
  });

  it("carries the instance id and the host on the error", async () => {
    const provider = createTokenProvider(deps());
    const rejection = provider(instance({ authMode: "token" }));
    await expect(rejection).rejects.toThrowError(AuthError);
    await expect(rejection).rejects.toMatchObject({ instanceId: "i1", host: "argocd.example.com" });
  });
});
