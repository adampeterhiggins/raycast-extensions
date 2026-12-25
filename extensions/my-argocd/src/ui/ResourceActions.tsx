/** What can be done to one resource. Shared by its row and its details. */

import { Action, ActionPanel, Form, Icon, useNavigation, Keyboard } from "@raycast/api";
import { useState } from "react";
import type { ResourceAction } from "../lib/argocd/actions";
import type { DeleteOptions } from "../lib/argocd/client";
import { canRestart, hasLogs, type ResourceNode } from "../lib/argocd/tree";
import type { AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { confirmChange, runChange } from "./change";
import { makeClient } from "./deps";
import { EventsList } from "./EventsList";
import { LinkedApplication } from "./LinkedApplication";
import { LogsView } from "./LogsView";
import { ManifestView } from "./ManifestView";
import { OpenInArgoAction } from "./openInArgo";
import { ResourceDetail } from "./ResourceDetail";
import { ResourceDiffView } from "./ResourceDiffView";
import { SyncStatus } from "./SyncStatus";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  node: ResourceNode;
  parent?: ResourceNode;
  onChanged: () => void;
  /** Off in the details themselves. */
  showDetails?: boolean;
  /**
   * For the rows that aren't selected. Raycast draws every action of every row, and an application
   * can have hundreds of rows, so only the selected one gets the rest.
   */
  detailsOnly?: boolean;
  /** Opens the resource's own screen, for one that has pods or anything else under it. */
  onOpen?: () => void;
}

type Target = Pick<Props, "app" | "instance" | "node" | "parent" | "onChanged">;

/** The changes themselves, each of which asks first. */
export function useResourceChanges({ app, instance, node, parent, onChanged }: Target) {
  const { push } = useNavigation();
  const client = makeClient(instance);
  const label = `${node.kind} ${node.name}`;

  async function restart() {
    const confirmed = await confirmChange(instance, {
      title: `Restart ${label}?`,
      message: "Its pods are replaced, the same way a new version would be rolled out.",
      action: "Restart",
    });
    if (
      confirmed &&
      (await runChange({ busy: "Restarting", done: `Restarting ${node.name}`, failed: "Restart was refused" }, () =>
        client.runAction(app, node, "restart"),
      ))
    ) {
      onChanged();
    }
  }

  async function syncOnly() {
    const { group, kind, namespace, name } = node;
    const prune = node.managed?.requiresPruning === true;
    const confirmed = await confirmChange(instance, {
      title: `${prune ? "Prune" : "Sync"} only ${label}?`,
      message: prune ? "It isn't in git any more, so it will be deleted." : "Hooks don't run for a partial sync.",
      action: prune ? "Prune" : "Sync",
    });
    if (
      confirmed &&
      (await runChange({ busy: "Starting the sync", done: "Sync started", failed: "Sync was refused" }, () =>
        client.sync(app.name, app.namespace, {
          resources: [{ group, kind, namespace, name }],
          ...(prune ? { prune } : {}),
        }),
      ))
    ) {
      onChanged();
      push(<SyncStatus app={app} instance={instance} />);
    }
  }

  async function remove(options: DeleteOptions = {}) {
    const consequence = node.managed
      ? "It's in git, so the next sync brings it back."
      : parent
        ? `${parent.kind} ${parent.name} may replace it.`
        : "Nothing will bring it back.";
    const confirmed = await confirmChange(instance, {
      title: `Delete ${label}?`,
      message: [
        consequence,
        options.force ? "It's removed at once, without a graceful shutdown." : undefined,
        options.orphan ? "What it created is left running." : undefined,
      ]
        .filter(Boolean)
        .join(" "),
      action: "Delete",
    });
    if (
      confirmed &&
      (await runChange({ busy: "Deleting", done: `Deleting ${node.name}`, failed: "The delete was refused" }, () =>
        client.deleteResource(app, node, options),
      ))
    ) {
      onChanged();
    }
  }

  async function run(action: ResourceAction) {
    if (action.name === "restart") {
      await restart();
      return;
    }
    if (action.params.length > 0) {
      push(<ActionForm app={app} instance={instance} node={node} action={action} onChanged={onChanged} />);
      return;
    }
    const confirmed = await confirmChange(instance, { title: `${action.title} ${label}?`, action: action.title });
    if (
      confirmed &&
      (await runChange({ busy: action.title, done: `${action.title}: done`, failed: "The action was refused" }, () =>
        client.runAction(app, node, action.name),
      ))
    ) {
      onChanged();
    }
  }

  return { restart, syncOnly, remove, run };
}

/** The name kubectl takes, with its group when it has one: `deployment.apps`. */
function kubectlTarget(node: ResourceNode): string {
  const kind = [node.kind.toLowerCase(), node.group].filter(Boolean).join(".");
  const scope = node.namespace ? `-n ${node.namespace} ` : "";
  return `${scope}get ${kind} ${node.name}`;
}

export function ResourceActions({
  app,
  instance,
  node,
  parent,
  onChanged,
  showDetails = true,
  detailsOnly = false,
  onOpen,
}: Props) {
  const { push } = useNavigation();
  const client = makeClient(instance);
  const label = `${node.kind} ${node.name}`;
  const live = node.uid !== undefined;

  const { restart, syncOnly, remove } = useResourceChanges({ app, instance, node, parent, onChanged });

  const primary = (
    <>
      {onOpen ? <Action title="Open" icon={Icon.ArrowRight} onAction={onOpen} /> : null}
      {node.kind === "Application" && node.group === "argoproj.io" ? (
        <Action
          title="Open Application"
          icon={Icon.AppWindowGrid3x3}
          onAction={() => push(<LinkedApplication node={node} instance={instance} />)}
        />
      ) : null}
      {showDetails ? (
        <Action
          title="Show Details"
          icon={Icon.Eye}
          onAction={() =>
            push(<ResourceDetail app={app} instance={instance} node={node} parent={parent} onChanged={onChanged} />)
          }
        />
      ) : null}
    </>
  );
  if (detailsOnly) {
    return primary;
  }

  return (
    <>
      <ActionPanel.Section title={label}>
        {primary}
        {hasLogs(node) && live ? (
          <Action
            title="Show Logs"
            icon={Icon.Terminal}
            shortcut={{ modifiers: ["cmd"], key: "l" }}
            onAction={() => push(<LogsView app={app} instance={instance} node={node} />)}
          />
        ) : null}
        {node.managed ? (
          <Action
            title="Show Diff"
            icon={Icon.PlusMinusDivideMultiply}
            shortcut={{ modifiers: ["cmd"], key: "d" }}
            onAction={() =>
              push(
                <ResourceDiffView
                  appName={app.name}
                  appNamespace={app.namespace}
                  instance={instance}
                  resource={node.managed}
                />,
              )
            }
          />
        ) : null}
        {live ? (
          <Action
            title="Show Events"
            icon={Icon.Bell}
            shortcut={Keyboard.Shortcut.Common.Edit}
            onAction={() => push(<EventsList app={app} instance={instance} node={node} />)}
          />
        ) : null}
        {node.managed ? (
          <Action
            title="Show Manifest from Git"
            icon={Icon.Code}
            onAction={() => push(<ManifestView app={app} instance={instance} node={node} />)}
          />
        ) : null}
      </ActionPanel.Section>

      {instance.allowWrite ? (
        <ActionPanel.Section title="Change It">
          {canRestart(node) && live ? (
            <Action
              title="Restart"
              icon={Icon.RotateClockwise}
              shortcut={{ modifiers: ["cmd", "opt"], key: "r" }}
              onAction={() => void restart()}
            />
          ) : null}
          {live ? <ServerActions app={app} instance={instance} node={node} onChanged={onChanged} /> : null}
          {node.managed && !node.managed.hook ? (
            <Action
              title={node.managed.requiresPruning ? "Prune Only This" : "Sync Only This"}
              icon={Icon.Repeat}
              onAction={() => void syncOnly()}
            />
          ) : null}
          {live ? (
            <ActionPanel.Submenu title="Delete…" icon={Icon.Trash} shortcut={Keyboard.Shortcut.Common.Remove}>
              <Action
                title="Delete"
                icon={Icon.Trash}
                style={Action.Style.Destructive}
                onAction={() => void remove()}
              />
              <Action
                title="Delete at Once"
                icon={Icon.Bolt}
                style={Action.Style.Destructive}
                onAction={() => void remove({ force: true })}
              />
              <Action
                title="Delete but Keep What It Created"
                icon={Icon.Layers}
                style={Action.Style.Destructive}
                onAction={() => void remove({ orphan: true })}
              />
            </ActionPanel.Submenu>
          ) : null}
        </ActionPanel.Section>
      ) : null}

      <ActionPanel.Section>
        {node.urls.map((url) => (
          <Action.OpenInBrowser key={url} title={`Open ${url.replace(/^https?:\/\//, "")}`} url={url} />
        ))}
        <OpenInArgoAction
          instance={instance}
          path={client.resourcePath(app.name, app.namespace, node, "summary")}
          title={`Open ${node.kind} in Argo CD`}
        />
        <Action.CopyToClipboard title="Copy Name" content={node.name} />
        <Action.CopyToClipboard title="Copy Kubectl Command" content={`kubectl ${kubectlTarget(node)} -o yaml`} />
        {node.kind === "Pod" ? (
          <Action.CopyToClipboard
            title="Copy Kubectl Shell Command"
            content={`kubectl -n ${node.namespace} exec -it ${node.name} -- sh`}
          />
        ) : null}
        {node.images[0] ? <Action.CopyToClipboard title="Copy Image" content={node.images[0]} /> : null}
      </ActionPanel.Section>
    </>
  );
}

/** Whatever the server offers for this kind, asked for only when the menu opens. */
function ServerActions({ app, instance, node, onChanged }: Target) {
  const { run } = useResourceChanges({ app, instance, node, onChanged });
  const [actions, setActions] = useState<ResourceAction[] | Error | undefined>(undefined);
  const client = makeClient(instance);

  async function load() {
    try {
      setActions(await client.listActions(app, node));
    } catch (error) {
      setActions(error as Error);
    }
  }

  return (
    <ActionPanel.Submenu
      title="More Actions…"
      icon={Icon.Bolt}
      shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
      onOpen={() => void load()}
    >
      {Array.isArray(actions) ? (
        actions.length > 0 ? (
          actions.map((action) => (
            <Action key={action.name} title={action.title} icon={Icon.Bolt} onAction={() => void run(action)} />
          ))
        ) : (
          <Action title={`Argo CD Has No Actions for This ${node.kind}`} icon={Icon.MinusCircle} />
        )
      ) : (
        <Action title={actions ? actions.message : "Loading…"} icon={actions ? Icon.XMarkCircle : Icon.Clock} />
      )}
    </ActionPanel.Submenu>
  );
}

interface ActionFormProps extends Target {
  action: ResourceAction;
}

/** For an action that needs a value first, such as how many replicas to scale to. */
function ActionForm({ app, instance, node, action, onChanged }: ActionFormProps) {
  const { pop } = useNavigation();
  const [missing, setMissing] = useState<string | undefined>(undefined);

  async function submit(values: Record<string, string>) {
    const params = Object.fromEntries(action.params.map((name) => [name, (values[name] ?? "").trim()]));
    const empty = action.params.find((name) => !params[name]);
    setMissing(empty);
    if (empty) {
      return;
    }
    const confirmed = await confirmChange(instance, {
      title: `${action.title} ${node.kind} ${node.name}?`,
      message: `With ${Object.entries(params)
        .map(([name, value]) => `${name} set to ${value}`)
        .join(" and ")}.`,
      action: action.title,
    });
    if (
      confirmed &&
      (await runChange({ busy: action.title, done: `${action.title}: done`, failed: "The action was refused" }, () =>
        makeClient(instance).runAction(app, node, action.name, params),
      ))
    ) {
      pop();
      onChanged();
    }
  }

  return (
    <Form
      navigationTitle={`${action.title} ${node.name} on ${instance.name}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={action.title} icon={Icon.Bolt} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.Description title={node.kind} text={node.name} />
      {action.params.map((name) => (
        <Form.TextField key={name} id={name} title={name} error={missing === name ? "Needed" : undefined} />
      ))}
    </Form>
  );
}
