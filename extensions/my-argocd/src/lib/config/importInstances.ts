/**
 * Adds or updates several instances at once from a deeplink, so a set of servers can be set up on
 * another Mac without filling in a form for each.
 *
 * Anyone can write a link, so everything in it is validated, nothing is saved before the person
 * has seen the list and agreed, and it cannot carry a credential.
 */

import {
  ValidationError,
  activePortForward,
  instanceAddress,
  serverKey,
  upsertInstance,
  validateInstance,
  type ArgoInstance,
  type InstanceDraft,
} from "./instances";

const MAX_IMPORT = 20;

export interface ImportResult {
  /** Every instance after the import, ready to be saved. */
  instances: ArgoInstance[];
  /** The ones the link added or changed. */
  imported: ArgoInstance[];
}

export function applyImport(existing: ArgoInstance[], input: unknown, newId: () => string): ImportResult {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_IMPORT) {
    throw new ValidationError(`An import needs a list of 1 to ${MAX_IMPORT} instances.`, "import");
  }

  let instances = existing;
  const imported: ArgoInstance[] = [];
  for (const entry of input) {
    if (typeof entry !== "object" || entry === null || typeof (entry as { name?: unknown }).name !== "string") {
      throw new ValidationError("Each instance to import needs a name.", "import");
    }
    const raw = entry as Record<string, unknown> & { name: string };
    const match = instances.find((candidate) => candidate.name.toLowerCase() === raw.name.trim().toLowerCase());
    const forwarded = raw.portForward !== undefined;
    if (!forwarded && typeof raw.baseUrl !== "string") {
      throw new ValidationError(`${raw.name} needs a server URL or a port forward.`, "import");
    }

    const optional = <T extends "boolean" | "string">(field: string, type: T) =>
      (typeof raw[field] === type ? raw[field] : undefined) as (T extends "boolean" ? boolean : string) | undefined;
    const draft: InstanceDraft = {
      id: match?.id,
      name: raw.name,
      baseUrl: optional("baseUrl", "string") ?? match?.baseUrl,
      connection: forwarded ? "port-forward" : "direct",
      portForward: (raw.portForward as InstanceDraft["portForward"]) ?? match?.portForward,
      env: (raw.env as InstanceDraft["env"]) ?? match?.env ?? "dev",
      authMode: (raw.authMode as InstanceDraft["authMode"]) ?? match?.authMode ?? "sso",
      renewInBackground: optional("renewInBackground", "boolean") ?? match?.renewInBackground,
      connectorId: optional("connectorId", "string") ?? match?.connectorId,
      allowWrite: optional("allowWrite", "boolean") ?? match?.allowWrite,
      enabled: optional("enabled", "boolean") ?? match?.enabled,
    };
    const instance = validateInstance(draft, instances, newId);
    instances = upsertInstance(instances, instance);
    imported.push(instance);
  }
  return { instances, imported };
}

/**
 * What the confirmation shows. The kubeconfig is always named, because a kubeconfig can run
 * commands on this Mac, and so is a change of server, because it signs that instance out.
 */
export function describeImport(existing: ArgoInstance[], imported: ArgoInstance[]): string {
  return imported
    .map((instance) => {
      const previous = existing.find((candidate) => candidate.id === instance.id);
      const forward = activePortForward(instance);
      const lines = [
        `${instance.name} (${instance.env}, ${instance.allowWrite ? "sync allowed" : "read-only"})`,
        instanceAddress(instance),
      ];
      if (forward) {
        lines.push(`Kubeconfig: ${forward.kubeconfig ?? "the default"}`);
        if (forward.context) {
          lines.push(`Context: ${forward.context}`);
        }
      }
      if (previous) {
        lines.push(
          serverKey(previous) === serverKey(instance)
            ? "Updates the instance you have"
            : "Points the instance you have at another server, and signs it out",
        );
      }
      return lines.join("\n");
    })
    .join("\n\n");
}
