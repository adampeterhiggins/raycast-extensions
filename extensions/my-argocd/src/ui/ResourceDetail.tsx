/** One resource: how it's doing, what happened to it lately, and its live manifest. */

import { Action, ActionPanel, Color, Detail, Icon, Keyboard } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import type { ResourceEvent } from "../lib/argocd/events";
import type { ResourceNode } from "../lib/argocd/tree";
import type { AppSummary } from "../lib/argocd/types";
import { containersOf, toYaml, type ContainerSummary } from "../lib/argocd/workload";
import type { ArgoInstance } from "../lib/config/instances";
import { AppActions } from "./AppActions";
import { makeClient } from "./deps";
import { longCodeBlock } from "./markdown";
import { ResourceActions } from "./ResourceActions";
import { healthIcon, humanAge, syncIcon } from "./statusVisuals";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  node: ResourceNode;
  parent?: ResourceNode;
  onChanged: () => void;
}

const EVENTS_SHOWN = 8;

function containerLine(container: ContainerSummary): string {
  const facts = [
    container.state,
    container.ready === false && !container.init ? "**not ready**" : undefined,
    container.restarts > 0
      ? `**${container.restarts} restart${container.restarts === 1 ? "" : "s"}**${container.lastExit ? `, last stopped with ${container.lastExit}` : ""}`
      : undefined,
  ].filter(Boolean);
  const image = container.image ? `  \n  \`${container.image}\`` : "";
  return `- **${container.name}**${container.init ? " (init)" : ""}${facts.length > 0 ? `: ${facts.join(", ")}` : ""}${image}`;
}

function eventLine(event: ResourceEvent): string {
  const age = event.lastSeen
    ? `, ${humanAge(Math.max(0, Math.round((Date.now() - Date.parse(event.lastSeen)) / 1000)))}`
    : "";
  const times = event.count > 1 ? ` ×${event.count}` : "";
  return `- ${event.warning ? "⚠️ " : ""}**${event.reason}**${times}${age}: ${event.message.replace(/\s+/g, " ")}`;
}

export function ResourceDetail({ app, instance, node, parent, onChanged }: Props) {
  const {
    data: manifest,
    isLoading,
    error,
    revalidate,
  } = usePromise(
    async (name: string, namespace: string) =>
      node.uid ? makeClient(instance).getLiveManifest({ name, namespace }, node) : undefined,
    [app.name, app.namespace],
  );
  const { data: events, revalidate: reloadEvents } = usePromise(
    async (name: string, namespace: string) => {
      try {
        return node.uid ? await makeClient(instance).getEvents({ name, namespace }, node) : [];
      } catch {
        return [];
      }
    },
    [app.name, app.namespace],
  );

  const yaml = toYaml(manifest);
  const containers = containersOf(manifest);
  const lines = [`# ${node.name}`];
  if (node.healthMessage) {
    lines.push("", `> ${node.healthMessage}`);
  }
  if (!node.uid) {
    lines.push("", "It's in git, but not in the cluster.");
  }
  if (node.managed?.requiresPruning) {
    lines.push("", "It's in the cluster, but no longer in git.");
  }
  if (error) {
    lines.push("", `> **Could not load it.** ${error.message}`);
  }
  if (containers.length > 0) {
    lines.push("", "## Containers", "", ...containers.map(containerLine));
  }
  if (events && events.length > 0) {
    lines.push("", "## Recent events", "", ...events.slice(0, EVENTS_SHOWN).map(eventLine));
  }
  if (yaml) {
    lines.push("", "## Live manifest", "", longCodeBlock(yaml, "yaml"));
  }

  return (
    <Detail
      isLoading={isLoading}
      navigationTitle={`${node.kind} ${node.name} on ${instance.name}`}
      markdown={lines.join("\n")}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="Kind" text={node.kind} />
          {node.namespace ? <Detail.Metadata.Label title="Namespace" text={node.namespace} /> : null}
          {node.health ? (
            <Detail.Metadata.Label title="Health" text={node.health} icon={healthIcon(node.health)} />
          ) : null}
          {node.managed?.status ? (
            <Detail.Metadata.Label title="Sync" text={node.managed.status} icon={syncIcon(node.managed.status)} />
          ) : null}
          {parent ? <Detail.Metadata.Label title="Created by" text={`${parent.kind} ${parent.name}`} /> : null}
          {node.createdAt ? (
            <Detail.Metadata.Label title="Created" text={new Date(node.createdAt).toLocaleString()} />
          ) : null}
          {Object.entries(node.info).map(([name, value]) => (
            <Detail.Metadata.Label key={name} title={name} text={value} />
          ))}
          {node.urls.map((url) => (
            <Detail.Metadata.Link key={url} title="Address" text={url.replace(/^https?:\/\//, "")} target={url} />
          ))}
          <Detail.Metadata.Separator />
          <Detail.Metadata.TagList title="Instance">
            <Detail.Metadata.TagList.Item
              text={instance.name}
              color={instance.env === "prod" ? Color.Red : Color.Blue}
            />
          </Detail.Metadata.TagList>
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <ResourceActions
            app={app}
            instance={instance}
            node={node}
            parent={parent}
            onChanged={onChanged}
            showDetails={false}
          />
          <ActionPanel.Section>
            {yaml ? <Action.CopyToClipboard title="Copy Live Manifest" content={yaml} /> : null}
            <Action
              title="Reload"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={() => {
                void revalidate();
                void reloadEvents();
              }}
            />
          </ActionPanel.Section>
          <AppActions app={app} instance={instance} onChanged={onChanged} refreshKeys={false} />
        </ActionPanel>
      }
    />
  );
}
