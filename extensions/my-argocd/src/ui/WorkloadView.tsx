/**
 * One Deployment, CronJob or the like: its pods, then what there is to look at and to do, as rows,
 * so that none of it has to be known about or found in the actions menu.
 */

import { Action, ActionPanel, Color, Icon, List, useNavigation } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useMemo, useState, type ReactElement } from "react";
import { buildOverview, hasLogs, refKey, type ResourceNode, type ResourceSummary } from "../lib/argocd/tree";
import type { AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { EssentialAppActions } from "./AppActions";
import { makeClient } from "./deps";
import { EventsList } from "./EventsList";
import { LogsView } from "./LogsView";
import { ResourceActions, useResourceChanges } from "./ResourceActions";
import { ResourceDetail } from "./ResourceDetail";
import { ResourceDiffView } from "./ResourceDiffView";
import { partAccessories, summaryAccessories } from "./rows";
import { statusDot } from "./statusVisuals";
import { useLiveApplication, type LiveApplication } from "./useLiveApplication";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  summary: ResourceSummary;
  seed: Pick<LiveApplication, "detail" | "nodes">;
  onChanged: () => void;
}

const EXPLAINED: Readonly<Record<string, string>> = {
  restart: "Replaces its pods, one after another",
  scale: "Sets how many pods it runs",
  pause: "Holds back the next rollout",
  resume: "Lets rollouts continue",
};

/** `api-7c9f-x1` under `api` is `7c9f-x1`: the rest is the same on every row. */
function shortName(node: ResourceNode, owner: ResourceNode): string {
  const prefix = `${owner.name}-`;
  return node.name.startsWith(prefix) ? node.name.slice(prefix.length) : node.name;
}

export function WorkloadView({ app, instance, summary, seed, onChanged }: Props) {
  const { push } = useNavigation();
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const { nodes, loading, reload } = useLiveApplication(app, instance, seed);

  const key = refKey(summary.node);
  const { node, parts, ...rest } = useMemo(() => {
    const { attention, sections } = buildOverview(nodes);
    const all = [...attention, ...sections.flatMap(({ items }) => items)];
    return all.find((item) => refKey(item.node) === key) ?? summary;
  }, [nodes, key, summary]);

  function changed() {
    reload();
    onChanged();
  }
  const { run, syncOnly } = useResourceChanges({ app, instance, node, onChanged: changed });

  const { data: actions } = usePromise(
    async (enabled: boolean) => {
      try {
        return enabled ? await makeClient(instance).listActions(app, summary.node) : [];
      } catch {
        // The rest of the screen is still useful, and the actions menu says what went wrong.
        return [];
      }
    },
    [instance.allowWrite],
  );

  const kinds = [...new Set(parts.map((part) => part.kind))].sort(
    (a, b) => Number(b === "Pod") - Number(a === "Pod") || a.localeCompare(b),
  );
  const outOfSync = node.managed?.status === "OutOfSync";

  function task(title: string, subtitle: string, icon: Icon, onAction: () => void, color = Color.SecondaryText) {
    return (
      <List.Item
        key={title}
        id={`task:${title}`}
        icon={{ source: icon, tintColor: color }}
        title={title}
        subtitle={subtitle}
        actions={
          <ActionPanel>
            <Action title={title} icon={icon} onAction={onAction} />
            <ResourceActions app={app} instance={instance} node={node} onChanged={changed} showDetails={false} />
          </ActionPanel>
        }
      />
    );
  }
  const show = (screen: ReactElement) => () => push(screen);

  return (
    <List
      isLoading={loading}
      navigationTitle={`${node.name} on ${instance.name}`}
      searchBarPlaceholder={`Search ${node.name}`}
      onSelectionChange={(id) => setSelected(id ?? undefined)}
    >
      {parts.length === 0 ? (
        <List.Section title={node.name}>
          <List.Item
            icon={statusDot(node.health, rest.problem)}
            title="Nothing is running"
            accessories={summaryAccessories({ node, parts, ...rest })}
          />
        </List.Section>
      ) : null}
      {kinds.map((kind) => {
        const group = parts.filter((part) => part.kind === kind);
        return (
          <List.Section key={kind} title={`${kind}s`} subtitle={String(group.length)}>
            {group.map((part) => {
              const id = part.uid ?? refKey(part);
              return (
                <List.Item
                  key={id}
                  id={id}
                  icon={statusDot(part.health)}
                  title={{ value: shortName(part, node), tooltip: part.name }}
                  keywords={[part.name, ...Object.values(part.info)]}
                  accessories={partAccessories(part)}
                  actions={
                    <ActionPanel>
                      <ResourceActions
                        app={app}
                        instance={instance}
                        node={part}
                        parent={node}
                        onChanged={changed}
                        detailsOnly={id !== selected}
                      />
                      {id === selected ? (
                        <EssentialAppActions app={app} instance={instance} onChanged={changed} />
                      ) : null}
                    </ActionPanel>
                  }
                />
              );
            })}
          </List.Section>
        );
      })}

      <List.Section title="Look at">
        {hasLogs(node)
          ? task(
              "Logs",
              "From all its pods",
              Icon.Terminal,
              show(<LogsView app={app} instance={instance} node={node} />),
            )
          : null}
        {task(
          "Events",
          "What Kubernetes did",
          Icon.Bell,
          show(<EventsList app={app} instance={instance} node={node} />),
        )}
        {task(
          "Details",
          "Containers, images and manifest",
          Icon.Document,
          show(<ResourceDetail app={app} instance={instance} node={node} onChanged={changed} />),
        )}
        {outOfSync
          ? task(
              "Diff",
              "Differs from git",
              Icon.PlusMinusDivideMultiply,
              show(
                <ResourceDiffView
                  appName={app.name}
                  appNamespace={app.namespace}
                  instance={instance}
                  resource={node.managed}
                />,
              ),
              Color.Yellow,
            )
          : null}
      </List.Section>

      {instance.allowWrite ? (
        <List.Section title="Do">
          {outOfSync
            ? task("Sync Only This", "Applies what is in git", Icon.Repeat, () => void syncOnly(), Color.Yellow)
            : null}
          {(actions ?? []).map((action) =>
            task(
              action.title,
              EXPLAINED[action.name] ?? "",
              action.name === "restart" ? Icon.RotateClockwise : Icon.Bolt,
              () => void run(action),
            ),
          )}
        </List.Section>
      ) : null}
    </List>
  );
}
