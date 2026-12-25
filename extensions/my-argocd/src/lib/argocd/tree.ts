/**
 * The resource tree: everything an application owns, including what its own resources created.
 *
 * `status.resources` stops at what is in git, so a Deployment is there but its pods are not. The
 * resource-tree endpoint has both, linked by parent. Drawn whole, a Deployment takes a line for
 * itself, its ReplicaSet and each pod, all with nearly the same name. So this sums each one up in
 * one line, and keeps the parts for the screen it opens.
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

export interface Match {
  node: ResourceNode;
  parent: ResourceNode | undefined;
}

/** Something nothing else in the application created, with what became of it. */
export interface ResourceSummary {
  node: ResourceNode;
  /** The pods and jobs under it and so on, newest first, without the ReplicaSets in between. */
  parts: ResourceNode[];
  /** Absent for something that doesn't run pods. */
  pods: { ready: number; total: number } | undefined;
  /** When it last rolled out, or for a CronJob last ran. */
  updatedAt: string | undefined;
  /** The most telling thing wrong with it or any of its parts, in a word or two. */
  problem: string | undefined;
}

export interface SummarySection {
  title: string;
  items: ResourceSummary[];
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

/**
 * Kinds that only stand between others or keep Kubernetes' own books. The kind filter still finds
 * them, and they show anyway when something is wrong with one that nothing else explains.
 */
const SCAFFOLDING = new Set(["ReplicaSet", "ControllerRevision", "Endpoints", "EndpointSlice"]);

/** What people open an application for comes first. A kind that isn't here goes last. */
const KIND_ORDER: readonly string[] = [
  ...["Application", "ApplicationSet"],
  ...["Deployment", "StatefulSet", "DaemonSet", "Rollout", "CronJob", "Job", "ReplicaSet", "Pod"],
  ...["Ingress", "HTTPRoute", "GRPCRoute", "Gateway", "VirtualService", "Service", "Endpoints", "EndpointSlice"],
  ...["HorizontalPodAutoscaler", "ScaledObject", "ScaledJob", "PodDisruptionBudget"],
  ...["ConfigMap", "Secret", "ExternalSecret", "SealedSecret", "SecretStore"],
  ...["PersistentVolumeClaim", "PersistentVolume", "StorageClass"],
  ...["ServiceAccount", "Role", "RoleBinding", "ClusterRole", "ClusterRoleBinding"],
];

export function pluralKind(kind: string): string {
  if (/(s|x|ch|sh)$/.test(kind)) {
    return kind === "Endpoints" ? kind : `${kind}es`;
  }
  return /[^aeiou]y$/.test(kind) ? `${kind.slice(0, -1)}ies` : `${kind}s`;
}

/** Under a heading for each kind, so that no row has to say its own. */
export function groupByKind<T extends { node: ResourceNode }>(items: readonly T[]): { title: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    groups.set(item.node.kind, [...(groups.get(item.node.kind) ?? []), item]);
  }
  return [...groups]
    .sort(([a], [b]) => kindOrder(a) - kindOrder(b) || a.localeCompare(b))
    .map(([kind, group]) => ({ title: pluralKind(kind), items: group }));
}

function kindOrder(kind: string): number {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function byKindThenName(a: ResourceNode, b: ResourceNode): number {
  return kindOrder(a.kind) - kindOrder(b.kind) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
}

/** Newest first, so the ReplicaSet and pods of the current rollout lead. */
function byAge(a: ResourceNode, b: ResourceNode): number {
  return a.kind.localeCompare(b.kind) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || byKindThenName(a, b);
}

/** A finished pod is not a missing one. */
function isFinished(pod: ResourceNode): boolean {
  return pod.info["Status Reason"] === "Completed" || pod.info["Status Reason"] === "Succeeded";
}

function isReady(pod: ResourceNode): boolean {
  const [ready, total] = (pod.info.Containers ?? "").split("/");
  return ready !== undefined && ready !== "0" && ready === total;
}

const RUNS_PODS = new Set(["Deployment", "StatefulSet", "DaemonSet", "Rollout", "ReplicaSet"]);

/** Says what a problem is in the words Kubernetes uses, when it has any. */
export function problemOf(node: ResourceNode): string | undefined {
  if (!nodeNeedsAttention(node)) {
    return undefined;
  }
  if (node.health === "Degraded" || node.health === "Missing") {
    return node.info["Status Reason"] ?? node.health;
  }
  return node.managed?.requiresPruning ? "Not in git" : "Out of sync";
}

function summarize(node: ResourceNode, below: ResourceNode[]): ResourceSummary {
  // A CronJob keeps its last few runs. An old failure isn't news once a later run has finished.
  const [lastRun] = below.filter(({ kind }) => kind === "Job").sort(byAge);
  const current =
    node.kind === "CronJob" && lastRun
      ? below.filter((part) => part === lastRun || part.parentUids.includes(lastRun.uid ?? ""))
      : below;
  const pods = current.filter((part) => part.kind === "Pod" && !isFinished(part));
  const [lastRollout] = below.filter(({ kind }) => kind === "ReplicaSet").sort(byAge);
  // A pod says why. What owns it only says that something is wrong.
  const suspects = [...current].sort((a, b) => Number(b.kind === "Pod") - Number(a.kind === "Pod"));
  return {
    node,
    parts: below.filter((part) => !SCAFFOLDING.has(part.kind)).sort(byAge),
    pods: RUNS_PODS.has(node.kind) ? { ready: pods.filter(isReady).length, total: pods.length } : undefined,
    updatedAt: (node.kind === "CronJob" ? lastRun : lastRollout)?.createdAt,
    problem: suspects.map(problemOf).find((problem) => problem !== undefined) ?? problemOf(node),
  };
}

export interface Overview {
  /** Whatever has a problem. It isn't repeated in its section. */
  attention: ResourceSummary[];
  sections: SummarySection[];
}

export function buildOverview(nodes: ResourceNode[]): Overview {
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
  function collect(node: ResourceNode, out: ResourceNode[]): ResourceNode[] {
    placed.add(node);
    for (const child of (node.uid ? children.get(node.uid) : undefined) ?? []) {
      if (!placed.has(child)) {
        out.push(child);
        collect(child, out);
      }
    }
    return out;
  }

  const summaries = roots.map((root) => summarize(root, collect(root, [])));
  // Owners that point at each other would leave a loop with no root. Show it rather than lose it.
  for (const node of nodes) {
    if (!placed.has(node)) {
      summaries.push(summarize(node, collect(node, [])));
    }
  }

  const shown = summaries
    .filter(({ node, problem }) => problem !== undefined || node.managed !== undefined || !SCAFFOLDING.has(node.kind))
    .sort((a, b) => byKindThenName(a.node, b.node));
  return {
    attention: shown.filter(({ problem }) => problem !== undefined),
    sections: groupByKind(shown.filter(({ problem }) => problem === undefined)),
  };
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
 * The matches as a flat list, each with its parent, because a pod means little without knowing what
 * it belongs to. The kinds in between only turn up when they are asked for by kind.
 */
export function findResources(nodes: ResourceNode[], filter: ResourceFilter, query: string): Match[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const byUid = new Map(nodes.filter((node) => node.uid).map((node) => [node.uid as string, node]));
  return nodes
    .filter(
      (node) =>
        passes(node, filter) &&
        matches(node, terms) &&
        (filter.startsWith("kind:") || !SCAFFOLDING.has(node.kind) || node.managed !== undefined),
    )
    .sort(
      (a, b) =>
        Number(nodeNeedsAttention(b)) - Number(nodeNeedsAttention(a)) ||
        kindOrder(a.kind) - kindOrder(b.kind) ||
        byAge(a, b),
    )
    .map((node) => ({ node, parent: ownerOf(node, byUid) }));
}

/** The first owner worth naming: a pod's Deployment, not the ReplicaSet in between. */
function ownerOf(node: ResourceNode, byUid: ReadonlyMap<string, ResourceNode>): ResourceNode | undefined {
  let owner = node;
  for (let steps = 0; steps < 5; steps++) {
    const next = owner.parentUids.map((uid) => byUid.get(uid)).find((found) => found !== undefined);
    if (!next) {
      break;
    }
    owner = next;
    if (!SCAFFOLDING.has(owner.kind)) {
      break;
    }
  }
  return owner === node ? undefined : owner;
}

export function countMatches(nodes: ResourceNode[], filter: ResourceFilter): number {
  return findResources(nodes, filter, "").length;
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
