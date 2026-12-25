/** What git asks for, rendered. What is in the cluster is on the details screen. */

import { Action, ActionPanel, Detail } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import type { ResourceNode } from "../lib/argocd/tree";
import type { AppSummary } from "../lib/argocd/types";
import { toYaml } from "../lib/argocd/workload";
import type { ArgoInstance } from "../lib/config/instances";
import { makeClient } from "./deps";
import { longCodeBlock } from "./markdown";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  node: ResourceNode;
}

export function ManifestView({ app, instance, node }: Props) {
  const { data, isLoading, error } = usePromise(
    async (name: string, namespace: string) =>
      toYaml(await makeClient(instance).getDesiredManifest({ name, namespace }, node)),
    [app.name, app.namespace],
  );
  const body = error
    ? `**Could not load it.** ${error.message}`
    : data
      ? longCodeBlock(data, "yaml")
      : isLoading
        ? ""
        : "It isn't in git.";
  return (
    <Detail
      isLoading={isLoading}
      navigationTitle={`${node.kind} ${node.name} in git`}
      markdown={body}
      actions={
        data ? (
          <ActionPanel>
            <Action.CopyToClipboard title="Copy Manifest" content={data} />
          </ActionPanel>
        ) : undefined
      }
    />
  );
}
