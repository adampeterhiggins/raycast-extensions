import { describe, expect, it } from "vitest";
import type { AppSummary } from "../../../src/lib/argocd/types";
import { STATE_FILTERS, inProject, parseQuery, projectsOf } from "../../../src/lib/search/filter";

function app(name: string, more: Partial<AppSummary> = {}): AppSummary {
  return {
    instanceId: "one",
    name,
    namespace: "argocd",
    project: "web",
    health: "Healthy",
    sync: "Synced",
    autoSync: true,
    destinationNamespace: "shop",
    ...more,
  } as AppSummary;
}

const APPS = [
  app("fine"),
  app("broken", { health: "Degraded" }),
  app("behind", { sync: "OutOfSync", autoSync: false, project: "web-tools", destinationNamespace: "tools" }),
];

const found = (query: string) => APPS.filter(parseQuery(query).test ?? (() => true)).map(({ name }) => name);

describe("parseQuery", () => {
  it.each([
    ["is:degraded", ["broken"]],
    ["is:out-of-sync", ["behind"]],
    ["is:o", ["behind"]],
    ["is:nonsense", []],
    ["project:tools", ["behind"]],
    ["ns:shop is:healthy", ["fine"]],
    ["is:attention", ["broken", "behind"]],
    ["project:", ["fine", "broken", "behind"]],
  ])("%s", (query, expected) => {
    expect(found(query)).toEqual(expected);
  });

  it("leaves the other words to rank by, a colon it doesn't know included", () => {
    expect(parseQuery("api is:synced team:x")).toMatchObject({ text: "api team:x" });
    expect(parseQuery("api").test).toBeUndefined();
  });
});

it("only offers states that mean something", () => {
  for (const { value } of STATE_FILTERS) {
    expect(parseQuery(value)).toMatchObject({ text: "", test: expect.any(Function) });
  }
  expect(found("is:manual")).toEqual(["behind"]);
});

it("matches a project exactly when it was picked from the menu", () => {
  expect(projectsOf(APPS)).toEqual(["web", "web-tools"]);
  expect(APPS.filter(inProject("web")).map(({ name }) => name)).toEqual(["fine", "broken"]);
});
