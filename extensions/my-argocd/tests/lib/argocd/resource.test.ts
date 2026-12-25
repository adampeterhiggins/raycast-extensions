import { describe, expect, it } from "vitest";
import { projectActions } from "../../../src/lib/argocd/actions";
import { projectEvents } from "../../../src/lib/argocd/events";
import { commitUrl, repoWebUrl, sourceUrl } from "../../../src/lib/argocd/repo";
import { containersOf, toYaml } from "../../../src/lib/argocd/workload";

describe("containersOf", () => {
  it("says why a container isn't running and why it last stopped", () => {
    const pod = {
      kind: "Pod",
      spec: { containers: [{ name: "api", image: "example/api:2" }], initContainers: [{ name: "migrate" }] },
      status: {
        containerStatuses: [
          {
            name: "api",
            ready: false,
            restartCount: 3,
            state: { waiting: { reason: "CrashLoopBackOff" } },
            lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
          },
        ],
        initContainerStatuses: [{ name: "migrate", state: { terminated: { reason: "Completed", exitCode: 0 } } }],
      },
    };
    expect(containersOf(pod)).toMatchObject([
      {
        name: "api",
        init: false,
        ready: false,
        restarts: 3,
        state: "CrashLoopBackOff",
        lastExit: "OOMKilled, exit code 137",
      },
      { name: "migrate", init: true, restarts: 0, state: "Completed, exit code 0" },
    ]);
  });

  it("finds the containers of a CronJob, and none in a Service", () => {
    const podTemplate = { spec: { containers: [{ name: "job" }] } };
    const cron = { kind: "CronJob", spec: { jobTemplate: { spec: { template: podTemplate } } } };
    expect(containersOf(cron).map(({ name }) => name)).toEqual(["job"]);
    expect(containersOf({ kind: "Service", spec: {} })).toEqual([]);
  });
});

it("writes YAML without the bookkeeping, and doesn't change what it was given", () => {
  const manifest = {
    kind: "ConfigMap",
    metadata: {
      name: "a",
      managedFields: [{}],
      annotations: { "kubectl.kubernetes.io/last-applied-configuration": "{}" },
    },
  };
  expect(toYaml(manifest)).toBe("kind: ConfigMap\nmetadata:\n  name: a\n");
  expect(manifest.metadata.managedFields).toHaveLength(1);
  expect(toYaml(undefined)).toBe("");
});

it("sorts events newest first, and counts one that has no count", () => {
  const events = projectEvents({
    items: [
      { reason: "Old", lastTimestamp: "2026-01-01T00:00:00Z" },
      { reason: "New", type: "Warning", eventTime: "2026-01-02T00:00:00Z", series: { count: 4 } },
    ],
  });
  expect(events).toMatchObject([
    { reason: "New", warning: true, count: 4 },
    { reason: "Old", warning: false, count: 1 },
  ]);
});

it("leaves out actions that don't apply, and names the rest", () => {
  const actions = projectActions({
    actions: [
      { name: "resume", disabled: true },
      { name: "promote-full" },
      { name: "scale", params: [{ name: "replicas" }] },
    ],
  });
  expect(actions).toEqual([
    { name: "promote-full", title: "Promote Full", params: [] },
    { name: "scale", title: "Scale", params: ["replicas"] },
  ]);
});

describe("git links", () => {
  const SHA = "a".repeat(40);

  it.each([
    ["https://github.com/example/deploy.git", "https://github.com/example/deploy"],
    ["git@github.com:example/deploy.git", "https://github.com/example/deploy"],
    ["ssh://git@github.example.com:22/example/deploy", "https://github.example.com/example/deploy"],
    ["oci://registry.example.com/charts", undefined],
    ["not a url", undefined],
  ])("%s", (remote, expected) => {
    expect(repoWebUrl(remote)).toBe(expected);
  });

  it("drops a password from the remote", () => {
    expect(repoWebUrl("https://someone:secret@github.com/example/deploy")).toBe("https://github.com/example/deploy");
  });

  it("links a commit only where the address is known and the revision is one", () => {
    expect(commitUrl("https://github.com/example/deploy", SHA)).toBe(`https://github.com/example/deploy/commit/${SHA}`);
    expect(commitUrl("https://gitlab.com/example/deploy", SHA)).toContain("/-/commit/");
    expect(commitUrl("https://charts.example.com", "1.2.3")).toBeUndefined();
  });

  it("links the folder it deploys from", () => {
    expect(sourceUrl("https://github.com/example/deploy", "./apps/web/", "main")).toBe(
      "https://github.com/example/deploy/tree/main/apps/web",
    );
  });
});
