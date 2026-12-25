/** A small Argo CD with one application, which records what it was asked to change. */

import { vi } from "vitest";
import type { ArgoInstance } from "../../src/lib/config/instances";
import { outside } from "./raycast";

export const INSTANCE: ArgoInstance = {
  id: "one",
  name: "Example",
  baseUrl: "https://argocd.example.com",
  env: "dev",
  authMode: "token",
  allowWrite: true,
  enabled: true,
};

export interface Change {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

const SHA = "a".repeat(40);
const OLD_SHA = "b".repeat(40);

const application = (name: string, health: string, sync: string, project = "web", automated = true) => ({
  metadata: { name, namespace: "argocd", uid: name },
  spec: {
    project,
    source: { repoURL: "https://github.com/example/deploy.git", path: name, targetRevision: "main" },
    destination: { server: "https://kubernetes.default.svc", namespace: "shop" },
    ...(automated ? { syncPolicy: { automated: { prune: true } } } : {}),
  },
  status: {
    health: { status: health },
    sync: { status: sync, revision: SHA },
    operationState: { phase: "Succeeded", startedAt: "2026-01-02T10:00:00Z", finishedAt: "2026-01-02T10:01:00Z" },
    history: [
      { id: 4, revision: OLD_SHA, deployedAt: "2026-01-01T10:00:00Z", initiatedBy: { username: "sam" } },
      { id: 5, revision: SHA, deployedAt: "2026-01-02T10:00:00Z", initiatedBy: { automated: true } },
    ],
    resources: [
      {
        group: "apps",
        version: "v1",
        kind: "Deployment",
        namespace: "shop",
        name: "api",
        status: "OutOfSync",
        health: { status: "Degraded" },
      },
      { version: "v1", kind: "Service", namespace: "shop", name: "api", status: "Synced" },
    ],
  },
});

const node = (kind: string, name: string, uid: string, parent?: { uid: string; kind: string; name: string }) => ({
  kind,
  name,
  uid,
  version: "v1",
  namespace: "shop",
  createdAt: "2026-01-02T10:00:00Z",
  ...(["Deployment", "ReplicaSet"].includes(kind) ? { group: "apps" } : {}),
  ...(parent ? { parentRefs: [{ ...parent, namespace: "shop" }] } : {}),
});

const DEPLOYMENT = { uid: "d", kind: "Deployment", name: "api", group: "apps" };
const REPLICA_SET = { uid: "r", kind: "ReplicaSet", name: "api-7c9", group: "apps" };

const TREE = {
  nodes: [
    { ...node("Deployment", "api", "d"), health: { status: "Degraded" } },
    { ...node("ReplicaSet", "api-7c9", "r", DEPLOYMENT), info: [{ name: "Revision", value: "Rev:5" }] },
    {
      ...node("Pod", "api-7c9-x1", "p", REPLICA_SET),
      health: { status: "Degraded", message: "back-off restarting failed container" },
      images: ["example/api:2"],
      info: [
        { name: "Status Reason", value: "CrashLoopBackOff" },
        { name: "Containers", value: "0/1" },
        { name: "Restart Count", value: "7" },
      ],
    },
    node("Service", "api", "s"),
  ],
};

const POD = {
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name: "api-7c9-x1", namespace: "shop" },
  spec: { containers: [{ name: "api", image: "example/api:2" }] },
  status: {
    containerStatuses: [
      {
        name: "api",
        ready: false,
        restartCount: 7,
        state: { waiting: { reason: "CrashLoopBackOff" } },
        lastState: { terminated: { reason: "Error", exitCode: 1 } },
      },
    ],
  },
};

const LOGS = [
  ["2026-01-02T10:00:01Z", '{"level":"info","msg":"listening","port":8080}'],
  ["2026-01-02T10:00:02Z", '{"level":"error","msg":"no database"}'],
]
  .map(([time, content]) =>
    JSON.stringify({ result: { content, timeStamp: time, timeStampStr: time, podName: "api-7c9-x1" } }),
  )
  .join("\n");

export const refuseRollback = { on: false };

export function startServer() {
  refuseRollback.on = false;
  const changes: Change[] = [];
  outside.storage.clear();
  outside.storage.set(`secret/v1/${INSTANCE.id}/token`, "not-a-real-token");
  outside.storage.set("instances/v1", JSON.stringify([INSTANCE]));
  outside.toasts.length = 0;
  outside.questions.length = 0;
  outside.answer = true;

  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const path = decodeURIComponent(url.pathname).replace("/api/v1/applications", "");
    const query = Object.fromEntries(url.searchParams);
    if (method !== "GET") {
      changes.push({ method, path, query, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith("/rollback") && refuseRollback.on) {
        return Response.json({ message: "no such deployment" }, { status: 400 });
      }
      return Response.json(method === "PATCH" ? application("shop-api", "Degraded", "OutOfSync", "web", false) : {});
    }
    switch (path) {
      case "":
        return Response.json({
          items: [
            application("shop-api", "Degraded", "OutOfSync"),
            application("shop-web", "Healthy", "Synced"),
            application("reports", "Healthy", "OutOfSync", "data", false),
          ],
        });
      case "/shop-api":
        return Response.json(application("shop-api", "Degraded", "OutOfSync"));
      case "/shop-api/resource-tree":
        return Response.json(TREE);
      case "/shop-api/resource":
        return Response.json({ manifest: JSON.stringify(POD) });
      case "/shop-api/events":
        return Response.json({
          items: [
            {
              metadata: { uid: "e" },
              type: "Warning",
              reason: "BackOff",
              message: "Back-off restarting failed container",
              count: 9,
              lastTimestamp: "2026-01-02T10:05:00Z",
            },
          ],
        });
      case "/shop-api/logs":
        return new Response(LOGS);
      case "/shop-api/resource/actions":
        return Response.json({ actions: [{ name: "restart" }, { name: "scale", params: [{ name: "replicas" }] }] });
      default:
        return path.includes("/revisions/")
          ? Response.json({ author: "Sam", message: "Fix the API" })
          : Response.json({}, { status: 404 });
    }
  });
  return changes;
}
