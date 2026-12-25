import { describe, expect, it } from "vitest";
import {
  discoveryIssuer,
  fixedLocalPort,
  moveOrigin,
  reachableEndpoints,
  signInScopes,
} from "../../../src/lib/auth/endpoints";
import type { OidcSettings } from "../../../src/lib/argocd/settings";

const LOCAL = "http://127.0.0.1:50001";
const DEX: OidcSettings = {
  issuer: "https://argocd.example.com/api/dex",
  clientId: "argo-cd-cli",
  usesCliClient: true,
  scopes: ["openid", "groups", "offline_access"],
  pkceEnabled: true,
  providerName: "GitHub",
  dexUrl: "https://argocd.example.com",
};
const EXTERNAL: OidcSettings = { ...DEX, issuer: "https://idp.example.com", dexUrl: undefined };

describe("moveOrigin", () => {
  it("keeps the path and query", () => {
    expect(moveOrigin("https://argocd.example.com/api/dex/auth?a=b%20c", "https://argocd.example.com", LOCAL)).toBe(
      `${LOCAL}/api/dex/auth?a=b%20c`,
    );
  });

  it("leaves another origin alone, a lookalike included", () => {
    for (const address of ["https://github.com/login", "https://argocd.example.com.evil.test/"]) {
      expect(moveOrigin(address, "https://argocd.example.com", LOCAL)).toBe(address);
    }
  });

  it("drops a port the target does not have", () => {
    expect(moveOrigin("http://127.0.0.1:50001/x", LOCAL, "https://argocd.example.com")).toBe(
      "https://argocd.example.com/x",
    );
  });
});

describe("fixedLocalPort", () => {
  it("reads the port of an address on this Mac", () => {
    expect(fixedLocalPort("http://localhost:18080")).toBe(18080);
    expect(fixedLocalPort("http://127.0.0.1:18081")).toBe(18081);
  });

  it("is undefined for anything else", () => {
    for (const url of [
      undefined,
      "",
      "nonsense",
      "https://argocd.example.com:8443",
      "http://localhost.example.com:1",
    ]) {
      expect(fixedLocalPort(url)).toBeUndefined();
    }
  });
});

describe("the bundled Dex", () => {
  const endpoints = {
    issuer: DEX.issuer,
    authorizationEndpoint: `${DEX.issuer}/auth`,
    tokenEndpoint: `${DEX.issuer}/token`,
    revocationEndpoint: undefined,
  };

  it("is read and exchanged with where the extension reaches the server", () => {
    expect(discoveryIssuer(DEX, LOCAL)).toBe(`${LOCAL}/api/dex`);
    expect(reachableEndpoints(endpoints, DEX, LOCAL)).toEqual({
      ...endpoints,
      tokenEndpoint: `${LOCAL}/api/dex/token`,
    });
  });

  it("does not affect a provider of its own, which the forward does not lead to", () => {
    expect(discoveryIssuer(EXTERNAL, LOCAL)).toBe("https://idp.example.com");
    expect(reachableEndpoints(endpoints, EXTERNAL, LOCAL)).toEqual(endpoints);
  });
});

describe("signInScopes", () => {
  it("does not ask Dex for a refresh token, which would end the argocd CLI's session", () => {
    expect(signInScopes(DEX, false)).toEqual(["openid", "groups"]);
  });

  it("asks when told to, and always for any other provider", () => {
    expect(signInScopes(DEX, true)).toEqual(["openid", "groups", "offline_access"]);
    expect(signInScopes(EXTERNAL, false)).toContain("offline_access");
  });

  it("always asks for an identity", () => {
    expect(signInScopes({ ...DEX, scopes: [] }, false)).toEqual(["openid", "profile", "email", "groups"]);
    expect(signInScopes({ ...DEX, scopes: ["groups"] }, false)).toEqual(["openid", "groups"]);
  });
});
