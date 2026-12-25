/**
 * The resource tree: everything an application owns, including what its own resources created.
 *
 * `status.resources` stops at what is in git, so a Deployment is there but its pods are not. The
 * resource-tree endpoint has both, linked by parent. This turns that into the rows a list can
 * show: a parent, then its children under it.
 */

import { parseHealth, isAttentionWorthy, type HealthStatus } from "../model/status";
import { asArray, asDict, asString, asStringArray, dig } from "./json";
import type { ResourceRef, ResourceStatus } from "./types";

export interface ResourceNode extends ResourceRef {
  uid: string | undefined;
  parentUids: string[];
  health: HealthStatus | undefined;
  healthMessage: string | undefined;
  createdAt: string | undefined;
  images: string[];
  /** What Argo CD prints next to a resource: a pod's status, a ReplicaSet's revision. */
  info: Record<string, string>;
  urls: string[];
  /** The application's own record of it. Absent for something another resource created. */
  managed: ResourceStatus | undefined;
}

export interface TreeRow {
  node: ResourceNode;
  depth: number;
  parent: ResourceNode | undefined;
}

export interface TreeSection {
  title: string;
  rows: TreeRow[];
}

export function refKey(ref: Pick<ResourceRef, "group" | "kind" | "namespace" | "name">): string {
  return [ref.group, ref.kind, ref.namespace, ref.name].join("/");
}

function projectNode(raw: unknown): ResourceNode | undefined {
  const node = asDict(raw);
  const kind = asString(node?.kind);
  const name = asString(node?.name);
  if (!node || !kind || !name) {
    return undefined;
  }
  const info: Record<string, string> = {};
  for (const entry of asArray(node.info)) {
    const key = asString(dig(entry, "name"));
    const value = asString(dig(entry, "value"));
    if (key && value) {
      info[key] = value;
    }
  }
  const health = asString(dig(node, "health", "status"));
  return {
    group: asString(node.group) ?? "",
    version: asString(node.version) ?? "",
    kind,
    namespace: asString(node.namespace) ?? "",
    name,
    uid: asString(node.uid),
    parentUids: asArray(node.parentRefs)
      .map((parent) => asString(dig(parent, "uid")))
      .filter((uid): uid is string => uid !== undefined),
    health: health === undefined ? undefined : parseHealth(health),
    healthMessage: asString(dig(node, "health", "message")),
    createdAt: asString(node.createdAt),
    images: asStringArray(node.images),
    info,
    urls: asStringArray(dig(node, "networkingInfo", "externalURLs")),
    managed: undefined,
  };
}

/**
 * Joins the live tree to the application's own inventory. Something git asks for that isn't in the
 * cluster can be missing from the tree, so it is added from the inventory: it is usually the answer.
 */
export function buildNodes(rawTree: unknown, resources: ResourceStatus[]): ResourceNode[] {
  const managed = new Map(resources.map((resource) => [refKey(resource), resource]));
  const seen = new Set<string>();
  const nodes: ResourceNode[] = [];
  for (const raw of asArray(dig(rawTree, "nodes"))) {
    const node = projectNode(raw);
    if (!node) {
      continue;
    }
    const key = refKey(node);
    seen.add(key);
    const record = managed.get(key);
    nodes.push({ ...node, managed: record, health: node.health ?? record?.health });
  }
  for (const resource of resources) {
    if (seen.has(refKey(resource)) || !resource.name) {
      continue;
    }
    nodes.push({
      group: resource.group,
      version: resource.version,
      kind: resource.kind,
      namespace: resource.namespace,
      name: resource.name,
      uid: undefined,
      parentUids: [],
      health: resource.health,
      healthMessage: undefined,
      createdAt: undefined,
      images: [],
      info: {},
      urls: [],
      managed: resource,
    });
  }
  return nodes;
}

export function nodeNeedsAttention(node: ResourceNode): boolean {
  return (
    node.managed?.requiresPruning === true ||
    isAttentionWorthy(node.health ?? "Unknown", node.managed?.status || "Unknown")
  );
}

/** Kinds Kubernetes makes for its own bookkeeping, that nobody opens an application to see. */
const BOOKKEEPING = new Set(["ControllerRevision", "Endpoints", "EndpointSlice"]);

/**
 * True for what the default view leaves out: bookkeeping, and the ReplicaSets a Deployment keeps
 * for rolling back, which hold no pods. Never something in git, and never something unhealthy.
 */
function isBackground(node: ResourceNode, hasChildren: boolean): boolean {
  if (node.managed || nodeNeedsAttention(node)) {
    return false;
  }
  return BOOKKEEPING.has(node.kind) || (node.kind === "ReplicaSet" && node.parentUids.length > 0 && !hasChildren);
}

const SECTIONS: readonly (readonly [title: string, kinds: readonly string[]])[] = [
  ["Applications", ["Application", "ApplicationSet"]],
  [
    "Workloads",
    [
      "Deployment",
      "StatefulSet",
      "DaemonSet",
      "Rollout",
      "CronJob",
      "Job",
      "ReplicaSet",
      "Pod",
      "HorizontalPodAutoscaler",
      "ScaledObject",
      "ScaledJob",
      "PodDisruptionBudget",
    ],
  ],
  [
    "Networking",
    ["Ingress", "HTTPRoute", "GRPCRoute", "Gateway", "VirtualService", "Service", "Endpoints", "EndpointSlice"],
  ],
  ["Configuration", ["ConfigMap", "Secret", "ExternalSecret", "SealedSecret", "SecretStore"]],
  ["Storage", ["PersistentVolumeClaim", "PersistentVolume", "StorageClass"]],
  ["Access", ["ServiceAccount", "Role", "RoleBinding", "ClusterRole", "ClusterRoleBinding"]],
];
const OTHER = "Other";

export function sectionOf(kind: string): string {
  return SECTIONS.find(([, kinds]) => kinds.includes(kind))?.[0] ?? OTHER;
}

function kindOrder(kind: string): number {
  const index = SECTIONS.flatMap(([, kinds]) => kinds).indexOf(kind);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function byKindThenName(a: ResourceNode, b: ResourceNode): number {
  return kindOrder(a.kind) - kindOrder(b.kind) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
}

/** Newest first, so the ReplicaSet and pods of the current rollout lead. */
function byAge(a: ResourceNode, b: ResourceNode): number {
  return a.kind.localeCompare(b.kind) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || byKindThenName(a, b);
}

export interface Tree {
  sections: TreeSection[];
  /** How many resources the default view leaves out. */
  hidden: number;
}

export function buildTree(nodes: ResourceNode[], showAll = false): Tree {
  const byUid = new Map(nodes.filter((node) => node.uid).map((node) => [node.uid as string, node]));
  const children = new Map<string, ResourceNode[]>();
  const roots: ResourceNode[] = [];
  for (const node of nodes) {
    const parent = node.parentUids.map((uid) => byUid.get(uid)).find((found) => found !== undefined && found !== node);
    if (parent?.uid) {
      children.set(parent.uid, [...(children.get(parent.uid) ?? []), node]);
    } else {
      roots.push(node);
    }
  }

  const placed = new Set<ResourceNode>();
  let hidden = 0;

  function walk(node: ResourceNode, depth: number, parent: ResourceNode | undefined, out: TreeRow[]): void {
    if (placed.has(node)) {
      return;
    }
    placed.add(node);
    const own = (node.uid ? children.get(node.uid) : undefined) ?? [];
    if (!showAll && isBackground(node, own.length > 0)) {
      hidden += 1;
      return;
    }
    out.push({ node, depth, parent });
    for (const child of [...own].sort(byAge)) {
      walk(child, depth + 1, node, out);
    }
  }

  const rows = new Map<string, TreeRow[]>();
  const place = (node: ResourceNode) => {
    const title = sectionOf(node.kind);
    const out = rows.get(title) ?? [];
    walk(node, 0, undefined, out);
    rows.set(title, out);
  };
  [...roots].sort(byKindThenName).forEach(place);
  // Owners that point at each other would leave a loop with no root. Show it rather than lose it.
  nodes.filter((node) => !placed.has(node) && !hasPlacedAncestor(node, byUid, placed)).forEach(place);

  const sections = [...SECTIONS.map(([title]) => title), OTHER]
    .map((title) => ({ title, rows: rows.get(title) ?? [] }))
    .filter((section) => section.rows.length > 0);
  return { sections, hidden };
}

function hasPlacedAncestor(
  node: ResourceNode,
  byUid: ReadonlyMap<string, ResourceNode>,
  placed: ReadonlySet<ResourceNode>,
): boolean {
  return node.parentUids.some((uid) => {
    const parent = byUid.get(uid);
    return parent !== undefined && placed.has(parent);
  });
}

/** What the filter menu offers: a state, or one kind. */
export type ResourceFilter = "all" | "attention" | "outofsync" | "degraded" | "progressing" | `kind:${string}`;

function passes(node: ResourceNode, filter: ResourceFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "attention":
      return nodeNeedsAttention(node);
    case "outofsync":
      return node.managed?.status === "OutOfSync";
    case "degraded":
      return node.health === "Degraded";
    case "progressing":
      return node.health === "Progressing";
    default:
      return node.kind === filter.slice("kind:".length);
  }
}

function matches(node: ResourceNode, terms: string[]): boolean {
  const text = [
    node.name,
    node.kind,
    node.namespace,
    node.health,
    node.managed?.status,
    ...node.images,
    ...Object.values(node.info),
  ]
    .join(" ")
    .toLowerCase();
  return terms.every((term) => text.includes(term));
}

/**
 * The matches as a flat list, each with its parent, because a match three levels down means little
 * without knowing what it belongs to. A filter searches everything, hidden resources included.
 */
export function findResources(nodes: ResourceNode[], filter: ResourceFilter, query: string): TreeRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const byUid = new Map(nodes.filter((node) => node.uid).map((node) => [node.uid as string, node]));
  return nodes
    .filter((node) => passes(node, filter) && matches(node, terms))
    .sort(
      (a, b) =>
        Number(nodeNeedsAttention(b)) - Number(nodeNeedsAttention(a)) ||
        kindOrder(a.kind) - kindOrder(b.kind) ||
        byAge(a, b),
    )
    .map((node) => ({
      node,
      depth: 0,
      parent: node.parentUids.map((uid) => byUid.get(uid)).find((parent) => parent !== undefined),
    }));
}

/** The kinds present, most useful first, with how many of each. */
export function countKinds(nodes: ResourceNode[]): { kind: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
  }
  return [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || a.kind.localeCompare(b.kind));
}

const LOGGABLE = new Set(["Pod", "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "Rollout"]);

export function hasLogs(node: Pick<ResourceRef, "kind">): boolean {
  return LOGGABLE.has(node.kind);
}

/** The kinds Argo CD has a built-in restart for. */
export function canRestart(node: Pick<ResourceRef, "kind" | "group">): boolean {
  return (
    (node.group === "apps" && ["Deployment", "StatefulSet", "DaemonSet"].includes(node.kind)) ||
    (node.group === "argoproj.io" && node.kind === "Rollout")
  );
}
