import { describe, expect, it } from "vitest";
import type { AppSummary } from "../../../src/lib/argocd/types";
import { filterGroups, filterTitle, parseQuery, passesFilters, toggleFilter } from "../../../src/lib/search/filter";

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

describe("the filter menu", () => {
  const groups = filterGroups(APPS);
  const counts = Object.fromEntries(
    groups.flatMap(({ choices }) => choices.map(({ value, count }) => [value, count] as const)),
  );

  it("counts what each choice would leave", () => {
    expect(counts).toMatchObject({ "is:attention": 2, "is:degraded": 1, "is:missing": 0, "is:manual": 1 });
    for (const [value, count] of Object.entries(counts)) {
      expect(APPS.filter((one) => passesFilters(one, [value]))).toHaveLength(count);
    }
  });

  it("matches a project exactly, and leaves the group out when there is only one", () => {
    expect(counts).toMatchObject({ "project:web": 2, "project:web-tools": 1, "namespace:shop": 2 });
    expect(filterGroups([app("alone")]).map(({ title }) => title)).not.toContain("Project");
  });

  it("combines choices from different groups, and swaps within one", () => {
    let chosen = toggleFilter(groups, [], "is:degraded");
    chosen = toggleFilter(groups, chosen, "project:web");
    expect(chosen).toEqual(["is:degraded", "project:web"]);
    chosen = toggleFilter(groups, chosen, "is:healthy");
    expect(chosen).toEqual(["project:web", "is:healthy"]);
    expect(toggleFilter(groups, chosen, "is:healthy")).toEqual(["project:web"]);
  });

  it("names a choice", () => {
    expect(["is:outofsync", "project:web"].map(filterTitle)).toEqual(["Out of sync", "web"]);
  });
});
