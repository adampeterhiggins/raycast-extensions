/**
 * Narrows the application list by state, project and so on, from the menu or from the search box.
 *
 * The menu holds one choice, so the search box takes the same filters as words, and they combine:
 * `is:degraded project:web api`.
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

/** The menu's choices, other than which instance to search. */
export const STATE_FILTERS = [
  { value: "is:attention", title: "Needs attention" },
  { value: "is:outofsync", title: "Out of sync" },
  { value: "is:degraded", title: "Degraded" },
  { value: "is:progressing", title: "Progressing" },
  { value: "is:syncing", title: "Syncing now" },
  { value: "is:failed", title: "Last sync failed" },
  { value: "is:manual", title: "Auto-sync off" },
] as const;

export function projectsOf(apps: AppSummary[]): string[] {
  return [...new Set(apps.map((app) => app.project))].sort((a, b) => a.localeCompare(b));
}

/** Exact, unlike `project:` in the search box, because the menu names one project. */
export function inProject(project: string): Test {
  return (app) => app.project === project;
}
