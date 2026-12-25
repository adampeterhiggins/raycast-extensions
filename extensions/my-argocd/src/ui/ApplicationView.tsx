/**
 * An application's resources as a tree, the way the web UI draws it: a Deployment, then its
 * ReplicaSet and pods under it. Searching or filtering flattens it to what matches.
 */

import { Action, ActionPanel, Color, Icon, List, Keyboard, useNavigation } from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import {
  buildTree,
  countKinds,
  findResources,
  nodeNeedsAttention,
  refKey,
  type ResourceFilter,
  type TreeRow,
} from "../lib/argocd/tree";
import type { AppDetail, AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { appKey } from "../lib/search/score";
import { AppActions } from "./AppActions";
import { ApplicationDetail } from "./ApplicationDetail";
import { FailedInstanceItem } from "./FailedInstanceItem";
import { loginToInstance } from "./loginToInstance";
import { ResourceActions } from "./ResourceActions";
import { healthIcon, kindIcon, phaseIcon, syncIcon } from "./statusVisuals";
import { pushRecentKey } from "./storage";
import { SyncStatus } from "./SyncStatus";
import { useLiveApplication } from "./useLiveApplication";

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

function accessories({ node, parent }: TreeRow, flat: boolean): List.Item.Accessory[] {
  const out: List.Item.Accessory[] = [];
  const { "Status Reason": status, Containers: ready, "Restart Count": restarts, Revision: revision } = node.info;
  if (flat && parent) {
    out.push({ text: `in ${parent.name}`, tooltip: `${parent.kind} ${parent.name}` });
  }
  if (node.managed?.requiresPruning) {
    out.push({ tag: { value: "prune", color: Color.Orange }, tooltip: "In the cluster, but no longer in git" });
  }
  if (node.managed?.hook) {
    out.push({ tag: { value: "hook", color: Color.SecondaryText } });
  }
  if (node.managed?.status === "OutOfSync") {
    out.push({ tag: { value: "out of sync", color: Color.Yellow } });
  }
  if (restarts && restarts !== "0") {
    out.push({ text: { value: `${restarts} restarts`, color: Color.Orange } });
  }
  if (status && status !== "Running") {
    out.push({
      tag: { value: status, color: nodeNeedsAttention(node) ? Color.Red : Color.SecondaryText },
      tooltip: node.healthMessage,
    });
  } else if (node.health && node.health !== "Healthy") {
    out.push({
      tag: { value: node.health, color: healthIcon(node.health).tintColor },
      tooltip: node.healthMessage,
    });
  }
  if (ready) {
    out.push({ text: ready, tooltip: "Containers ready" });
  }
  if (revision) {
    out.push({ text: revision });
  }
  if (node.createdAt) {
    out.push({ date: new Date(node.createdAt), tooltip: `Created ${new Date(node.createdAt).toLocaleString()}` });
  }
  return out;
}

/** Raycast trims ordinary spaces, so the indent is made of ones it keeps. */
function indent(depth: number): string {
  return depth === 0 ? "" : `${"\u2003".repeat(depth - 1)}└\u2002`;
}

export function ApplicationView({ app, instance, onRefresh }: Props) {
  const { push } = useNavigation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ResourceFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const { detail, nodes, error, loading, reload } = useLiveApplication(app, instance);
  const current: AppSummary | AppDetail = detail ?? app;

  useEffect(() => {
    void pushRecentKey(appKey(app));
  }, [app]);

  const flat = filter !== "all" || query.trim().length > 0;
  const tree = useMemo(() => buildTree(nodes, showAll), [nodes, showAll]);
  const matches = useMemo(() => (flat ? findResources(nodes, filter, query) : []), [flat, nodes, filter, query]);
  const attention = useMemo(() => findResources(nodes, "attention", ""), [nodes]);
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
  const viewActions = (
    <ActionPanel.Section title="View">
      <Action
        title={showAll ? "Hide Background Resources" : "Show Every Resource"}
        icon={showAll ? Icon.EyeDisabled : Icon.Eye}
        shortcut={{ modifiers: ["cmd", "shift"], key: "." }}
        onAction={() => setShowAll(!showAll)}
      />
    </ActionPanel.Section>
  );

  function row(entry: TreeRow, prefix: string, isFlat: boolean) {
    const { node, depth, parent } = entry;
    const id = `${prefix}${node.uid ?? refKey(node)}`;
    return (
      <List.Item
        key={id}
        id={id}
        icon={kindIcon(node.kind, node.health)}
        title={`${isFlat ? "" : indent(depth)}${node.name}`}
        subtitle={node.kind}
        accessories={accessories(entry, isFlat)}
        actions={
          <ActionPanel>
            <ResourceActions
              app={current}
              instance={instance}
              node={node}
              parent={parent}
              onChanged={changed}
              detailsOnly={id !== selected}
            />
            {id === selected ? (
              <>
                {appActions}
                {viewActions}
              </>
            ) : null}
          </ActionPanel>
        }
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
      searchBarPlaceholder="Search by name, kind, image or status"
      searchBarAccessory={
        <List.Dropdown
          tooltip="Which resources to show"
          value={filter}
          onChange={(value) => setFilter(value as ResourceFilter)}
        >
          <List.Dropdown.Item value="all" title="All resources" icon={Icon.List} />
          <List.Dropdown.Section title="State">
            {STATES.map(({ value, title }) => (
              <List.Dropdown.Item key={value} value={value} title={title} />
            ))}
          </List.Dropdown.Section>
          <List.Dropdown.Section title="Kind">
            {kinds.map(({ kind, count }) => (
              <List.Dropdown.Item
                key={kind}
                value={`kind:${kind}`}
                title={`${kind} (${count})`}
                icon={kindIcon(kind, undefined)}
              />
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
        <List.Section title="Matches" subtitle={String(matches.length)}>
          {matches.map((entry) => row(entry, "match:", true))}
        </List.Section>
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
              icon={healthIcon(current.health)}
              title={`${current.health}, ${current.sync === "OutOfSync" ? "out of sync" : current.sync.toLowerCase()}`}
              subtitle={[current.project, current.destinationNamespace].filter(Boolean).join(" / ")}
              accessories={[
                { tag: { value: current.autoSync ? "auto-sync" : "manual sync", color: Color.SecondaryText } },
                { icon: syncIcon(current.sync), tooltip: `Sync: ${current.sync}` },
                ...(detail?.lastSyncDeployedAt
                  ? [{ date: new Date(detail.lastSyncDeployedAt), tooltip: "Last deployed" }]
                  : []),
              ]}
              actions={
                <ActionPanel>
                  <Action
                    title="Show Overview"
                    icon={Icon.Info}
                    onAction={() => push(<ApplicationDetail app={current} instance={instance} onRefresh={changed} />)}
                  />
                  {appActions}
                  {viewActions}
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
          {attention.length > 0 ? (
            <List.Section title="Needs attention" subtitle={String(attention.length)}>
              {attention.map((entry) => row(entry, "attention:", true))}
            </List.Section>
          ) : null}
          {tree.sections.map((section) => (
            <List.Section key={section.title} title={section.title} subtitle={String(section.rows.length)}>
              {section.rows.map((entry) => row(entry, "", false))}
            </List.Section>
          ))}
          {tree.hidden > 0 ? (
            <List.Section title="Not shown">
              <List.Item
                icon={{ source: Icon.EyeDisabled, tintColor: Color.SecondaryText }}
                title={`${tree.hidden} old ReplicaSets and background resources`}
                actions={
                  <ActionPanel>
                    <Action title="Show Every Resource" icon={Icon.Eye} onAction={() => setShowAll(true)} />
                    <Action
                      title="Reload"
                      icon={Icon.ArrowClockwise}
                      shortcut={Keyboard.Shortcut.Common.Refresh}
                      onAction={reload}
                    />
                  </ActionPanel>
                }
              />
            </List.Section>
          ) : null}
        </>
      )}
    </List>
  );
}
