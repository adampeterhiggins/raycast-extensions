import { describe, expect, it } from "vitest";
import { buildNodes, buildTree, canRestart, countKinds, findResources, sectionOf } from "../../../src/lib/argocd/tree";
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

const outline = (nodes: ReturnType<typeof buildNodes>, showAll = false) =>
  buildTree(nodes, showAll).sections.map(({ title, rows }) => [
    title,
    rows.map(({ node, depth }) => [depth, node.name]),
  ]);

describe("buildTree", () => {
  it("nests what a resource created, and leaves out old ReplicaSets and bookkeeping", () => {
    const nodes = buildNodes(TREE, []);
    expect(outline(nodes)).toEqual([
      [
        "Workloads",
        [
          [0, "api"],
          [1, "api-new"],
          [2, "api-new-1"],
        ],
      ],
      ["Networking", [[0, "web"]]],
    ]);
    expect(buildTree(nodes).hidden).toBe(2);
    expect(buildTree(nodes, true).hidden).toBe(0);
  });

  it("never hides something unhealthy", () => {
    const nodes = buildNodes(
      { nodes: [raw("Deployment", "api"), raw("ReplicaSet", "api-old", "api", { health: { status: "Degraded" } })] },
      [],
    );
    expect(buildTree(nodes).hidden).toBe(0);
  });

  it("shows resources that own each other rather than losing them", () => {
    const nodes = buildNodes({ nodes: [raw("Pod", "a", "b"), raw("Pod", "b", "a")] }, []);
    expect(buildTree(nodes).sections[0]?.rows).toHaveLength(2);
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

  it("needs every word, looks in images too, and keeps the parent", () => {
    const [match, ...others] = findResources(nodes, "all", "pod api:2");
    expect(match?.node.name).toBe("api-new-1");
    expect(match?.parent?.name).toBe("api-new");
    expect(others).toEqual([]);
  });

  it("finds what the tree hides", () => {
    expect(findResources(nodes, "kind:EndpointSlice", "")).toHaveLength(1);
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

it("puts a kind it has never heard of under Other, and doesn't offer to restart it", () => {
  expect(sectionOf("Widget")).toBe("Other");
  expect(canRestart({ group: "example.com", kind: "Deployment" })).toBe(false);
  expect(canRestart({ group: "apps", kind: "Deployment" })).toBe(true);
});
