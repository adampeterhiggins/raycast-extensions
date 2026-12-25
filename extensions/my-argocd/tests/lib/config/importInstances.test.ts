import { describe, expect, it } from "vitest";
import { applyImport, describeImport } from "../../../src/lib/config/importInstances";
import type { ArgoInstance } from "../../../src/lib/config/instances";

const PORT_FORWARD = {
  kubeconfig: "~/.kube/one",
  context: "one",
  namespace: "argocd",
  service: "argocd-server",
  port: 80,
  protocol: "http",
};

function ids() {
  let next = 0;
  return () => `id-${++next}`;
}

describe("applyImport", () => {
  it("adds instances with their own ids", () => {
    const input = [
      { name: "One", env: "dev", portForward: PORT_FORWARD },
      { name: "Two", env: "prod", baseUrl: "https://argocd.example.com" },
    ];
    const { instances, imported } = applyImport([], input, ids());
    expect(imported).toEqual(instances);
    expect(instances).toMatchObject([
      { id: "id-1", connection: "port-forward", authMode: "sso", allowWrite: true },
      { id: "id-2", connection: "direct", env: "prod", allowWrite: true },
    ]);
  });

  it("updates an instance of the same name, keeping its id and what the link leaves out", () => {
    const first = applyImport([], [{ name: "One", baseUrl: "https://a.example.com", allowWrite: false }], ids());
    const second = applyImport(first.instances, [{ name: "one", portForward: PORT_FORWARD }], ids());
    expect(second.instances).toHaveLength(1);
    expect(second.instances[0]).toMatchObject({
      id: "id-1",
      connection: "port-forward",
      baseUrl: "https://a.example.com",
      allowWrite: false,
    });
  });

  it("is all or nothing", () => {
    const existing: ArgoInstance[] = [];
    const input = [
      { name: "One", portForward: PORT_FORWARD },
      { name: "Two", portForward: { ...PORT_FORWARD, service: "--kubeconfig" } },
    ];
    expect(() => applyImport(existing, input, ids())).toThrowError(/port forward/);
    expect(existing).toEqual([]);
  });

  it("refuses anything that is not a list of named instances with somewhere to go", () => {
    for (const input of [undefined, {}, [], "x", [null], [{}], [{ name: "One" }], [{ name: 1 }]]) {
      expect(() => applyImport([], input, ids())).toThrowError();
    }
    expect(() => applyImport([], [{ name: "One", baseUrl: "http://a.example.com" }], ids())).toThrowError(/https/);
    expect(() => applyImport([], [{ name: "One", baseUrl: "https://a.example.com", env: "moon" }], ids())).toThrowError(
      /environment/,
    );
  });

  it("carries no credential, whatever the link says", () => {
    const { instances } = applyImport([], [{ name: "One", portForward: PORT_FORWARD, token: "x", id: "y" }], ids());
    expect(JSON.stringify(instances)).not.toContain("token");
    expect(instances[0]?.id).toBe("id-1");
  });
});

describe("describeImport", () => {
  it("shows the kubeconfig and context, and what happens to an instance that exists", () => {
    const { instances } = applyImport([], [{ name: "One", portForward: PORT_FORWARD }], ids());
    expect(describeImport([], instances)).toContain("Kubeconfig: ~/.kube/one\nContext: one");

    const same = applyImport(instances, [{ name: "One", portForward: PORT_FORWARD }], ids());
    expect(describeImport(instances, same.imported)).toContain("Updates the instance you have");

    const moved = applyImport(instances, [{ name: "One", portForward: { ...PORT_FORWARD, context: "two" } }], ids());
    expect(describeImport(instances, moved.imported)).toContain("signs it out");
  });

  it("says when kubectl's default kubeconfig is used", () => {
    const { imported } = applyImport([], [{ name: "One", portForward: { ...PORT_FORWARD, kubeconfig: "" } }], ids());
    expect(describeImport([], imported)).toContain("Kubeconfig: the default");
  });
});
