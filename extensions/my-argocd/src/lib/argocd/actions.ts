/** The actions a server offers on one resource: restart, scale, promote, and any it defines itself. */

import { asArray, asBool, asString, dig } from "./json";

export interface ResourceAction {
  name: string;
  title: string;
  /** What it asks for before it can run, such as the number of replicas. */
  params: string[];
}

function titleCase(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}

/** Without the ones that don't apply right now, such as resuming something that isn't paused. */
export function projectActions(raw: unknown): ResourceAction[] {
  return asArray(dig(raw, "actions")).flatMap((entry) => {
    const name = asString(dig(entry, "name"));
    if (!name || asBool(dig(entry, "disabled"))) {
      return [];
    }
    return [
      {
        name,
        title: asString(dig(entry, "displayName")) ?? titleCase(name),
        params: asArray(dig(entry, "params"))
          .map((param) => asString(dig(param, "name")))
          .filter((param): param is string => param !== undefined),
      },
    ];
  });
}
