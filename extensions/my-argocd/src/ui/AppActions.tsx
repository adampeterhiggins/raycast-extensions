/** What can be done to a whole application. Shared by its row, its resources and its overview. */

import { Action, ActionPanel, Icon, Keyboard, useNavigation } from "@raycast/api";
import type { AutoSyncChange } from "../lib/argocd/client";
import { commitUrl, sourceUrl } from "../lib/argocd/repo";
import { DEFAULT_SYNC_FORM, buildSyncRequest } from "../lib/argocd/sync";
import type { AppDetail, AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { ApplicationDetail } from "./ApplicationDetail";
import { AppSetApplications } from "./AppSetApplications";
import { confirmChange, runChange } from "./change";
import { makeClient } from "./deps";
import { EventsList } from "./EventsList";
import { HistoryList } from "./HistoryList";
import { CopyArgoUrlAction, OpenInArgoAction } from "./openInArgo";
import { ResourceDiffView } from "./ResourceDiffView";
import { SyncForm } from "./SyncForm";
import { SyncStatus } from "./SyncStatus";

interface Props {
  app: AppSummary | AppDetail;
  instance: ArgoInstance;
  onChanged: () => void;
  /** Off in the application list, where the same keys refresh the list. */
  refreshKeys?: boolean;
  /** Off in the overview itself. */
  showOverview?: boolean;
}

/** The few worth having while looking at one resource. The application's own row has the rest. */
export function EssentialAppActions({ app, instance, onChanged }: Pick<Props, "app" | "instance" | "onChanged">) {
  const { push } = useNavigation();
  const { sync, refresh } = useAppChanges({ app, instance, onChanged });
  return (
    <ActionPanel.Section title={`Application ${app.name}`}>
      {instance.allowWrite ? (
        <Action
          title="Sync Application"
          icon={Icon.Repeat}
          shortcut={Keyboard.Shortcut.Common.Save}
          onAction={() => void sync()}
        />
      ) : null}
      <Action
        title="Show Overview"
        icon={Icon.Info}
        shortcut={{ modifiers: ["cmd"], key: "i" }}
        onAction={() => push(<ApplicationDetail app={app} instance={instance} onRefresh={onChanged} />)}
      />
      <Action
        title="Refresh Application"
        icon={Icon.ArrowClockwise}
        shortcut={Keyboard.Shortcut.Common.Refresh}
        onAction={() => void refresh("normal")}
      />
    </ActionPanel.Section>
  );
}

function useAppChanges({ app, instance, onChanged }: Pick<Props, "app" | "instance" | "onChanged">) {
  const { push } = useNavigation();
  const client = makeClient(instance);

  async function sync() {
    const confirmed = await confirmChange(instance, {
      title: `Sync ${app.name}?`,
      message: "With the application's own sync options.",
      action: "Sync",
    });
    if (!confirmed) {
      return;
    }
    const started = await runChange(
      { busy: "Starting the sync", done: `Sync started for ${app.name}`, failed: "Sync was refused" },
      () => client.sync(app.name, app.namespace, buildSyncRequest(DEFAULT_SYNC_FORM)),
    );
    if (started) {
      onChanged();
      push(<SyncStatus app={app} instance={instance} />);
    }
  }

  async function refresh(mode: "normal" | "hard") {
    const titles = { busy: "Comparing with git", done: `Refreshed ${app.name}`, failed: "Refresh failed" };
    if (await runChange(titles, () => client.getApplication(app.name, app.namespace, mode))) {
      onChanged();
    }
  }

  return { sync, refresh };
}

export function AppActions({ app, instance, onChanged, refreshKeys = true, showOverview = true }: Props) {
  const { push } = useNavigation();
  const client = makeClient(instance);
  const running = app.phase === "Running" || app.phase === "Terminating";
  const policy = "syncPolicy" in app ? app.syncPolicy : undefined;
  const commit = commitUrl(app.repoUrl, app.revision);
  const source = sourceUrl(app.repoUrl, app.path, app.targetRevision);

  const { sync, refresh } = useAppChanges({ app, instance, onChanged });

  async function terminate() {
    const confirmed = await confirmChange(instance, {
      title: `Stop the sync of ${app.name}?`,
      message: "What it already applied stays applied.",
      action: "Stop the Sync",
    });
    if (
      confirmed &&
      (await runChange({ busy: "Stopping", done: "Stopping the sync", failed: "Could not stop it" }, () =>
        client.terminateOperation(app),
      ))
    ) {
      onChanged();
    }
  }

  async function changeAutoSync(change: AutoSyncChange, title: string, message: string) {
    const confirmed = await confirmChange(instance, {
      title: `${title} for ${app.name}?`,
      message: `${message} If the application is itself defined in git, git may change it back.`,
      action: title,
    });
    if (
      confirmed &&
      (await runChange({ busy: "Saving", done: "Sync policy changed", failed: "The change was refused" }, () =>
        client.setAutoSync(app, change),
      ))
    ) {
      onChanged();
    }
  }

  return (
    <>
      {instance.allowWrite ? (
        <ActionPanel.Section title="Sync">
          <Action
            title="Sync Application"
            icon={Icon.Repeat}
            shortcut={Keyboard.Shortcut.Common.Save}
            onAction={() => void sync()}
          />
          <Action
            title="Sync with Options…"
            icon={Icon.Gear}
            shortcut={Keyboard.Shortcut.Common.Duplicate}
            onAction={() => push(<SyncForm app={app} instance={instance} />)}
          />
          {running ? (
            <Action
              title="Stop the Running Sync"
              icon={Icon.Stop}
              style={Action.Style.Destructive}
              onAction={() => void terminate()}
            />
          ) : null}
          <ActionPanel.Submenu title="Auto-Sync…" icon={Icon.Bolt}>
            {app.autoSync ? (
              <Action
                title="Turn off Auto-Sync"
                icon={Icon.Pause}
                onAction={() =>
                  void changeAutoSync({ enabled: false }, "Turn Off Auto-Sync", "Changes in git will wait for a sync.")
                }
              />
            ) : (
              <Action
                title="Turn on Auto-Sync"
                icon={Icon.Play}
                onAction={() =>
                  void changeAutoSync(
                    { enabled: true },
                    "Turn On Auto-Sync",
                    "Anything out of sync is applied straight away.",
                  )
                }
              />
            )}
            {policy?.automated ? (
              <>
                <Action
                  title={policy.prune ? "Turn off Pruning" : "Turn on Pruning"}
                  icon={Icon.Trash}
                  onAction={() =>
                    void changeAutoSync(
                      { prune: !policy.prune },
                      policy.prune ? "Turn Off Pruning" : "Turn On Pruning",
                      policy.prune
                        ? "Resources removed from git will stay in the cluster."
                        : "Resources removed from git will be deleted from the cluster.",
                    )
                  }
                />
                <Action
                  title={policy.selfHeal ? "Turn off Self-Heal" : "Turn on Self-Heal"}
                  icon={Icon.Heart}
                  onAction={() =>
                    void changeAutoSync(
                      { selfHeal: !policy.selfHeal },
                      policy.selfHeal ? "Turn Off Self-Heal" : "Turn On Self-Heal",
                      policy.selfHeal
                        ? "Changes made by hand in the cluster will stay."
                        : "Changes made by hand in the cluster will be undone.",
                    )
                  }
                />
              </>
            ) : null}
          </ActionPanel.Submenu>
        </ActionPanel.Section>
      ) : null}

      <ActionPanel.Section title="Look Closer">
        {showOverview ? (
          <Action
            title="Show Overview"
            icon={Icon.Info}
            shortcut={{ modifiers: ["cmd"], key: "i" }}
            onAction={() => push(<ApplicationDetail app={app} instance={instance} onRefresh={onChanged} />)}
          />
        ) : null}
        <Action
          title="Show Application Diff"
          icon={Icon.PlusMinusDivideMultiply}
          shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
          onAction={() =>
            push(<ResourceDiffView appName={app.name} appNamespace={app.namespace} instance={instance} />)
          }
        />
        <Action
          title={instance.allowWrite ? "Show History and Roll Back" : "Show History"}
          icon={Icon.Clock}
          shortcut={{ modifiers: ["cmd", "shift"], key: "h" }}
          onAction={() => push(<HistoryList app={app} instance={instance} onChanged={onChanged} />)}
        />
        <Action
          title={running ? "Follow the Running Sync" : "Show Last Sync"}
          icon={Icon.List}
          shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
          onAction={() => push(<SyncStatus app={app} instance={instance} />)}
        />
        <Action
          title="Show Application Events"
          icon={Icon.Bell}
          shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}
          onAction={() => push(<EventsList app={app} instance={instance} />)}
        />
        {app.appSetName ? (
          <Action
            title="Show Sibling Applications"
            icon={Icon.Layers}
            onAction={() =>
              push(
                <AppSetApplications
                  instance={instance}
                  namespace={app.namespace}
                  appSetName={app.appSetName as string}
                />,
              )
            }
          />
        ) : null}
      </ActionPanel.Section>

      <ActionPanel.Section title="Refresh">
        <Action
          title="Refresh Application"
          icon={Icon.ArrowClockwise}
          shortcut={refreshKeys ? Keyboard.Shortcut.Common.Refresh : undefined}
          onAction={() => void refresh("normal")}
        />
        <Action
          title="Hard Refresh Application"
          icon={Icon.ArrowClockwise}
          shortcut={refreshKeys ? { modifiers: ["cmd", "shift"], key: "r" } : undefined}
          onAction={() => void refresh("hard")}
        />
      </ActionPanel.Section>

      <ActionPanel.Section title="Open and Copy">
        <OpenInArgoAction
          instance={instance}
          path={client.appPath(app.name, app.namespace)}
          title="Open Application in Argo CD"
        />
        {source ? <Action.OpenInBrowser title="Open Source in Git" url={source} /> : null}
        {commit ? <Action.OpenInBrowser title="Open Deployed Commit" url={commit} /> : null}
        <CopyArgoUrlAction instance={instance} path={client.appPath(app.name, app.namespace)} />
        <Action.CopyToClipboard title="Copy Application Name" content={app.name} />
      </ActionPanel.Section>
    </>
  );
}
