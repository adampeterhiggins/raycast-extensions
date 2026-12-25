/** Syncs or refreshes several applications on one instance. */

import { Action, ActionPanel, Form, Icon, Toast, showToast, useNavigation } from "@raycast/api";
import { useState } from "react";
import { buildSyncRequest, DEFAULT_SYNC_FORM } from "../lib/argocd/sync";
import type { AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { appKey } from "../lib/search/score";
import { confirmChange } from "./change";
import { makeClient } from "./deps";
import { healthIcon, syncIcon } from "./statusVisuals";

interface Props {
  instance: ArgoInstance;
  apps: AppSummary[];
  onChanged: () => void;
}

type Operation = "sync" | "refresh" | "hard";

const BUSY: Record<Operation, string> = { sync: "Starting", refresh: "Refreshing", hard: "Refreshing" };
const NAMED = 8;

export function BulkForm({ instance, apps, onChanged }: Props) {
  const { pop } = useNavigation();
  const [operation, setOperation] = useState<Operation>(instance.allowWrite ? "sync" : "refresh");
  const [chosen, setChosen] = useState<string[]>(
    apps.filter((app) => app.sync === "OutOfSync").map((app) => appKey(app)),
  );
  const [prune, setPrune] = useState(false);
  const [dryRun, setDryRun] = useState(false);

  async function submit() {
    const selected = apps.filter((app) => chosen.includes(appKey(app)));
    if (selected.length === 0) {
      await showToast({ style: Toast.Style.Failure, title: "Choose at least one application" });
      return;
    }
    if (operation === "sync" && !dryRun) {
      const names = selected.slice(0, NAMED).map((app) => app.name);
      const others = selected.length - names.length;
      const confirmed = await confirmChange(instance, {
        title: `Sync ${selected.length} application${selected.length === 1 ? "" : "s"}?`,
        message: `${names.join(", ")}${others > 0 ? ` and ${others} more` : ""}.${prune ? " Resources removed from git will be deleted." : ""}`,
        action: "Sync",
      });
      if (!confirmed) {
        return;
      }
    }

    const client = makeClient(instance);
    const toast = await showToast({ style: Toast.Style.Animated, title: BUSY[operation] });
    const failed: string[] = [];
    let reason = "";
    for (const [index, app] of selected.entries()) {
      toast.message = `${index + 1} of ${selected.length}`;
      try {
        if (operation === "sync") {
          await client.sync(app.name, app.namespace, buildSyncRequest({ ...DEFAULT_SYNC_FORM, prune, dryRun }));
        } else {
          await client.getApplication(app.name, app.namespace, operation === "hard" ? "hard" : "normal");
        }
      } catch (error) {
        failed.push(app.name);
        reason = (error as Error).message;
      }
    }
    onChanged();
    if (failed.length > 0) {
      toast.style = Toast.Style.Failure;
      toast.title = `${failed.length} of ${selected.length} failed`;
      toast.message = `${failed.join(", ")}: ${reason}`;
      setChosen(selected.filter((app) => failed.includes(app.name)).map(appKey));
      return;
    }
    toast.style = Toast.Style.Success;
    toast.title =
      operation === "sync"
        ? `Started ${selected.length} ${dryRun ? "dry runs" : "syncs"}`
        : `Refreshed ${selected.length}`;
    toast.message = undefined;
    pop();
  }

  return (
    <Form
      navigationTitle={`Several applications on ${instance.name} (${instance.env})`}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={operation === "sync" ? "Sync Applications" : "Refresh Applications"}
            icon={Icon.Repeat}
            onSubmit={submit}
          />
          <Action title="Choose All" icon={Icon.CheckCircle} onAction={() => setChosen(apps.map(appKey))} />
          <Action title="Choose None" icon={Icon.Circle} onAction={() => setChosen([])} />
        </ActionPanel>
      }
    >
      <Form.Dropdown id="operation" title="Do" value={operation} onChange={(value) => setOperation(value as Operation)}>
        {instance.allowWrite ? <Form.Dropdown.Item value="sync" title="Sync" /> : null}
        <Form.Dropdown.Item value="refresh" title="Refresh" />
        <Form.Dropdown.Item value="hard" title="Hard refresh" />
      </Form.Dropdown>
      <Form.TagPicker
        id="apps"
        title="Applications"
        info="Starts with the ones that are out of sync."
        value={chosen}
        onChange={setChosen}
      >
        {apps.map((app) => (
          <Form.TagPicker.Item
            key={appKey(app)}
            value={appKey(app)}
            title={app.name}
            icon={app.sync === "Synced" ? healthIcon(app.health) : syncIcon(app.sync)}
          />
        ))}
      </Form.TagPicker>
      {operation === "sync" ? (
        <>
          <Form.Checkbox
            id="prune"
            label="Prune"
            info="Deletes resources that are no longer in git."
            value={prune}
            onChange={setPrune}
          />
          <Form.Checkbox
            id="dryRun"
            label="Dry run"
            info="Changes nothing, so it isn't confirmed first."
            value={dryRun}
            onChange={setDryRun}
          />
        </>
      ) : null}
    </Form>
  );
}
