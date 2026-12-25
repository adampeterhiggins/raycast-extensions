/**
 * Narrows the application list by state, project and so on, from the menu or from the search box.
 *
 * The search box takes them as words, which combine: `is:degraded project:web api`.
 */

import type { AppSummary } from "../argocd/types";
import { isAttentionWorthy } from "../model/status";

type Test = (app: AppSummary) => boolean;

const STATES: Readonly<Record<string, Test>> = {
  attention: (app) => isAttentionWorthy(app.health, app.sync),
  outofsync: (app) => app.sync === "OutOfSync",
  synced: (app) => app.sync === "Synced",
  healthy: (app) => app.health === "Healthy",
  degraded: (app) => app.health === "Degraded",
  progressing: (app) => app.health === "Progressing",
  suspended: (app) => app.health === "Suspended",
  missing: (app) => app.health === "Missing",
  syncing: (app) => app.phase === "Running" || app.phase === "Terminating",
  failed: (app) => app.phase === "Failed" || app.phase === "Error",
  auto: (app) => app.autoSync,
  manual: (app) => !app.autoSync,
};

const FIELDS: Readonly<Record<string, (app: AppSummary) => (string | undefined)[]>> = {
  project: (app) => [app.project],
  ns: (app) => [app.destinationNamespace, app.namespace],
  namespace: (app) => [app.destinationNamespace, app.namespace],
  cluster: (app) => [app.destinationName, app.destinationServer],
  repo: (app) => [app.repoUrl, app.path],
};

export interface ParsedQuery {
  /** What is left to rank by name. */
  text: string;
  test: Test | undefined;
}

export function parseQuery(query: string): ParsedQuery {
  const words: string[] = [];
  const tests: Test[] = [];
  for (const word of query.split(/\s+/).filter(Boolean)) {
    const split = word.indexOf(":");
    const key = word.slice(0, split).toLowerCase();
    const value = word.slice(split + 1).toLowerCase();
    if (split > 0 && key === "is") {
      // By prefix, so the list narrows while the word is still being typed.
      const wanted = Object.entries(STATES).filter(([name]) => name.startsWith(value.replaceAll("-", "")));
      tests.push((app) => wanted.some(([, test]) => test(app)));
    } else if (split > 0 && FIELDS[key]) {
      const read = FIELDS[key];
      tests.push((app) => value === "" || read(app).some((field) => field?.toLowerCase().includes(value)));
    } else {
      words.push(word);
    }
  }
  return {
    text: words.join(" "),
    test: tests.length === 0 ? undefined : (app) => tests.every((test) => test(app)),
  };
}

export interface FilterChoice {
  value: string;
  title: string;
  count: number;
}

export interface FilterGroup {
  title: string;
  choices: FilterChoice[];
}

const STATE_GROUPS: readonly (readonly [
  title: string,
  choices: readonly (readonly [state: string, title: string])[],
])[] = [
  ["Attention", [["attention", "Needs attention"]]],
  [
    "Sync",
    [
      ["outofsync", "Out of sync"],
      ["synced", "Synced"],
    ],
  ],
  [
    "Health",
    [
      ["degraded", "Degraded"],
      ["progressing", "Progressing"],
      ["missing", "Missing"],
      ["suspended", "Suspended"],
      ["healthy", "Healthy"],
    ],
  ],
  [
    "Deployment",
    [
      ["syncing", "Syncing now"],
      ["failed", "Last sync failed"],
      ["manual", "Auto-sync off"],
    ],
  ],
];

/** Exact, unlike the words in the search box, because the menu names one of them. */
const NAMED: Readonly<Record<string, (app: AppSummary) => string | undefined>> = {
  namespace: (app) => app.destinationNamespace,
  project: (app) => app.project,
};

function testOf(value: string): Test {
  const split = value.indexOf(":");
  const key = value.slice(0, split);
  const wanted = value.slice(split + 1);
  const read = NAMED[key];
  return read ? (app) => read(app) === wanted : (STATES[wanted] ?? (() => false));
}

function namedGroup(title: string, key: string, apps: AppSummary[]): FilterGroup {
  const counts = new Map<string, number>();
  for (const app of apps) {
    const name = NAMED[key]?.(app);
    if (name) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const choices = [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => ({ value: `${key}:${name}`, title: name, count }));
  return { title, choices };
}

/** Everything the menu offers, with how many applications each would leave. */
export function filterGroups(apps: AppSummary[]): FilterGroup[] {
  const states = STATE_GROUPS.map(([title, choices]) => ({
    title,
    choices: choices.map(([state, name]) => {
      const value = `is:${state}`;
      return { value, title: name, count: apps.filter(testOf(value)).length };
    }),
  }));
  // One project or namespace for everything is no choice at all.
  const named = [namedGroup("Namespace", "namespace", apps), namedGroup("Project", "project", apps)];
  return [...states, ...named.filter(({ choices }) => choices.length > 1)];
}

export function passesFilters(app: AppSummary, chosen: readonly string[]): boolean {
  return chosen.every((value) => testOf(value)(app));
}

/** Adds a choice, takes it away if it was on, and replaces another from the same group. */
export function toggleFilter(groups: FilterGroup[], chosen: readonly string[], value: string): string[] {
  if (chosen.includes(value)) {
    return chosen.filter((other) => other !== value);
  }
  const rivals = groups.find(({ choices }) => choices.some((choice) => choice.value === value))?.choices ?? [];
  return [...chosen.filter((other) => !rivals.some((rival) => rival.value === other)), value];
}

/** Without the groups, because a chosen filter stays on when nothing has it any more. */
export function filterTitle(value: string): string {
  const [, ...rest] = value.split(":");
  const name = rest.join(":");
  if (!value.startsWith("is:")) {
    return name;
  }
  return STATE_GROUPS.flatMap(([, choices]) => choices).find(([state]) => state === name)?.[1] ?? name;
}
