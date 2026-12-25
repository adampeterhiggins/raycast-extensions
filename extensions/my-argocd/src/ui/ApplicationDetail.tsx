import { Action, ActionPanel, Color, Detail, Icon, Keyboard, useNavigation } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useEffect } from "react";
import { openManageInstances } from "./launch";
import { AuthError } from "../lib/auth/provider";
import { healthSeverity, syncSeverity } from "../lib/model/status";
import { orderResources, resourceNeedsAttention } from "../lib/argocd/project";
import type { AppDetail, AppSummary, ResourceStatus, RevisionMetadata } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { appKey } from "../lib/search/score";
import { AppActions } from "./AppActions";
import { ApplicationView } from "./ApplicationView";
import { makeClient } from "./deps";
import { pushRecentKey } from "./storage";
import { environmentColor, healthIcon, phaseIcon, severityColor, shortRevision, syncIcon } from "./statusVisuals";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  onRefresh: (instanceId?: string) => void;
}

const DEPLOYMENTS_SHOWN = 5;

/**
 * Markdown tables are the wrong primitive here. The detail pane is a few hundred pixels wide
 * and Raycast wraps a table cell by breaking the word, so a "Status" header renders one letter
 * per line. Everything below is one fact per line instead.
 */
function resourceLine(resource: ResourceStatus): string {
  const state = [
    resource.status === "" ? "not compared" : resource.status,
    resource.health,
    resource.requiresPruning ? "**needs pruning**" : undefined,
    resource.hook ? "hook" : undefined,
  ]
    .filter(Boolean)
    .join(", ");
  const identity = resource.namespace ? `\`${resource.name}\` in \`${resource.namespace}\`` : `\`${resource.name}\``;
  return `- **${resource.kind || "?"}** ${identity}: ${state}`;
}

/**
 * Ordered by what the operator came for. An out-of-sync application raises exactly one
 * question, "out of sync in what way", so the resources that answer it come first and the
 * metadata comes after.
 */
function markdown(
  app: AppSummary,
  detail: AppDetail | undefined,
  revision: RevisionMetadata | undefined,
  error: Error | undefined,
): string {
  const lines = [`# ${app.name}`];

  if (error) {
    // The row the operator came from is still rendered underneath, from the cached summary, so
    // the view degrades to what is known rather than to a stack trace.
    lines.push(
      "",
      `> **Could not load this application.** ${error.message}`,
      "",
      error instanceof AuthError
        ? "Everything below is the last cached state of the row you came from."
        : "Everything below is the last cached state. Refresh to try again.",
    );
  }

  if (detail?.operationMessage) {
    lines.push("", `> ${detail.operationMessage}`);
  }

  for (const condition of detail?.conditions ?? []) {
    lines.push("", `> **${condition.type}**: ${condition.message || "no message"}`);
  }

  const attention = (detail?.resources ?? []).filter(resourceNeedsAttention);
  if (attention.length > 0) {
    const shown = orderResources(attention).slice(0, 15);
    lines.push(
      "",
      `## ${attention.length} resource${attention.length === 1 ? "" : "s"} need attention`,
      "",
      ...shown.map(resourceLine),
    );
    if (attention.length > shown.length) {
      lines.push("", `_and ${attention.length - shown.length} more, in the resources view_`);
    }
  } else if (detail && detail.resourceCounts.total > 0) {
    lines.push("", "## Resources", "", `All ${detail.resourceCounts.total} managed resources are in order.`);
  }

  if (revision?.message || revision?.author) {
    const deployed = shortRevision(detail?.revision ?? app.revision) ?? "unknown";
    lines.push("", "## Deployed commit", "", `- \`${deployed}\``);
    if (revision.author) {
      lines.push(`- by ${revision.author}`);
    }
    if (revision.date) {
      lines.push(`- on ${revision.date}`);
    }
    if (revision.message) {
      lines.push("", `> ${revision.message.split("\n")[0]}`);
    }
  }

  if (detail && detail.history.length > 0) {
    lines.push("", "## Recent deployments", "");
    for (const entry of detail.history.slice(0, DEPLOYMENTS_SHOWN)) {
      const by = entry.initiatedBy ? ` by ${entry.initiatedBy}` : "";
      lines.push(`- \`${shortRevision(entry.revision) ?? "?"}\` on ${entry.deployedAt ?? "an unknown date"}${by}`);
    }
  }

  const images = detail?.summaryImages ?? [];
  if (images.length > 0) {
    lines.push("", "## Images", "");
    for (const image of images) {
      lines.push(`- \`${image}\``);
    }
  }

  // Only the failures. A "serverside-applied" message on a Synced resource is the sync working
  // as intended, and listing those buried the ones that matter.
  const failures = (detail?.syncResources ?? []).filter(
    (resource) => resource.status === "SyncFailed" || resource.hookPhase === "Failed" || resource.hookPhase === "Error",
  );
  if (failures.length > 0) {
    lines.push("", "## Last sync failures", "");
    for (const resource of failures.slice(0, 15)) {
      lines.push(`- **${resource.kind || "?"}** \`${resource.name}\`: ${resource.message || resource.status}`);
    }
  }

  return lines.join("\n");
}

export function ApplicationDetail({ app, instance, onRefresh }: Props) {
  const { push } = useNavigation();

  useEffect(() => {
    void pushRecentKey(appKey(app));
  }, [app]);

  const {
    data: detail,
    isLoading,
    error,
    revalidate,
  } = useCachedPromise(
    (name: string, namespace: string) => makeClient(instance).getApplication(name, namespace),
    [app.name, app.namespace],
    // The error is taken and rendered rather than left to surface as a stack trace, which is
    // what an expired session used to produce here while every list view reported it properly.
    { keepPreviousData: true, failureToastOptions: { title: `Could not load ${app.name}` } },
  );

  const current = detail ?? app;

  // One small request for the commit actually deployed. Skipped until the revision is known,
  // and a failure is swallowed: this is context, not something to block the view on.
  const { data: revisionMetadata } = useCachedPromise(
    async (name: string, namespace: string, revision: string | undefined) => {
      if (!revision) {
        return undefined;
      }
      try {
        return await makeClient(instance).getRevisionMetadata(name, namespace, revision);
      } catch {
        return undefined;
      }
    },
    [app.name, app.namespace, current.revision],
    { keepPreviousData: true },
  );

  function changed() {
    void revalidate();
    onRefresh(instance.id);
  }

  return (
    <Detail
      isLoading={isLoading}
      navigationTitle={`${app.name} on ${instance.name}`}
      markdown={markdown(app, detail, revisionMetadata, error)}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.TagList title="Instance">
            <Detail.Metadata.TagList.Item text={instance.name} color={environmentColor(instance.env)} />
            <Detail.Metadata.TagList.Item
              text={instance.allowWrite ? "write enabled" : "read-only"}
              color={instance.allowWrite ? Color.Orange : Color.SecondaryText}
            />
          </Detail.Metadata.TagList>
          <Detail.Metadata.Label title="Sync" text={current.sync} icon={syncIcon(current.sync)} />
          <Detail.Metadata.Label title="Health" text={current.health} icon={healthIcon(current.health)} />
          {current.phase ? (
            <Detail.Metadata.Label
              title="Last operation"
              text={`${current.phase}${current.finishedAt ? ` at ${current.finishedAt}` : ""}`}
              icon={phaseIcon(current.phase)}
            />
          ) : null}
          {detail ? (
            <Detail.Metadata.TagList title="Sync policy">
              {detail.syncPolicy.automated ? (
                <Detail.Metadata.TagList.Item text="automated" color={Color.Blue} />
              ) : (
                <Detail.Metadata.TagList.Item text="manual" color={Color.SecondaryText} />
              )}
              {detail.syncPolicy.prune ? <Detail.Metadata.TagList.Item text="prune" color={Color.Orange} /> : null}
              {detail.syncPolicy.selfHeal ? (
                <Detail.Metadata.TagList.Item text="self-heal" color={Color.Green} />
              ) : null}
            </Detail.Metadata.TagList>
          ) : null}
          {detail && detail.resourceCounts.total > 0 ? (
            <Detail.Metadata.Label
              title="Resources"
              text={resourceSummary(detail.resourceCounts)}
              icon={{
                source: Icon.Box,
                tintColor:
                  detail.resourceCounts.outOfSync + detail.resourceCounts.degraded > 0 ? Color.Yellow : Color.Green,
              }}
            />
          ) : null}
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label title="Project" text={current.project} />
          <Detail.Metadata.Label title="Namespace" text={current.namespace} />
          {current.destinationNamespace ? (
            <Detail.Metadata.Label title="Destination namespace" text={current.destinationNamespace} />
          ) : null}
          {current.destinationServer || current.destinationName ? (
            <Detail.Metadata.Label
              title="Destination cluster"
              text={current.destinationName ?? current.destinationServer ?? ""}
            />
          ) : null}
          {current.appSetName ? (
            <Detail.Metadata.Label title="ApplicationSet" text={current.appSetName} icon={Icon.Layers} />
          ) : null}
          <Detail.Metadata.Separator />
          {current.repoUrl ? (
            <Detail.Metadata.Link title="Repository" target={current.repoUrl} text={current.repoUrl} />
          ) : null}
          {current.path ? <Detail.Metadata.Label title="Path" text={current.path} /> : null}
          {current.targetRevision ? (
            <Detail.Metadata.Label title="Target revision" text={current.targetRevision} />
          ) : null}
          {shortRevision(current.revision) ? (
            <Detail.Metadata.Label
              title="Current revision"
              text={shortRevision(current.revision)}
              icon={{ source: Icon.Dot, tintColor: severityColor(syncSeverity(current.sync)) }}
            />
          ) : null}
          {detail?.reconciledAt ? <Detail.Metadata.Label title="Last reconciled" text={detail.reconciledAt} /> : null}
          {detail && detail.syncPolicy.syncOptions.length > 0 ? (
            <Detail.Metadata.Label title="Sync options" text={detail.syncPolicy.syncOptions.join(", ")} />
          ) : null}
          {detail?.lastSyncDeployedAt ? (
            <Detail.Metadata.Label
              title="Last deployed"
              text={`${shortRevision(detail.lastSyncRevision) ?? "unknown"} at ${detail.lastSyncDeployedAt}`}
              icon={{ source: Icon.Clock, tintColor: severityColor(healthSeverity(current.health)) }}
            />
          ) : null}
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <ActionPanel.Section>
            {error instanceof AuthError ? (
              <Action
                title={
                  instance.authMode === "token"
                    ? `Set the API Token for ${instance.name}`
                    : `Sign in to ${instance.name}`
                }
                icon={instance.authMode === "token" ? Icon.Key : Icon.Fingerprint}
                onAction={() => void openManageInstances()}
              />
            ) : null}
            <Action
              title="Show Resources"
              icon={Icon.List}
              shortcut={Keyboard.Shortcut.Common.Open}
              onAction={() => push(<ApplicationView app={current} instance={instance} onRefresh={onRefresh} />)}
            />
          </ActionPanel.Section>
          <AppActions app={current} instance={instance} onChanged={changed} showOverview={false} />
        </ActionPanel>
      }
    />
  );
}

function resourceSummary(counts: { total: number; outOfSync: number; degraded: number; needsPruning: number }): string {
  const problems = [
    counts.outOfSync > 0 ? `${counts.outOfSync} out of sync` : undefined,
    counts.degraded > 0 ? `${counts.degraded} degraded` : undefined,
    counts.needsPruning > 0 ? `${counts.needsPruning} to prune` : undefined,
  ].filter(Boolean);
  return problems.length === 0 ? `${counts.total}, all in order` : `${counts.total}: ${problems.join(", ")}`;
}
