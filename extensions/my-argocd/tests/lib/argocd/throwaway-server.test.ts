/**
 * Runs every read and every change against a real Argo CD, because the shapes the other tests use
 * are only as good as what they were copied from.
 *
 * It syncs, rolls back and deletes, so it is skipped unless it is given a server, and it refuses
 * one that isn't on this machine. It expects a `guestbook` application, from the `guestbook` folder
 * of argoproj/argocd-example-apps, with auto-sync off:
 *
 *   ARGOCD_THROWAWAY_URL=http://127.0.0.1:18199 ARGOCD_THROWAWAY_TOKEN=... npx vitest run throwaway
 */

import { beforeAll, describe, expect, it } from "vitest";
import { ArgoClient } from "../../../src/lib/argocd/client";
import { buildSyncRequest, DEFAULT_SYNC_FORM } from "../../../src/lib/argocd/sync";
import { buildNodes, type ResourceNode } from "../../../src/lib/argocd/tree";
import type { AppDetail, ResourceRef } from "../../../src/lib/argocd/types";
import { containersOf } from "../../../src/lib/argocd/workload";
import { isLoopback, type ArgoInstance } from "../../../src/lib/config/instances";

const url = process.env.ARGOCD_THROWAWAY_URL;
const token = process.env.ARGOCD_THROWAWAY_TOKEN;

const APP = { name: "guestbook", namespace: "argocd" };

describe.skipIf(!url || !token)("a throwaway server", { timeout: 90_000 }, () => {
  let client: ArgoClient;

  beforeAll(() => {
    if (!isLoopback(new URL(url as string).hostname)) {
      throw new Error("This test deletes things, so it only runs against a server on this machine.");
    }
    const instance: ArgoInstance = {
      id: "throwaway",
      name: "Throwaway",
      baseUrl: url as string,
      env: "dev",
      authMode: "token",
      allowWrite: true,
      enabled: true,
    };
    client = new ArgoClient(instance, { fetch: globalThis.fetch, getToken: async () => token as string });
  });

  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = await read();
      if (done(value)) {
        return value;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`Gave up waiting for ${what}.`);
  }

  const read = () => client.getApplication(APP.name, APP.namespace);

  async function settled(what: string): Promise<AppDetail> {
    return until(read, (app) => app.phase === "Succeeded" && app.health === "Healthy", what);
  }

  async function nodes(): Promise<ResourceNode[]> {
    return buildNodes(await client.getResourceTree(APP), (await read()).resources);
  }

  async function find(kind: string): Promise<ResourceNode> {
    const all = await until(nodes, (list) => list.some((node) => node.kind === kind), `a ${kind}`);
    return all.find((node) => node.kind === kind) as ResourceNode;
  }

  it("syncs, and shows the pods its Deployment created", async () => {
    await client.sync(APP.name, APP.namespace, buildSyncRequest(DEFAULT_SYNC_FORM));
    await settled("the first sync");
    const pod = await find("Pod");
    expect(pod.managed).toBeUndefined();
    expect(pod.parentUids).toHaveLength(1);
    expect(pod.info).toHaveProperty("Containers");
    expect((await find("Deployment")).managed?.status).toBe("Synced");
  });

  it("reads manifests, events and logs", async () => {
    const pod = await find("Pod");
    const [container] = containersOf(await client.getLiveManifest(APP, pod));
    expect(container).toMatchObject({ init: false, state: "running", ready: true });
    expect((await client.getEvents(APP, pod)).map((event) => event.reason)).toContain("Started");
    expect((await client.getEvents(APP)).length).toBeGreaterThan(0);

    const service = await find("Service");
    expect(await client.getDesiredManifest(APP, service)).toMatchObject({ kind: "Service" });
    expect(await client.getDesiredManifest(APP, pod)).toBeUndefined();

    const target = { ...pod, container: container?.name, tailLines: 50 };
    const lines = await client.getLogs(APP, target);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0]).toMatchObject({ pod: pod.name, time: expect.stringMatching(/^\d{4}-/) as string });

    const deployment = await find("Deployment");
    expect((await client.getLogs(APP, { ...deployment, tailLines: 50 })).length).toBeGreaterThan(0);
    expect(await client.getLogs(APP, { ...target, filter: "text-that-is-not-there" })).toEqual([]);
  });

  it("says why there are no logs from a container that never restarted", async () => {
    const pod = await find("Pod");
    await expect(client.getLogs(APP, { ...pod, tailLines: 5, previous: true })).rejects.toThrow(/previous/i);
  });

  it("restarts and scales a Deployment", async () => {
    const deployment = await find("Deployment");
    const actions = await client.listActions(APP, deployment);
    expect(actions.map((action) => action.name)).toEqual(expect.arrayContaining(["restart", "scale"]));

    const before = (await find("Pod")).name;
    await client.runAction(APP, deployment, "restart");
    await until(nodes, (all) => !all.some((node) => node.name === before), "the old pod to go");

    const scale = actions.find((action) => action.name === "scale");
    expect(scale?.params).toHaveLength(1);
    await client.runAction(APP, deployment, "scale", { [scale?.params[0] as string]: "2" });
    await until(nodes, (all) => all.filter((node) => node.kind === "Pod").length === 2, "two pods");
  });

  it("syncs one resource on its own", async () => {
    const drifted = await until(
      () => client.getApplication(APP.name, APP.namespace, "normal"),
      (app) => app.sync === "OutOfSync",
      "the scaled Deployment to be out of sync",
    );
    const { group, kind, namespace, name } = drifted.resources.find((r) => r.kind === "Deployment") as ResourceRef;
    await client.sync(APP.name, APP.namespace, { resources: [{ group, kind, namespace, name }] });
    const after = await until(read, (app) => app.sync === "Synced", "the one resource to sync");
    expect(after.syncResources.map((resource) => resource.kind)).toEqual(["Deployment"]);
  });

  it("deletes a pod, which its ReplicaSet replaces", async () => {
    const pod = await find("Pod");
    await client.deleteResource(APP, pod);
    await until(nodes, (all) => !all.some((node) => node.name === pod.name), "the pod to go");
    await find("Pod");
  });

  it("turns auto-sync on and off, keeping the options that go with it", async () => {
    const on = await client.setAutoSync(APP, { enabled: true, prune: true });
    expect(on.syncPolicy).toMatchObject({ automated: true, prune: true, selfHeal: false });
    const off = await client.setAutoSync(APP, { enabled: false });
    expect(off.syncPolicy).toMatchObject({ automated: false, prune: true });
  });

  it("rolls back, but not while auto-sync is on", async () => {
    await settled("everything before it");
    const [first] = (await read()).history.slice(-1);
    await client.setAutoSync(APP, { enabled: true });
    await expect(client.rollback(APP, first?.id ?? -1)).rejects.toThrow(/auto-sync/i);
    await client.setAutoSync(APP, { enabled: false });

    const deployments = (await read()).history.length;
    await client.rollback(APP, first?.id ?? -1);
    await until(read, (app) => app.history.length > deployments, "the rollback to be recorded");
  });

  it("reports that there is nothing to terminate", async () => {
    await settled("the rollback");
    await expect(client.terminateOperation(APP)).rejects.toThrow(/no operation/i);
  });
});
