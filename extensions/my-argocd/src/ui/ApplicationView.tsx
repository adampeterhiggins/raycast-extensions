/**
 * An application, one line for each thing in it. A Deployment's line sums up its pods, and opens a
 * screen that has them. Searching or filtering lists what matches, pods included.
 */

import { Action, ActionPanel, Color, Icon, List, useNavigation } from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import {
  buildOverview,
  countKinds,
  countMatches,
  findResources,
  groupByKind,
  refKey,
  type Match,
  type ResourceFilter,
  type ResourceSummary,
} from "../lib/argocd/tree";
import type { AppDetail, AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { appKey } from "../lib/search/score";
import { AppActions, EssentialAppActions } from "./AppActions";
import { ApplicationDetail } from "./ApplicationDetail";
import { FailedInstanceItem } from "./FailedInstanceItem";
import { loginToInstance } from "./loginToInstance";
import { ResourceActions } from "./ResourceActions";
import { partAccessories, podWidth, summaryAccessories } from "./rows";
import { ageSince, phaseIcon, statusDot } from "./statusVisuals";
import { pushRecentKey } from "./storage";
import { SyncStatus } from "./SyncStatus";
import { useLiveApplication } from "./useLiveApplication";
import { WorkloadView } from "./WorkloadView";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  onRefresh?: (instanceId?: string) => void;
}

const STATES: { value: ResourceFilter; title: string }[] = [
  { value: "attention", title: "Needs attention" },
  { value: "outofsync", title: "Out of sync" },
  { value: "degraded", title: "Degraded" },
  { value: "progressing", title: "Progressing" },
];

export function ApplicationView({ app, instance, onRefresh }: Props) {
  const { push } = useNavigation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ResourceFilter>("all");
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const { detail, nodes, error, loading, reload } = useLiveApplication(app, instance);
  const current: AppSummary | AppDetail = detail ?? app;

  useEffect(() => {
    void pushRecentKey(appKey(app));
  }, [app]);

  const flat = filter !== "all" || query.trim().length > 0;
  const overview = useMemo(() => buildOverview(nodes), [nodes]);
  const matches = useMemo(() => (flat ? findResources(nodes, filter, query) : []), [flat, nodes, filter, query]);
  const summaries = useMemo(
    () =>
      new Map(
        [...overview.attention, ...overview.sections.flatMap(({ items }) => items)].map((item) => [
          refKey(item.node),
          item,
        ]),
      ),
    [overview],
  );
  const width = useMemo(() => podWidth(summaries.values()), [summaries]);
  const kinds = useMemo(() => countKinds(nodes), [nodes]);

  function changed() {
    reload();
    onRefresh?.(instance.id);
  }

  const signIn = async () => {
    if (await loginToInstance(instance)) {
      reload();
    }
  };

  const appActions = <AppActions app={current} instance={instance} onChanged={changed} />;

  function actionsFor(id: string, { node, parent }: Match, onOpen?: () => void) {
    return (
      <ActionPanel>
        <ResourceActions
          app={current}
          instance={instance}
          node={node}
          parent={parent}
          onChanged={changed}
          detailsOnly={id !== selected}
          onOpen={onOpen}
        />
        {id === selected ? <EssentialAppActions app={current} instance={instance} onChanged={changed} /> : null}
      </ActionPanel>
    );
  }

  function summaryRow(summary: ResourceSummary, showKind = false) {
    const { node, parts, pods, problem } = summary;
    const id = refKey(node);
    // A Service has nothing under it worth a screen of its own, so it goes straight to its details.
    const onOpen =
      parts.length > 0 || pods
        ? () =>
            push(
              <WorkloadView
                app={current}
                instance={instance}
                summary={summary}
                seed={{ detail, nodes }}
                onChanged={changed}
              />,
            )
        : undefined;
    return (
      <List.Item
        key={id}
        id={id}
        icon={statusDot(node.health, problem)}
        title={node.name}
        subtitle={showKind ? node.kind : undefined}
        accessories={summaryAccessories(summary, width)}
        actions={actionsFor(id, { node, parent: undefined }, onOpen)}
      />
    );
  }

  function matchRow(match: Match) {
    const { node, parent } = match;
    const summary = parent ? undefined : summaries.get(refKey(node));
    if (summary) {
      return summaryRow(summary);
    }
    const id = `match:${node.uid ?? refKey(node)}`;
    return (
      <List.Item
        key={id}
        id={id}
        icon={statusDot(node.health)}
        title={node.name}
        accessories={partAccessories(node)}
        actions={actionsFor(id, match)}
      />
    );
  }

  const running = current.phase === "Running" || current.phase === "Terminating";

  return (
    <List
      isLoading={loading}
      filtering={false}
      onSearchTextChange={setQuery}
      onSelectionChange={(id) => setSelected(id ?? undefined)}
      navigationTitle={`${app.name} on ${instance.name}`}
      searchBarPlaceholder={`Search ${app.name}`}
      searchBarAccessory={
        <List.Dropdown
          tooltip="Filter resources (⌘P)"
          value={filter}
          onChange={(value) => setFilter(value as ResourceFilter)}
        >
          <List.Dropdown.Item value="all" title="Filter: All" icon={Icon.Filter} />
          <List.Dropdown.Section title="State">
            {STATES.map(({ value, title }) => (
              <List.Dropdown.Item key={value} value={value} title={`${title} (${countMatches(nodes, value)})`} />
            ))}
          </List.Dropdown.Section>
          <List.Dropdown.Section title="Kind">
            {kinds.map(({ kind, count }) => (
              <List.Dropdown.Item key={kind} value={`kind:${kind}`} title={`${kind} (${count})`} />
            ))}
          </List.Dropdown.Section>
        </List.Dropdown>
      }
    >
      <List.EmptyView
        icon={loading ? Icon.Clock : Icon.MagnifyingGlass}
        title={loading ? "Loading the resources" : flat ? "Nothing matches" : "No resources"}
        actions={<ActionPanel>{appActions}</ActionPanel>}
      />

      {error ? (
        <List.Section title={nodes.length > 0 ? "Showing what loaded last" : "Could not load it"}>
          <FailedInstanceItem instance={instance} error={error} onLogin={() => void signIn()} onRetry={reload} />
        </List.Section>
      ) : null}

      {flat ? (
        groupByKind(matches).map((group) => (
          <List.Section key={group.title} title={group.title} subtitle={String(group.items.length)}>
            {group.items.map(matchRow)}
          </List.Section>
        ))
      ) : (
        <>
          <List.Section title="Application">
            {running ? (
              <List.Item
                id="operation"
                icon={phaseIcon(current.phase ?? "Running")}
                title={current.phase === "Terminating" ? "Stopping the sync" : "Syncing"}
                subtitle={detail?.operationMessage}
                actions={
                  <ActionPanel>
                    <Action
                      title="Follow the Sync"
                      icon={Icon.List}
                      onAction={() => push(<SyncStatus app={current} instance={instance} />)}
                    />
                    {appActions}
                  </ActionPanel>
                }
              />
            ) : null}
            <List.Item
              id="overview"
              icon={statusDot(current.health, current.sync === "OutOfSync" ? "Out of sync" : undefined)}
              title={`${current.health} and ${current.sync === "OutOfSync" ? "out of sync" : current.sync.toLowerCase()}`}
              subtitle={current.autoSync ? "Syncs by itself" : "Synced by hand"}
              accessories={
                detail?.lastSyncDeployedAt
                  ? [
                      {
                        text: `deployed ${ageSince(detail.lastSyncDeployedAt)}`,
                        tooltip: new Date(detail.lastSyncDeployedAt).toLocaleString(),
                      },
                    ]
                  : []
              }
              actions={
                <ActionPanel>
                  <Action
                    title="Show Overview"
                    icon={Icon.Info}
                    onAction={() => push(<ApplicationDetail app={current} instance={instance} onRefresh={changed} />)}
                  />
                  {appActions}
                </ActionPanel>
              }
            />
            {(detail?.conditions ?? []).map((condition, index) => (
              <List.Item
                key={`${condition.type}/${index}`}
                icon={{ source: Icon.Warning, tintColor: Color.Orange }}
                title={condition.type}
                subtitle={condition.message}
                actions={
                  <ActionPanel>
                    <Action.CopyToClipboard title="Copy Message" content={condition.message} />
                    {appActions}
                  </ActionPanel>
                }
              />
            ))}
          </List.Section>
          {overview.attention.length > 0 ? (
            <List.Section title="Needs attention" subtitle={String(overview.attention.length)}>
              {overview.attention.map((summary) => summaryRow(summary, true))}
            </List.Section>
          ) : null}
          {overview.sections.map((section) => (
            <List.Section key={section.title} title={section.title} subtitle={String(section.items.length)}>
              {section.items.map((summary) => summaryRow(summary))}
            </List.Section>
          ))}
        </>
      )}
    </List>
  );
}
