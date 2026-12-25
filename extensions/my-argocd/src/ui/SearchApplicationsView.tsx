import { Action, ActionPanel, Icon, List, Toast, showToast, useNavigation } from "@raycast/api";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  findInstance,
  instancesIn,
  type ArgoInstance,
  type Environment,
  type InstanceReference,
} from "../lib/config/instances";
import { STATE_FILTERS, inProject, parseQuery, projectsOf } from "../lib/search/filter";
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
const PROJECT_PREFIX = "project:";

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
  // On top of the scope, and never remembered: a filter left on from yesterday hides things.
  const [narrow, setNarrow] = useState<string | undefined>(undefined);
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
  const projects = useMemo(() => projectsOf(states.flatMap((state) => state.apps)), [states]);
  const filter = useMemo(() => {
    if (!narrow) return undefined;
    return narrow.startsWith(PROJECT_PREFIX) ? inProject(narrow.slice(PROJECT_PREFIX.length)) : parseQuery(narrow).test;
  }, [narrow]);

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
      filter={filter}
      searchBarAccessory={
        <List.Dropdown
          tooltip="Which applications to show"
          value={narrow ?? scope}
          onChange={(value) => {
            if (value.startsWith("is:") || value.startsWith(PROJECT_PREFIX)) {
              setNarrow(value);
              return;
            }
            setNarrow(undefined);
            setScope(value);
            if (value !== ENV_SCOPE) {
              void saveScope(value);
            }
          }}
        >
          <List.Dropdown.Section title="Instance">
            {env && (scope === ENV_SCOPE || inEnv.length > 1) ? (
              <List.Dropdown.Item value={ENV_SCOPE} title={`All ${env} instances`} icon={Icon.Globe} />
            ) : null}
            <List.Dropdown.Item value={ALL_SCOPE} title="All instances" icon={Icon.Globe} />
            {enabled.map((instance) => (
              <List.Dropdown.Item key={instance.id} value={instance.id} title={instance.name} icon={Icon.HardDrive} />
            ))}
          </List.Dropdown.Section>
          <List.Dropdown.Section title="State">
            {STATE_FILTERS.map(({ value, title }) => (
              <List.Dropdown.Item key={value} value={value} title={title} icon={Icon.Filter} />
            ))}
          </List.Dropdown.Section>
          <List.Dropdown.Section title="Project">
            {projects.map((project) => (
              <List.Dropdown.Item
                key={project}
                value={`${PROJECT_PREFIX}${project}`}
                title={project}
                icon={Icon.Folder}
              />
            ))}
          </List.Dropdown.Section>
        </List.Dropdown>
      }
    />
  );
}
