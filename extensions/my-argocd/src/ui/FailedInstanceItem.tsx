/**
 * The row that says why an instance has no fresh results, with the action that fixes it. The
 * empty view can't do this once any other instance has something to show.
 */

import { Action, ActionPanel, Color, Icon, List } from "@raycast/api";
import { AuthError } from "../lib/auth/provider";
import type { ArgoInstance } from "../lib/config/instances";
import { openManageInstances } from "./launch";

interface Props {
  instance: ArgoInstance;
  error: Error;
  onLogin: (instance: ArgoInstance) => void;
  onRetry: () => void;
}

export function FailedInstanceItem({ instance, error, onLogin, onRetry }: Props) {
  const needsAuth = error instanceof AuthError;
  const title = needsAuth
    ? instance.authMode === "token"
      ? `Set the API Token for ${instance.name}`
      : `Sign in to ${instance.name}`
    : `Could not load ${instance.name}`;
  return (
    <List.Item
      icon={{ source: needsAuth ? Icon.Key : Icon.Warning, tintColor: Color.Orange }}
      title={title}
      subtitle={{ value: error.message, tooltip: error.message }}
      actions={
        <ActionPanel>
          {!needsAuth ? null : instance.authMode === "token" ? (
            <Action title={title} icon={Icon.Key} onAction={() => void openManageInstances()} />
          ) : (
            <Action title={title} icon={Icon.Fingerprint} onAction={() => onLogin(instance)} />
          )}
          <Action title="Try Again" icon={Icon.ArrowClockwise} onAction={onRetry} />
          <Action title="Manage Instances" icon={Icon.Gear} onAction={() => void openManageInstances()} />
        </ActionPanel>
      }
    />
  );
}
