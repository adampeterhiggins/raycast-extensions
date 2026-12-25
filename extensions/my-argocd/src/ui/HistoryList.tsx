/** What was deployed and when, with who wrote it, and the way back to it. */

import { Action, ActionPanel, Color, Icon, List, useNavigation } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useState } from "react";
import { commitUrl } from "../lib/argocd/repo";
import type { AppSummary, HistoryEntry } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { confirmChange, runChange } from "./change";
import { makeClient } from "./deps";
import { shortRevision } from "./statusVisuals";
import { SyncStatus } from "./SyncStatus";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  onChanged: () => void;
}

export function HistoryList({ app, instance, onChanged }: Props) {
  const { push } = useNavigation();
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const {
    data: detail,
    isLoading,
    error,
  } = usePromise(
    (name: string, namespace: string) => makeClient(instance).getApplication(name, namespace),
    [app.name, app.namespace],
  );
  const history = detail?.history ?? [];
  const revision = history.find((entry) => String(entry.id) === selected)?.revision;

  // Only for the selected row: each one is a request, and a Helm chart has no commit to describe.
  const { data: commit } = usePromise(
    async (sha: string | undefined) => {
      if (!sha) {
        return undefined;
      }
      try {
        return { sha, ...(await makeClient(instance).getRevisionMetadata(app.name, app.namespace, sha)) };
      } catch {
        return undefined;
      }
    },
    [revision],
  );

  async function rollBack(entry: HistoryEntry, current: boolean, prune: boolean) {
    const client = makeClient(instance);
    const automated = detail?.syncPolicy.automated ?? app.autoSync;
    const target = shortRevision(entry.revision) ?? `deployment ${entry.id}`;
    const confirmed = await confirmChange(instance, {
      title: current ? `Deploy ${target} again?` : `Roll ${app.name} back to ${target}?`,
      message: [
        entry.deployedAt ? `It was deployed on ${new Date(entry.deployedAt).toLocaleString()}.` : undefined,
        prune ? "Resources that didn't exist then will be deleted." : undefined,
        automated ? "Auto-sync will be turned off first, and stays off until you turn it back on." : undefined,
      ]
        .filter(Boolean)
        .join(" "),
      action: current ? "Deploy Again" : "Roll Back",
    });
    if (!confirmed) {
      return;
    }
    const started = await runChange(
      { busy: "Rolling back", done: `Rolling back to ${target}`, failed: "The rollback was refused" },
      async () => {
        if (automated) {
          await client.setAutoSync(app, { enabled: false });
        }
        try {
          await client.rollback(app, entry.id, prune);
        } catch (error) {
          throw automated ? new Error(`${(error as Error).message} Auto-sync is off now.`) : error;
        }
      },
    );
    onChanged();
    if (started) {
      push(<SyncStatus app={app} instance={instance} />);
    }
  }

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={history.length > 0}
      navigationTitle={`History of ${app.name} on ${instance.name}`}
      searchBarPlaceholder="Filter deployments"
      onSelectionChange={(id) => setSelected(id ?? undefined)}
    >
      <List.EmptyView
        icon={error ? Icon.XMarkCircle : Icon.Clock}
        title={error ? "Could not load the history" : "Never deployed"}
        description={error?.message}
      />
      {history.map((entry, index) => {
        const current = index === 0;
        const url = commitUrl(entry.repoUrl, entry.revision);
        const described = commit?.sha === entry.revision ? commit : undefined;
        return (
          <List.Item
            key={entry.id}
            id={String(entry.id)}
            icon={
              current
                ? { source: Icon.CheckCircle, tintColor: Color.Green }
                : { source: Icon.Circle, tintColor: Color.SecondaryText }
            }
            title={shortRevision(entry.revision) ?? "unknown"}
            keywords={[entry.revision ?? "", entry.initiatedBy ?? "", entry.targetRevision ?? ""]}
            accessories={[
              ...(current ? [{ tag: { value: "latest", color: Color.Green } }] : []),
              ...(entry.deployedAt ? [{ date: new Date(entry.deployedAt) }] : []),
            ]}
            detail={
              <List.Item.Detail
                markdown={described?.message ?? ""}
                metadata={
                  <List.Item.Detail.Metadata>
                    {described?.author ? (
                      <List.Item.Detail.Metadata.Label title="Author" text={described.author} />
                    ) : null}
                    {entry.revision ? <List.Item.Detail.Metadata.Label title="Revision" text={entry.revision} /> : null}
                    {entry.targetRevision ? (
                      <List.Item.Detail.Metadata.Label title="Followed" text={entry.targetRevision} />
                    ) : null}
                    {entry.deployedAt ? (
                      <List.Item.Detail.Metadata.Label
                        title="Deployed"
                        text={new Date(entry.deployedAt).toLocaleString()}
                      />
                    ) : null}
                    {entry.initiatedBy ? (
                      <List.Item.Detail.Metadata.Label title="Started by" text={entry.initiatedBy} />
                    ) : null}
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                {url ? <Action.OpenInBrowser title="Open Commit" url={url} /> : null}
                {instance.allowWrite ? (
                  <ActionPanel.Section title="Roll Back">
                    <Action
                      title={current ? "Deploy This Again" : "Roll Back to This"}
                      icon={Icon.Undo}
                      style={Action.Style.Destructive}
                      onAction={() => void rollBack(entry, current, false)}
                    />
                    <Action
                      title={current ? "Deploy This Again and Prune" : "Roll Back to This and Prune"}
                      icon={Icon.Trash}
                      style={Action.Style.Destructive}
                      onAction={() => void rollBack(entry, current, true)}
                    />
                  </ActionPanel.Section>
                ) : null}
                {entry.revision ? <Action.CopyToClipboard title="Copy Revision" content={entry.revision} /> : null}
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
