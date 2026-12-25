/** Kubernetes events, for one resource or for the application itself. */

import { Action, ActionPanel, Color, Icon, Keyboard, List } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import type { AppRef } from "../lib/argocd/client";
import type { ResourceNode } from "../lib/argocd/tree";
import type { ArgoInstance } from "../lib/config/instances";
import { makeClient } from "./deps";
import { codeBlock } from "./markdown";

interface Props {
  app: AppRef;
  instance: ArgoInstance;
  node?: ResourceNode;
}

export function EventsList({ app, instance, node }: Props) {
  const { data, isLoading, error, revalidate } = usePromise(
    (target: AppRef, resource: ResourceNode | undefined) => makeClient(instance).getEvents(target, resource),
    [app, node],
  );
  const reload = (
    <Action
      title="Reload"
      icon={Icon.ArrowClockwise}
      shortcut={Keyboard.Shortcut.Common.Refresh}
      onAction={() => void revalidate()}
    />
  );

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={(data?.length ?? 0) > 0}
      navigationTitle={`Events of ${node ? `${node.kind} ${node.name}` : app.name}`}
      searchBarPlaceholder="Filter events"
    >
      <List.EmptyView
        icon={error ? Icon.XMarkCircle : Icon.Bell}
        title={error ? "Could not load the events" : "No recent events"}
        description={error ? error.message : "Kubernetes keeps events for about an hour."}
        actions={<ActionPanel>{reload}</ActionPanel>}
      />
      {data?.map((event) => (
        <List.Item
          key={event.id}
          icon={
            event.warning
              ? { source: Icon.Warning, tintColor: Color.Orange }
              : { source: Icon.Dot, tintColor: Color.SecondaryText }
          }
          title={event.reason}
          keywords={event.message.split(/\s+/)}
          accessories={[
            ...(event.count > 1 ? [{ text: `×${event.count}` }] : []),
            ...(event.lastSeen ? [{ date: new Date(event.lastSeen) }] : []),
          ]}
          detail={
            <List.Item.Detail
              markdown={codeBlock(event.message)}
              metadata={
                <List.Item.Detail.Metadata>
                  <List.Item.Detail.Metadata.Label title="Type" text={event.warning ? "Warning" : "Normal"} />
                  <List.Item.Detail.Metadata.Label title="Times seen" text={String(event.count)} />
                  {event.lastSeen ? (
                    <List.Item.Detail.Metadata.Label title="Last seen" text={localTime(event.lastSeen)} />
                  ) : null}
                  {event.source ? <List.Item.Detail.Metadata.Label title="From" text={event.source} /> : null}
                </List.Item.Detail.Metadata>
              }
            />
          }
          actions={
            <ActionPanel>
              <Action.CopyToClipboard title="Copy Message" content={event.message} />
              {reload}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}

function localTime(iso: string): string {
  return new Date(iso).toLocaleString();
}
