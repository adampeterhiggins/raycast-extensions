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
  await view.until(() => view.rows.some((row) => row.includes("api-7c9-x1")), "the pods");
  return view;
}

describe("an application's resources", () => {
  it("puts what is wrong first, then each parent with its children under it", async () => {
    const view = await openApplication();
    expect(view.sections).toEqual(["Application", "Needs attention", "Workloads", "Networking"]);
    const workloads = view.all("List.Section")[2];
    expect(view.all("List.Item", workloads).map((row) => String(row.props.title).trim())).toEqual([
      "api",
      expect.stringMatching(/^└.api-7c9$/),
      expect.stringMatching(/└.api-7c9-x1$/),
    ]);
  });

  it("finds by name and kind, and says what each match belongs to", async () => {
    const view = await openApplication();
    await view.search("pod x1");
    expect(view.rows).toEqual(["api-7c9-x1"]);
    expect(view.row("x1").props.accessories[0].text).toBe("in api-7c9");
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
    expect(view.actionTitles(view.row("x1"))).toEqual(["Show Details"]);
    expect(view.actionTitles(await view.select("x1"))).toContain("Show Logs");
  });

  it("offers nothing that changes anything on a read-only instance", async () => {
    const view = await openApplication({ ...INSTANCE, allowWrite: false });
    const titles = view.actionTitles(await view.select("x1"));
    expect(titles).toContain("Show Logs");
    expect(titles.filter((title) => /sync app|options|delete|restart|roll|auto|prun|only/i.test(title))).toEqual([]);
    expect(view.all("ActionPanel.Submenu")).toEqual([]);
  });
});

describe("changing something", () => {
  it("names production in the question, and does nothing when the answer is no", async () => {
    const view = await openApplication({ ...INSTANCE, env: "prod" });
    outside.answer = false;
    const row = await view.select("x1");
    for (const title of ["Delete", "Delete at Once", "Sync Application", "Turn off Auto-Sync", "Turn off Pruning"]) {
      await view.press(title, row);
    }
    expect(outside.questions).toHaveLength(5);
    expect(outside.questions.every(({ message }) => message?.includes("This is production, on Example."))).toBe(true);
    expect(changes).toEqual([]);
  });

  it("deletes a pod", async () => {
    const view = await openApplication();
    await view.press("Delete", await view.select("x1"));
    expect(outside.questions[0]).toMatchObject({
      title: "Delete Pod api-7c9-x1?",
      message: "On Example (dev). ReplicaSet api-7c9 may replace it.",
    });
    expect(changes).toMatchObject([
      { method: "DELETE", path: "/shop-api/resource", query: { kind: "Pod", resourceName: "api-7c9-x1" } },
    ]);
  });

  it("restarts a Deployment, and syncs only that", async () => {
    const view = await openApplication();
    await view.choose("kind:Deployment");
    const row = await view.select("api");
    await view.press("Restart", row);
    await view.press("Sync Only This", row);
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
    const view = await openApplication();
    await view.choose("kind:Deployment");
    const row = await view.select("api");
    await view.openMenu("More Actions…", row);
    await view.press("Scale", view.row("api"));
    await view.press("Scale", undefined, { replicas: "" });
    expect(changes).toEqual([]);
    await view.press("Scale", undefined, { replicas: "3" });
    expect(outside.questions[0]?.message).toContain("replicas set to 3");
    expect(changes).toHaveLength(1);
    expect(JSON.stringify(changes[0]?.body)).toContain('"3"');
  });

  it("turns auto-sync off before rolling back, and says so first", async () => {
    const view = await openApplication();
    await view.press("Show History and Roll Back", await view.select("x1"));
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
    await view.press("Show History and Roll Back", await view.select("x1"));
    await view.until(() => view.rows.length === 2, "the history");
    await view.press("Roll Back to This", view.row("bbbbbbb"));
    await view.until(() => outside.toasts[0]?.style === "failure", "the refusal");
    expect(outside.toasts[0]?.message).toContain("Auto-sync is off now.");
  });
});

describe("one resource", () => {
  it("shows its containers, events and live manifest", async () => {
    const view = await openApplication();
    await view.press("Show Details", view.row("x1"));
    await view.until(() => view.markdown.includes("Recent events"), "the details");
    expect(view.markdown).toContain("> back-off restarting failed container");
    expect(view.markdown).toContain("**api**: CrashLoopBackOff, **not ready**, **7 restarts**");
    expect(view.markdown).toContain("⚠️ **BackOff** ×9");
    expect(view.markdown).toContain("image: example/api:2");
  });

  it("shows its logs newest first, filters them, and offers those from before the restart", async () => {
    const view = await openApplication();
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

  it("takes filters from the menu and from the search box", async () => {
    const view = await openList();
    await view.choose("is:degraded");
    expect(view.rows).toEqual(["shop-api"]);
    await view.choose("project:data");
    expect(view.rows).toEqual(["reports"]);
    await view.choose("all");
    await view.search("is:out project:web");
    expect(view.rows).toEqual(["shop-api"]);
    expect(outside.storage.get("scope/v1")).toBe("all");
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
