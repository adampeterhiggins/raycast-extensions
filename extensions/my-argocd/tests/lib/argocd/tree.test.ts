import { describe, expect, it } from "vitest";
import {
  buildNodes,
  buildOverview,
  canRestart,
  countKinds,
  findResources,
  pluralKind,
} from "../../../src/lib/argocd/tree";
import type { ResourceStatus } from "../../../src/lib/argocd/types";

const raw = (kind: string, name: string, parent?: string, more: object = {}) => ({
  kind,
  name,
  uid: name,
  namespace: "shop",
  parentRefs: parent ? [{ uid: parent }] : undefined,
  ...more,
});

function managed(kind: string, name: string, more: Partial<ResourceStatus> = {}): ResourceStatus {
  return {
    group: "",
    version: "v1",
    kind,
    namespace: "shop",
    name,
    status: "Synced",
    health: undefined,
    hook: false,
    requiresPruning: false,
    ...more,
  } as ResourceStatus;
}

const TREE = {
  nodes: [
    raw("Service", "web"),
    raw("EndpointSlice", "web-slice", "web"),
    raw("Deployment", "api"),
    raw("ReplicaSet", "api-old", "api", { createdAt: "2026-01-01T00:00:00Z" }),
    raw("ReplicaSet", "api-new", "api", { createdAt: "2026-01-02T00:00:00Z" }),
    raw("Pod", "api-new-1", "api-new", { images: ["example/api:2"] }),
  ],
};

describe("buildOverview", () => {
  const pod = (name: string, status: string, containers: string, owner = "api-new", health = "Healthy") =>
    raw("Pod", name, owner, {
      health: { status: health },
      info: [
        { name: "Status Reason", value: status },
        { name: "Containers", value: containers },
      ],
    });

  it("gives a Deployment one line, with its pods counted and the ReplicaSets left out", () => {
    const { attention, sections } = buildOverview(
      buildNodes({ nodes: [...TREE.nodes.slice(0, 5), pod("a", "Running", "2/2"), pod("b", "Pending", "0/2")] }, []),
    );
    expect(attention).toEqual([]);
    expect(sections.map(({ title, items }) => [title, items.map(({ node }) => node.name)])).toEqual([
      ["Deployments", ["api"]],
      ["Services", ["web"]],
    ]);
    expect(sections[0]?.items[0]).toMatchObject({
      pods: { ready: 1, total: 2 },
      updatedAt: "2026-01-02T00:00:00Z",
      problem: undefined,
    });
    expect(sections[0]?.items[0]?.parts.map(({ kind }) => kind)).toEqual(["Pod", "Pod"]);
    expect(sections[1]?.items[0]?.parts).toEqual([]);
  });

  it("moves what has a problem to the top, once, and says what a pod says", () => {
    const { attention, sections } = buildOverview(
      buildNodes(
        {
          nodes: [
            raw("Deployment", "api", undefined, { health: { status: "Degraded" } }),
            raw("ReplicaSet", "api-new", "api", { health: { status: "Degraded" } }),
            pod("a", "CrashLoopBackOff", "0/1", "api-new", "Degraded"),
          ],
        },
        [],
      ),
    );
    expect(attention.map(({ node, problem }) => [node.name, problem])).toEqual([["api", "CrashLoopBackOff"]]);
    expect(sections).toEqual([]);
  });

  it("forgets a CronJob's old failure once a later run has worked", () => {
    const failed = raw("Job", "old", "nightly", {
      createdAt: "2026-01-01T00:00:00Z",
      health: { status: "Degraded" },
    });
    const worked = raw("Job", "new", "nightly", { createdAt: "2026-01-02T00:00:00Z", health: { status: "Healthy" } });
    const cron = raw("CronJob", "nightly");
    expect(buildOverview(buildNodes({ nodes: [cron, failed, worked] }, [])).attention).toEqual([]);
    expect(buildOverview(buildNodes({ nodes: [cron, failed] }, [])).attention).toHaveLength(1);
  });

  it("shows resources that own each other rather than losing them", () => {
    const nodes = buildNodes({ nodes: [raw("Pod", "a", "b"), raw("Pod", "b", "a")] }, []);
    const [section] = buildOverview(nodes).sections;
    expect(section?.items).toHaveLength(1);
    expect(section?.items[0]?.parts).toHaveLength(1);
  });
});

describe("buildNodes", () => {
  it("joins the application's record, and adds what is in git but not in the cluster", () => {
    const nodes = buildNodes(TREE, [
      managed("Service", "web", { status: "OutOfSync" }),
      managed("ConfigMap", "settings", { status: "OutOfSync", health: "Missing" }),
    ]);
    expect(nodes.find(({ name }) => name === "web")?.managed?.status).toBe("OutOfSync");
    expect(nodes.find(({ name }) => name === "settings")).toMatchObject({ uid: undefined, health: "Missing" });
  });

  it("reads nothing from a response it doesn't recognise", () => {
    expect(buildNodes(undefined, [])).toEqual([]);
    expect(buildNodes({ nodes: [null, "x", { kind: "Pod" }] }, [])).toEqual([]);
  });
});

describe("findResources", () => {
  const nodes = buildNodes(TREE, []);

  it("needs every word, looks in images too, and names the Deployment a pod belongs to", () => {
    const [match, ...others] = findResources(nodes, "all", "pod api:2");
    expect(match?.node.name).toBe("api-new-1");
    expect(match?.parent?.name).toBe("api");
    expect(others).toEqual([]);
  });

  it("leaves out the kinds in between until they are asked for", () => {
    expect(findResources(nodes, "all", "api").map(({ node }) => node.kind)).toEqual(["Deployment", "Pod"]);
    expect(findResources(nodes, "kind:ReplicaSet", "")).toHaveLength(2);
  });
});

it("lists the kinds present, workloads first", () => {
  expect(countKinds(buildNodes(TREE, [])).map(({ kind, count }) => `${kind} ${count}`)).toEqual([
    "Deployment 1",
    "ReplicaSet 2",
    "Pod 1",
    "Service 1",
    "EndpointSlice 1",
  ]);
});

it("doesn't offer to restart another project's Deployment", () => {
  expect(canRestart({ group: "example.com", kind: "Deployment" })).toBe(false);
  expect(canRestart({ group: "apps", kind: "Deployment" })).toBe(true);
});

it("names several of a kind", () => {
  expect(["Service", "Ingress", "NetworkPolicy", "Gateway", "Endpoints"].map(pluralKind)).toEqual([
    "Services",
    "Ingresses",
    "NetworkPolicies",
    "Gateways",
    "Endpoints",
  ]);
});
