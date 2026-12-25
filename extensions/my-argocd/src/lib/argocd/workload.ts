/** Reads what a live manifest says about its containers. */

import { stringify } from "yaml";
import { asArray, asBool, asDict, asNumber, asString, dig, type Dict } from "./json";

export interface ContainerSummary {
  name: string;
  init: boolean;
  image: string | undefined;
  ready: boolean | undefined;
  restarts: number;
  /** "running", or why it isn't: "CrashLoopBackOff", "Completed". Only pods have one. */
  state: string | undefined;
  /** Why it last stopped, when it has restarted. */
  lastExit: string | undefined;
}

function podSpec(manifest: Dict): Dict | undefined {
  return asDict(
    manifest.kind === "Pod"
      ? manifest.spec
      : manifest.kind === "CronJob"
        ? dig(manifest, "spec", "jobTemplate", "spec", "template", "spec")
        : dig(manifest, "spec", "template", "spec"),
  );
}

function describeExit(terminated: Dict | undefined): string | undefined {
  if (!terminated) {
    return undefined;
  }
  const code = asNumber(terminated.exitCode);
  return [asString(terminated.reason), code === undefined ? undefined : `exit code ${code}`].filter(Boolean).join(", ");
}

function describeState(state: unknown): string | undefined {
  if (dig(state, "running")) {
    return "running";
  }
  return asString(dig(state, "waiting", "reason")) ?? describeExit(asDict(dig(state, "terminated")));
}

export function containersOf(manifest: unknown): ContainerSummary[] {
  const root = asDict(manifest);
  const spec = root ? podSpec(root) : undefined;
  if (!root || !spec) {
    return [];
  }
  const statuses = new Map(
    [...asArray(dig(root, "status", "initContainerStatuses")), ...asArray(dig(root, "status", "containerStatuses"))]
      .map(asDict)
      .filter((status): status is Dict => status !== undefined)
      .map((status) => [asString(status.name), status]),
  );
  const read = (init: boolean) => (raw: unknown) => {
    const name = asString(dig(raw, "name"));
    if (!name) {
      return [];
    }
    const status = statuses.get(name);
    return [
      {
        name,
        init,
        image: asString(dig(raw, "image")),
        ready: status ? asBool(status.ready) : undefined,
        restarts: asNumber(status?.restartCount) ?? 0,
        state: describeState(status?.state),
        lastExit: describeExit(asDict(dig(status, "lastState", "terminated"))),
      },
    ];
  };
  return [...asArray(spec.containers).flatMap(read(false)), ...asArray(spec.initContainers).flatMap(read(true))];
}

const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration";

/** The manifest as YAML, without the two bookkeeping fields that would bury the rest of it. */
export function toYaml(manifest: unknown): string {
  const root = asDict(manifest);
  if (!root) {
    return "";
  }
  const metadata: Dict = { ...asDict(root.metadata) };
  delete metadata.managedFields;
  const annotations: Dict = { ...asDict(metadata.annotations) };
  delete annotations[LAST_APPLIED];
  if (Object.keys(annotations).length > 0) {
    metadata.annotations = annotations;
  } else {
    delete metadata.annotations;
  }
  return stringify({ ...root, metadata }, { lineWidth: 0 });
}
