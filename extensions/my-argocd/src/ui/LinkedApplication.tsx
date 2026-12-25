/** An application found inside another one, as in an app of apps. */

import { Icon, List } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import type { ResourceNode } from "../lib/argocd/tree";
import type { ArgoInstance } from "../lib/config/instances";
import { ApplicationView } from "./ApplicationView";
import { makeClient } from "./deps";

export function LinkedApplication({ node, instance }: { node: ResourceNode; instance: ArgoInstance }) {
  const { data, isLoading, error } = usePromise(
    (name: string, namespace: string) => makeClient(instance).getApplication(name, namespace),
    [node.name, node.namespace],
  );
  if (data) {
    return <ApplicationView app={data} instance={instance} />;
  }
  return (
    <List isLoading={isLoading} navigationTitle={node.name}>
      {error ? (
        <List.EmptyView icon={Icon.XMarkCircle} title={`Could not open ${node.name}`} description={error.message} />
      ) : null}
    </List>
  );
}
