import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { AppSummary } from "../../src/lib/argocd/types";
import type { ArgoInstance } from "../../src/lib/config/instances";
import { ApplicationView } from "../../src/ui/ApplicationView";
import { makeClient } from "../../src/ui/deps";
import { SearchApplicationsView } from "../../src/ui/SearchApplicationsView";
import { outside } from "./raycast";
import { Screen } from "./screen";
import { INSTANCE, refuseRollback, startServer, type Change } from "./server";

let changes: Change[];
let screen: Screen | undefined;
let complaints: string[];

beforeEach(() => {
  changes = startServer();
  complaints = [];
  // React reports a repeated key and the like here and carries on.
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated")) {
      complaints.push(args.map(String).join(" "));
    }
  });
});

afterEach(async () => {
  expect(screen?.problems()).toEqual([]);
  expect(complaints).toEqual([]);
  await screen?.close();
  screen = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(element: ReactElement): Promise<Screen> {
  screen = await Screen.open(element);
  return screen;
}

async function openApplication(instance: ArgoInstance = INSTANCE): Promise<Screen> {
  const app: AppSummary = await makeClient(instance).getApplication("shop-api", "argocd");
  const view = await open(<ApplicationView app={app} instance={instance} />);
  await view.until(() => view.sections.includes("Networking"), "the resources");
  return view;
}

/** The Deployment's own screen, with its pod. */
async function openWorkload(instance: ArgoInstance = INSTANCE): Promise<Screen> {
  const view = await openApplication(instance);
  await view.press("Open", view.row("api"));
  await view.until(() => !instance.allowWrite || view.rows.includes("Scale"), "the actions");
  return view;
}

describe("an application's resources", () => {
  it("sums up a Deployment and its pods in one line, and puts what is wrong first", async () => {
    const view = await openApplication();
    expect(view.sections).toEqual(["Application", "Needs attention", "Networking"]);
    expect(view.rows).toEqual(["Degraded and out of sync", "api", "api"]);
    const [problem, , pods] = view.row("api").props.accessories;
    expect(problem.tag.value).toBe("CrashLoopBackOff");
    expect(pods.text.value).toBe("0/1 pods");
  });

  it("opens the Deployment's own screen, with its pods and what can be done as rows", async () => {
    const view = await openWorkload();
    expect(view.sections).toEqual(["Pods", "Look at", "Do"]);
    expect(view.rows).toEqual(["7c9-x1", "Logs", "Events", "Details", "Diff", "Sync Only This", "Restart", "Scale"]);
    expect(view.all("List.Item")[0]?.props.title).toEqual({ value: "7c9-x1", tooltip: "api-7c9-x1" });
  });

  it("finds a pod by name and kind", async () => {
    const view = await openApplication();
    await view.search("pod x1");
    expect(view.rows).toEqual(["api-7c9-x1"]);
  });

  it("narrows to a kind or a state", async () => {
    const view = await openApplication();
    await view.choose("kind:Service");
    expect(view.rows).toEqual(["api"]);
    await view.choose("outofsync");
    expect(view.all("List.Item").map((row) => row.props.subtitle)).toEqual(["Deployment"]);
  });

  it("gives only the selected row every action", async () => {
    const view = await openApplication();
    expect(view.actionTitles(view.row("api"))).toEqual(["Open", "Show Details"]);
    expect(view.actionTitles(await view.select("api"))).toContain("Show Logs");
  });

  it("offers nothing that changes anything on a read-only instance", async () => {
    const view = await openApplication({ ...INSTANCE, allowWrite: false });
    await view.search("x1");
    const titles = view.actionTitles(await view.select("x1"));
    expect(titles).toContain("Show Logs");
    expect(titles.filter((title) => /sync app|options|delete|restart|roll|auto|prun|only/i.test(title))).toEqual([]);
    expect(view.all("ActionPanel.Submenu")).toEqual([]);
  });

  it("has no list of things to do on a read-only instance", async () => {
    const view = await openWorkload({ ...INSTANCE, allowWrite: false });
    expect(view.sections).toEqual(["Pods", "Look at"]);
  });
});

describe("changing something", () => {
  it("names production in the question, and does nothing when the answer is no", async () => {
    const view = await openApplication({ ...INSTANCE, env: "prod" });
    outside.answer = false;
    for (const title of ["Sync Application", "Turn off Auto-Sync", "Turn off Pruning"]) {
      await view.press(title, view.row("Degraded and"));
    }
    await view.press("Open", view.row("api"));
    await view.until(() => view.rows.includes("Restart"), "the actions");
    for (const title of ["Restart", "Sync Only This", "Delete", "Delete at Once"]) {
      await view.press(title, view.row(title.startsWith("Delete") ? "Logs" : title));
    }
    expect(outside.questions).toHaveLength(7);
    expect(outside.questions.every(({ message }) => message?.includes("This is production, on Example."))).toBe(true);
    expect(changes).toEqual([]);
  });

  it("deletes a pod", async () => {
    const view = await openApplication();
    await view.search("x1");
    await view.press("Delete", await view.select("x1"));
    expect(outside.questions[0]).toMatchObject({
      title: "Delete Pod api-7c9-x1?",
      message: "On Example (dev). Deployment api may replace it.",
    });
    expect(changes).toMatchObject([
      { method: "DELETE", path: "/shop-api/resource", query: { kind: "Pod", resourceName: "api-7c9-x1" } },
    ]);
  });

  it("restarts a Deployment, and syncs only that", async () => {
    const view = await openWorkload();
    await view.press("Restart", view.row("Restart"));
    await view.press("Sync Only This", view.row("Sync Only This"));
    expect(changes).toMatchObject([
      { method: "POST", path: "/shop-api/resource/actions/v2" },
      {
        method: "POST",
        path: "/shop-api/sync",
        body: { resources: [{ group: "apps", kind: "Deployment", namespace: "shop", name: "api" }] },
      },
    ]);
  });

  it("asks for the value an action needs", async () => {
    const view = await openWorkload();
    await view.press("Scale", view.row("Scale"));
    await view.press("Scale", undefined, { replicas: "" });
    expect(changes).toEqual([]);
    await view.press("Scale", undefined, { replicas: "3" });
    expect(outside.questions[0]?.message).toContain("replicas set to 3");
    expect(changes).toHaveLength(1);
    expect(JSON.stringify(changes[0]?.body)).toContain('"3"');
  });

  it("turns auto-sync off before rolling back, and says so first", async () => {
    const view = await openApplication();
    await view.press("Show History and Roll Back", view.row("Degraded and"));
    await view.until(() => view.rows.length === 2, "the history");
    await view.press("Roll Back to This", view.row("bbbbbbb"));
    await view.until(() => changes.length === 2, "the rollback");
    expect(outside.questions[0]?.title).toBe("Roll shop-api back to bbbbbbb?");
    expect(outside.questions[0]?.message).toContain("Auto-sync will be turned off first");
    expect(changes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "PATCH /shop-api",
      "POST /shop-api/rollback",
    ]);
    expect(changes[1]?.body).toMatchObject({ id: 4, prune: false });
  });

  it("says auto-sync is off when the rollback after it is refused", async () => {
    refuseRollback.on = true;
    const view = await openApplication();
    await view.press("Show History and Roll Back", view.row("Degraded and"));
    await view.until(() => view.rows.length === 2, "the history");
    await view.press("Roll Back to This", view.row("bbbbbbb"));
    await view.until(() => outside.toasts[0]?.style === "failure", "the refusal");
    expect(outside.toasts[0]?.message).toContain("Auto-sync is off now.");
  });
});

describe("one resource", () => {
  it("shows its containers, events and live manifest", async () => {
    const view = await openApplication();
    await view.search("x1");
    await view.press("Show Details", view.row("x1"));
    await view.until(() => view.markdown.includes("Recent events"), "the details");
    expect(view.markdown).toContain("> back-off restarting failed container");
    expect(view.markdown).toContain("**api**: CrashLoopBackOff, **not ready**, **7 restarts**");
    expect(view.markdown).toContain("⚠️ **BackOff** ×9");
    expect(view.markdown).toContain("image: example/api:2");
  });

  it("shows its logs newest first, filters them, and offers those from before the restart", async () => {
    const view = await openApplication();
    await view.search("x1");
    await view.press("Show Logs", await view.select("x1"));
    await view.until(() => view.rows.length === 2, "the logs");
    expect(view.rows).toEqual(["no database", "listening"]);
    await view.search("8080");
    expect(view.rows).toEqual(["listening"]);
    expect(view.all("Dropdown.Item").map((item) => item.props.value)).toEqual(["api", "previous:api"]);
  });
});

describe("the application list", () => {
  async function openList(): Promise<Screen> {
    const view = await open(<SearchApplicationsView />);
    await view.until(() => view.rows.length === 3, "the applications");
    return view;
  }

  it("says what is wrong and how to filter, in the menu and above the list", async () => {
    const view = await openList();
    expect(view.all("Dropdown.Item")[0]?.props.title).toBe("Filter: All (3)");
    expect(view.all("Dropdown.Item").map(({ props }) => props.title)).toContain("Out of sync (2)");
    expect(
      view.all("List.Section").map(({ props }) => [props.title, props.subtitle.split("  ·  ").slice(0, 4)]),
    ).toEqual([["Example", ["3 apps", "1 degraded", "2 out of sync", "⌘F to filter"]]]);
  });

  it("filters from the menu and the search box, combines filters, and clears them", async () => {
    const view = await openList();
    await view.choose("is:outofsync");
    expect(view.rows).toEqual(["reports", "shop-api"]);
    await view.press("Degraded (1)", await view.select("shop-api"));
    expect(view.rows).toEqual(["shop-api"]);
    expect(view.all("Dropdown")[0]?.props.value).toBe("several");
    expect(view.all("List.Section")[0]?.props.subtitle).toContain("1 of 3 apps  ·  Out of sync + Degraded");
    await view.press("Clear Filters", await view.select("shop-api"));
    expect(view.rows).toHaveLength(3);
    await view.search("is:out project:web");
    expect(view.rows).toEqual(["shop-api"]);
  });

  it("offers a way out when a filter leaves nothing", async () => {
    const view = await openList();
    await view.choose("is:missing");
    expect(view.rows).toEqual([]);
    await view.press("Clear Filters", view.all("List.EmptyView")[0]);
    expect(view.rows).toHaveLength(3);
  });

  it("keeps a pinned application at the top", async () => {
    const view = await openList();
    expect(view.rows[2]).toBe("shop-web");
    await view.press("Pin to the Top", await view.select("shop-web"));
    await view.until(() => view.rows[0] === "shop-web", "the pin");
  });

  it("syncs several, starting with the ones that are out of sync", async () => {
    const view = await openList();
    await view.press("Sync or Refresh Several…", await view.select("shop-web"));
    expect(view.all("Form.TagPicker")[0]?.props.value).toHaveLength(2);
    await view.press("Sync Applications");
    expect(outside.questions[0]?.title).toBe("Sync 2 applications?");
    expect(changes.map(({ path }) => path).sort()).toEqual(["/reports/sync", "/shop-api/sync"]);
  });
});
