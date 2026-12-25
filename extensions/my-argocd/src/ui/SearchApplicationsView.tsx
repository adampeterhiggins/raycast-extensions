import { Action, ActionPanel, Icon, List, Toast, showToast, useNavigation } from "@raycast/api";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  findInstance,
  instancesIn,
  type ArgoInstance,
  type Environment,
  type InstanceReference,
} from "../lib/config/instances";
import { InstanceForm } from "./InstanceForm";
import { ApplicationListView } from "./ApplicationListView";
import { openManageInstances } from "./launch";
import { loginToInstance } from "./loginToInstance";
import { readPreferences } from "./preferences";
import { loadInstances, loadRecentKeys, loadScope, saveInstances, saveScope } from "./storage";
import { useApplications } from "./useApplications";
import { useAutoLogin } from "./useAutoLogin";

const ALL_SCOPE = "all";
/** Every instance in the environment whose own command this is. */
const ENV_SCOPE = "environment";

interface Props {
  /** Set by a quicklink, which opens one instance. */
  reference?: InstanceReference;
  /** Set by an environment's own command. */
  env?: Environment;
}

export function SearchApplicationsView({ reference, env }: Props) {
  const { push } = useNavigation();
  const [instances, setInstances] = useState<ArgoInstance[]>([]);
  const [recentKeys, setRecentKeys] = useState<string[]>([]);
  const [scope, setScope] = useState(ALL_SCOPE);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void (async () => {
      const [stored, recents, savedScope] = await Promise.all([loadInstances(), loadRecentKeys(), loadScope()]);
      setInstances(stored);
      setRecentKeys(recents);
      // A shortcut picks what to search for this launch only, and leaves the remembered choice alone.
      const wanted = reference && findInstance(stored, reference);
      if (env) {
        const [only, ...others] = instancesIn(stored, env);
        setScope(only && others.length === 0 ? only.id : ENV_SCOPE);
      } else {
        setScope(wanted?.enabled ? wanted.id : savedScope);
      }
      setReady(true);
      // With no instances at all, the empty view already says what to do.
      if (reference && stored.length > 0 && !wanted?.enabled) {
        await showToast({
          style: Toast.Style.Failure,
          title: `${wanted?.name ?? reference.instanceName ?? "That instance"} is not available`,
          message: wanted ? "It is excluded from searches." : "Create its shortcut again from Manage Instances.",
        });
      }
    })();
  }, [reference, env]);

  const enabled = useMemo(() => instances.filter((instance) => instance.enabled), [instances]);
  const inEnv = useMemo(() => (env ? instancesIn(instances, env) : []), [instances, env]);
  const scoped = useMemo(() => {
    if (scope === ALL_SCOPE) return enabled;
    if (scope === ENV_SCOPE) return inEnv;
    return enabled.filter((instance) => instance.id === scope);
  }, [enabled, inEnv, scope]);

  const { states, loading, refresh } = useApplications(scoped);
  useAutoLogin(states, refresh);
  const { maxResults } = readPreferences();

  // An environment's own command only offers that environment, so its menu is free for filters.
  const scopeChoices = useMemo(() => {
    const offered = env ? inEnv : enabled;
    if (offered.length < 2) {
      return [];
    }
    return [
      env
        ? { value: ENV_SCOPE, title: `All ${env} instances`, icon: Icon.Globe }
        : { value: ALL_SCOPE, title: "All instances", icon: Icon.Globe },
      ...offered.map((instance) => ({ value: instance.id, title: instance.name, icon: Icon.HardDrive })),
    ];
  }, [env, inEnv, enabled]);

  const login = useCallback(
    async (instance: ArgoInstance) => {
      if (await loginToInstance(instance)) {
        refresh(instance.id);
      }
    },
    [refresh],
  );

  if (ready && instances.length === 0) {
    return (
      <List>
        <List.EmptyView
          icon={Icon.Plus}
          title="No ArgoCD instance configured"
          description="Add one, then search every instance at once from here."
          actions={
            <ActionPanel>
              <Action
                title="Add Instance"
                icon={Icon.Plus}
                onAction={() =>
                  push(
                    <InstanceForm
                      instances={instances}
                      onSaved={async (next) => {
                        await saveInstances(next);
                        setInstances(next);
                      }}
                    />,
                  )
                }
              />
            </ActionPanel>
          }
        />
      </List>
    );
  }

  // Falling back to another environment here would show the wrong applications under this name.
  if (ready && env && inEnv.length === 0) {
    const excluded = instances.some((instance) => instance.env === env);
    return (
      <List>
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title={excluded ? `Every ${env} instance is excluded from searches` : `No instance is marked as ${env}`}
          description={
            excluded
              ? "Include one from Manage Instances."
              : "Add one, or change an instance's environment, in Manage Instances."
          }
          actions={
            <ActionPanel>
              <Action title="Manage Instances" icon={Icon.Gear} onAction={() => void openManageInstances()} />
            </ActionPanel>
          }
        />
      </List>
    );
  }

  return (
    <ApplicationListView
      states={states}
      loading={!ready || loading}
      limit={maxResults}
      recentKeys={recentKeys}
      onRefresh={refresh}
      onLogin={(instance) => void login(instance)}
      scope={
        scopeChoices.length === 0
          ? undefined
          : {
              value: scope,
              choices: scopeChoices,
              onChange: (value) => {
                setScope(value);
                if (!env) {
                  void saveScope(value);
                }
              },
            }
      }
    />
  );
}
