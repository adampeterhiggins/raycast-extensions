import { describe, expect, it } from "vitest";
import {
  ValidationError,
  credentialsInvalidatedBy,
  findInstance,
  instanceAddress,
  instanceHost,
  instancesIn,
  normalizeBaseUrl,
  parseInstances,
  removeInstance,
  serverKey,
  serializeInstances,
  upsertInstance,
  validateInstance,
  type ArgoInstance,
  type InstanceDraft,
} from "../../../src/lib/config/instances";
import type { PortForward } from "../../../src/lib/kube/portForward";

const newId = () => "generated-id";
const FORWARD: PortForward = { namespace: "argocd", service: "argocd-server", port: 80, protocol: "http" };

function instance(overrides: Partial<ArgoInstance> = {}): ArgoInstance {
  return {
    id: "i1",
    name: "dev",
    baseUrl: "https://argocd.example.com",
    env: "dev",
    authMode: "sso",
    allowWrite: true,
    enabled: true,
    ...overrides,
  };
}

function draft(overrides: Partial<InstanceDraft> = {}): InstanceDraft {
  return {
    name: "dev",
    baseUrl: "https://argocd.example.com",
    env: "dev",
    authMode: "sso",
    ...overrides,
  };
}

describe("normalizeBaseUrl", () => {
  it("trims whitespace and the trailing slash", () => {
    expect(normalizeBaseUrl(" https://argocd.example.com/ ")).toBe("https://argocd.example.com");
  });

  it("preserves a base path without its trailing slash", () => {
    expect(normalizeBaseUrl("https://gateway.example.com/argocd/")).toBe("https://gateway.example.com/argocd");
  });

  it("prepends https when the scheme is missing", () => {
    expect(normalizeBaseUrl("argocd.example.com")).toBe("https://argocd.example.com");
  });

  it("keeps a non-default port", () => {
    expect(normalizeBaseUrl("https://argocd.example.com:8443")).toBe("https://argocd.example.com:8443");
  });

  it("rejects plaintext http", () => {
    expect(() => normalizeBaseUrl("http://argocd.example.com")).toThrowError(ValidationError);
    try {
      normalizeBaseUrl("http://argocd.example.com");
    } catch (error) {
      expect((error as ValidationError).field).toBe("baseUrl");
    }
  });

  it("rejects a value that is not a URL", () => {
    expect(() => normalizeBaseUrl("not a url")).toThrowError(ValidationError);
    expect(() => normalizeBaseUrl("")).toThrowError(ValidationError);
  });
});

describe("instanceHost", () => {
  it("returns the bare host", () => {
    expect(instanceHost(instance())).toBe("argocd.example.com");
  });

  it("keeps a non-default port", () => {
    expect(instanceHost(instance({ baseUrl: "https://argocd.example.com:8443" }))).toBe("argocd.example.com:8443");
  });
});

describe("validateInstance", () => {
  it("rejects an empty name", () => {
    expect(() => validateInstance(draft({ name: "  " }), [], newId)).toThrowError(/name/i);
  });

  it("rejects a name already used by another instance, ignoring case", () => {
    const existing = [instance({ id: "other", name: "Dev" })];
    expect(() => validateInstance(draft({ name: "dev" }), existing, newId)).toThrowError(ValidationError);
  });

  it("rejects a base URL already used by another instance", () => {
    const existing = [instance({ id: "other", name: "other", baseUrl: "https://argocd.example.com" })];
    expect(() => validateInstance(draft({ name: "dev" }), existing, newId)).toThrowError(ValidationError);
  });

  it("allows editing an instance without renaming it", () => {
    const existing = [instance({ id: "i1", name: "dev" })];
    const result = validateInstance(draft({ id: "i1", name: "dev" }), existing, newId);
    expect(result.id).toBe("i1");
  });

  it("generates an id when the draft has none", () => {
    expect(validateInstance(draft(), [], newId).id).toBe("generated-id");
  });

  it("allows writes everywhere unless told otherwise, production included", () => {
    expect(validateInstance(draft({ env: "prod" }), [], newId).allowWrite).toBe(true);
    expect(validateInstance(draft({ env: "prod", allowWrite: false }), [], newId).allowWrite).toBe(false);
  });

  it("defaults enabled to true", () => {
    expect(validateInstance(draft(), [], newId).enabled).toBe(true);
    expect(validateInstance(draft({ enabled: false }), [], newId).enabled).toBe(false);
  });

  it("normalizes the base URL", () => {
    expect(validateInstance(draft({ baseUrl: "argocd.example.com/" }), [], newId).baseUrl).toBe(
      "https://argocd.example.com",
    );
  });
});

describe("upsertInstance", () => {
  it("appends an unknown instance", () => {
    const result = upsertInstance([instance({ id: "a", name: "a" })], instance({ id: "b", name: "b" }));
    expect(result.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("replaces by id and preserves order", () => {
    const list = [instance({ id: "a", name: "a" }), instance({ id: "b", name: "b" })];
    const result = upsertInstance(list, instance({ id: "a", name: "renamed" }));
    expect(result.map((i) => i.name)).toEqual(["renamed", "b"]);
  });

  it("does not mutate the input", () => {
    const list = [instance({ id: "a", name: "a" })];
    upsertInstance(list, instance({ id: "b", name: "b" }));
    expect(list).toHaveLength(1);
  });
});

describe("findInstance", () => {
  const list = [instance({ id: "a", name: "Dev" }), instance({ id: "b", name: "Prod" })];

  it("follows an instance that was renamed", () => {
    expect(findInstance(list, { instanceId: "b", instanceName: "Production" })?.id).toBe("b");
  });

  it("falls back to the name, for a shortcut made on another Mac", () => {
    expect(findInstance(list, { instanceId: "elsewhere", instanceName: "prod" })?.id).toBe("b");
  });

  it("finds nothing rather than guessing", () => {
    expect(findInstance(list, { instanceId: "x", instanceName: "Canary" })).toBeUndefined();
    expect(findInstance(list, {})).toBeUndefined();
  });
});

describe("instancesIn", () => {
  const list = [
    instance({ id: "a", env: "dev" }),
    instance({ id: "b", env: "prod" }),
    instance({ id: "c", env: "prod", enabled: false }),
    instance({ id: "d", env: "prod" }),
  ];

  it("keeps every searched instance in the environment, and nothing from another", () => {
    expect(instancesIn(list, "prod").map(({ id }) => id)).toEqual(["b", "d"]);
  });

  it("finds nothing rather than falling back to another environment", () => {
    expect(instancesIn(list, "canary")).toEqual([]);
  });
});

describe("removeInstance", () => {
  it("removes by id", () => {
    const list = [instance({ id: "a", name: "a" }), instance({ id: "b", name: "b" })];
    expect(removeInstance(list, "a").map((i) => i.id)).toEqual(["b"]);
  });

  it("is a no-op for an unknown id", () => {
    const list = [instance({ id: "a", name: "a" })];
    expect(removeInstance(list, "zzz")).toEqual(list);
  });
});

describe("parseInstances", () => {
  it("returns an empty list for absent or empty storage", () => {
    expect(parseInstances(undefined)).toEqual([]);
    expect(parseInstances("[]")).toEqual([]);
  });

  it("returns an empty list for malformed JSON", () => {
    expect(parseInstances("{bad json")).toEqual([]);
    expect(parseInstances('{"not":"an array"}')).toEqual([]);
  });

  it("drops structurally invalid entries and keeps the valid ones", () => {
    const raw = JSON.stringify([
      instance({ id: "good", name: "good" }),
      { id: "bad", name: 42 },
      { name: "no-id", baseUrl: "https://argocd.example.com" },
      null,
    ]);
    const result = parseInstances(raw);
    expect(result.map((i) => i.id)).toEqual(["good"]);
  });

  it("repairs missing booleans with safe defaults", () => {
    const raw = JSON.stringify([
      { id: "x", name: "x", baseUrl: "https://argocd.example.com", env: "prod", authMode: "sso" },
    ]);
    const result = parseInstances(raw);
    expect(result[0]).toMatchObject({ allowWrite: false, enabled: true });
  });

  it("keeps writes allowed on a production instance", () => {
    const raw = JSON.stringify([instance({ id: "p", name: "p", env: "prod", allowWrite: true })]);
    expect(parseInstances(raw)[0]?.allowWrite).toBe(true);
  });

  it("drops an instance that used the argocd CLI's session, which this fork does not", () => {
    expect(parseInstances(JSON.stringify([{ ...instance(), authMode: "cli" }]))).toEqual([]);
  });

  it("drops a forwarded instance whose forward is unusable", () => {
    const raw = JSON.stringify([{ ...instance(), connection: "port-forward", portForward: { service: "--all" } }]);
    expect(parseInstances(raw)).toEqual([]);
  });
});

describe("serializeInstances", () => {
  it("round-trips through parseInstances", () => {
    const list = [
      validateInstance(draft({ id: "a", name: "a" }), [], newId),
      validateInstance(
        draft({
          id: "b",
          name: "b",
          env: "canary",
          baseUrl: undefined,
          connection: "port-forward",
          portForward: FORWARD,
          connectorId: "github",
          renewInBackground: true,
        }),
        [],
        newId,
      ),
    ];
    expect(parseInstances(serializeInstances(list))).toEqual(list);
  });
});

describe("loopback is the one place cleartext is allowed", () => {
  it("accepts http on localhost, which is how a port-forwarded ArgoCD is reached", () => {
    expect(normalizeBaseUrl("http://localhost:8080")).toBe("http://localhost:8080");
  });

  it("accepts http on the loopback addresses, v4 and v6", () => {
    expect(normalizeBaseUrl("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
    expect(normalizeBaseUrl("http://[::1]:8080")).toBe("http://[::1]:8080");
  });

  it("still accepts https on localhost", () => {
    expect(normalizeBaseUrl("https://localhost:8080")).toBe("https://localhost:8080");
  });

  it("keeps refusing cleartext everywhere else, which is what protects a real token", () => {
    expect(() => normalizeBaseUrl("http://argocd.example.com")).toThrowError(/must use https/);
  });

  it("is not a substring match, so a lookalike host does not inherit the exemption", () => {
    expect(() => normalizeBaseUrl("http://localhost.example.com")).toThrowError(/must use https/);
    expect(() => normalizeBaseUrl("http://notlocalhost")).toThrowError(/must use https/);
    expect(() => normalizeBaseUrl("http://127.0.0.1.example.com")).toThrowError(/must use https/);
  });

  it("refuses a protocol that is neither http nor https even on loopback", () => {
    expect(() => normalizeBaseUrl("ftp://localhost")).toThrowError(/must use http or https/);
  });
});

describe("an edit can void the stored credential", () => {
  const base: ArgoInstance = {
    id: "i1",
    name: "prod",
    baseUrl: "https://argocd.example.com",
    env: "prod",
    authMode: "sso",
    allowWrite: false,
    enabled: true,
  };

  it("is voided by a new server, since the old provider's token would be sent to it", () => {
    expect(credentialsInvalidatedBy(base, { ...base, baseUrl: "https://other.example.com" })).toBe(true);
  });

  it("is voided by a new auth mode, whose provider reads different storage", () => {
    expect(credentialsInvalidatedBy(base, { ...base, authMode: "token" })).toBe(true);
  });

  it("survives an edit that cannot affect who issued the token", () => {
    expect(credentialsInvalidatedBy(base, { ...base, name: "production" })).toBe(false);
    expect(credentialsInvalidatedBy(base, { ...base, enabled: false })).toBe(false);
    expect(credentialsInvalidatedBy(base, { ...base, allowWrite: true })).toBe(false);
    expect(credentialsInvalidatedBy(base, { ...base, env: "preprod" })).toBe(false);
  });
});

describe("an instance behind a port forward", () => {
  const forwarded = (overrides: Partial<InstanceDraft> = {}) =>
    draft({ baseUrl: undefined, connection: "port-forward", portForward: FORWARD, ...overrides });

  it("needs no address of its own, and goes by its name", () => {
    const result = validateInstance(forwarded(), [], newId);
    expect(result.baseUrl).toBe("");
    expect(instanceHost(result)).toBe("dev");
    expect(instanceAddress(result)).toBe("argocd-server.argocd:80 (port forward)");
  });

  it("needs a usable forward", () => {
    const bad = [undefined, { ...FORWARD, port: 0 }, { ...FORWARD, service: "-n" }, { ...FORWARD, namespace: "a b" }];
    for (const portForward of bad) {
      expect(() => validateInstance(forwarded({ portForward }), [], newId)).toThrowError(/port forward needs/);
    }
  });

  it("can share a service name with another as long as the cluster differs", () => {
    const one = validateInstance(
      forwarded({ name: "one", portForward: { ...FORWARD, context: "one" } }),
      [],
      () => "1",
    );
    const two = forwarded({ name: "two", portForward: { ...FORWARD, context: "two" } });
    expect(validateInstance(two, [one], () => "2").id).toBe("2");
    const same = forwarded({ name: "two", portForward: { ...FORWARD, context: "one" } });
    expect(() => validateInstance(same, [one], () => "2")).toThrowError(/already points at this server/);
  });

  it("loses its credential when it moves to another cluster or to a direct address", () => {
    const base = validateInstance(forwarded(), [], newId);
    expect(credentialsInvalidatedBy(base, { ...base, portForward: { ...FORWARD, context: "two" } })).toBe(true);
    const direct = { ...base, connection: "direct" as const, baseUrl: "https://argocd.example.com" };
    expect(credentialsInvalidatedBy(base, direct)).toBe(true);
    expect(serverKey(direct)).toBe("https://argocd.example.com");
  });
});
