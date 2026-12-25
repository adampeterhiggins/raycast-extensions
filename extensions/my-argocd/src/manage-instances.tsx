import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
  Keyboard,
  type LaunchProps,
} from "@raycast/api";
import { createDeeplink } from "@raycast/utils";
import { randomUUID } from "node:crypto";
import { useCallback, useEffect, useState } from "react";
import { UNKNOWN_REACHABILITY, type Reachability } from "./lib/argocd/probe";
import { needsLogin } from "./lib/auth/session";
import { applyImport, describeImport } from "./lib/config/importInstances";
import {
  activePortForward,
  instanceAddress,
  removeInstance,
  upsertInstance,
  type ArgoInstance,
  type InstanceReference,
} from "./lib/config/instances";
import { InstanceForm } from "./ui/InstanceForm";
import {
  clearSecrets,
  clearSsoSession,
  isPortForwardRunning,
  probe,
  readApiToken,
  readSsoSession,
  stopPortForward,
  writeApiToken,
} from "./ui/deps";
import { loginToInstance } from "./ui/loginToInstance";
import { OpenInArgoAction } from "./ui/openInArgo";
import { loadInstances, loadReachability, saveInstances, saveReachability } from "./ui/storage";
import { environmentColor, reachabilityIcon, reachabilityText } from "./ui/statusVisuals";

interface ManageLaunchContext {
  /** Instances to add or update, from a deeplink. Confirmed before anything is saved. */
  importInstances?: unknown;
}

/** Opens Search Applications on one instance. Saved as a quicklink, it can have its own hotkey. */
function searchDeeplink(instance: ArgoInstance): string {
  const context: InstanceReference = { instanceId: instance.id, instanceName: instance.name };
  return createDeeplink({ command: "search-applications", context: { ...context } });
}

async function importInstances(existing: ArgoInstance[], input: unknown): Promise<ArgoInstance[]> {
  try {
    const { instances, imported } = applyImport(existing, input, () => randomUUID());
    const confirmed = await confirmAlert({
      title: imported.length === 1 ? "Import this instance?" : `Import these ${imported.length} instances?`,
      message: describeImport(existing, imported),
      icon: Icon.Download,
      primaryAction: { title: "Import" },
    });
    if (!confirmed) {
      return existing;
    }
    await saveInstances(instances);
    await showToast({ style: Toast.Style.Success, title: `Imported ${imported.map(({ name }) => name).join(", ")}` });
    return instances;
  } catch (error) {
    await showToast({ style: Toast.Style.Failure, title: "Nothing was imported", message: (error as Error).message });
    return existing;
  }
}

export default function ManageInstances({ launchContext }: LaunchProps<{ launchContext?: ManageLaunchContext }>) {
  const { push } = useNavigation();
  const [instances, setInstances] = useState<ArgoInstance[]>([]);
  const [reachability, setReachability] = useState<Record<string, Reachability>>({});
  /** Whether each single sign-on instance currently holds a session that still works or can be renewed. */
  const [signedIn, setSignedIn] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);

  const persist = useCallback(async (next: ArgoInstance[]) => {
    await saveInstances(next);
    setInstances(next);
  }, []);

  const refreshSessions = useCallback(async (targets: ArgoInstance[]) => {
    const entries = await Promise.all(
      targets
        .filter((instance) => instance.authMode === "sso")
        .map(async (instance) => {
          const session = await readSsoSession(instance.id).catch(() => undefined);
          return [instance.id, !needsLogin(session, Date.now())] as const;
        }),
    );
    setSignedIn(Object.fromEntries(entries));
  }, []);

  const checkAll = useCallback(async (targets: ArgoInstance[]) => {
    const results = await Promise.all(targets.map(async (instance) => [instance.id, await probe(instance)] as const));
    const map = Object.fromEntries(results);
    setReachability((current) => ({ ...current, ...map }));
    await saveReachability({ ...(await loadReachability()), ...map });
  }, []);

  useEffect(() => {
    void (async () => {
      let stored = await loadInstances();
      setInstances(stored);
      if (launchContext?.importInstances !== undefined) {
        stored = await importInstances(stored, launchContext.importInstances);
        setInstances(stored);
      }
      setReachability(await loadReachability());
      setLoading(false);
      await refreshSessions(stored);
      await checkAll(stored);
    })();
  }, [checkAll, refreshSessions, launchContext]);

  async function remove(instance: ArgoInstance) {
    const confirmed = await confirmAlert({
      title: `Remove ${instance.name}?`,
      message: "The extension stops querying it. Nothing changes on the Argo CD server itself.",
      icon: Icon.Trash,
      primaryAction: { title: "Remove", style: Alert.ActionStyle.Destructive },
    });
    if (!confirmed) {
      return;
    }
    await persist(removeInstance(instances, instance.id));
    // The stored credentials have no other owner, so they go with the instance.
    await clearSecrets(instance.id).catch(() => undefined);
    await stopPortForward(instance.id).catch(() => undefined);
    await showToast({ style: Toast.Style.Success, title: `Removed ${instance.name}` });
  }

  async function login(instance: ArgoInstance) {
    if (await loginToInstance(instance)) {
      await refreshSessions(instances);
      await checkAll([instance]);
    }
  }

  async function disconnect(instance: ArgoInstance) {
    const running = await isPortForwardRunning(instance.id);
    await stopPortForward(instance.id);
    await showToast({
      style: Toast.Style.Success,
      title: running ? `Disconnected ${instance.name}` : `${instance.name} was not connected`,
    });
  }

  async function signOut(instance: ArgoInstance) {
    await clearSsoSession(instance.id);
    await refreshSessions(instances);
    await showToast({ style: Toast.Style.Success, title: `Signed out of ${instance.name}` });
  }

  return (
    <List isLoading={loading} searchBarPlaceholder="Filter instances">
      <List.EmptyView
        icon={Icon.Plus}
        title="No Argo CD instance configured"
        description="Add each Argo CD you want to search, by its address or through a Kubernetes port forward."
        actions={
          <ActionPanel>
            <Action
              title="Add Instance"
              icon={Icon.Plus}
              onAction={() => push(<InstanceForm instances={instances} onSaved={persist} />)}
            />
          </ActionPanel>
        }
      />
      {instances.map((instance) => {
        const state = reachability[instance.id] ?? UNKNOWN_REACHABILITY;
        return (
          <List.Item
            key={instance.id}
            icon={reachabilityIcon(state)}
            title={instance.name}
            subtitle={instanceAddress(instance)}
            accessories={[
              { text: reachabilityText(state, activePortForward(instance) !== undefined) },
              {
                tag: {
                  value: instance.allowWrite ? "write enabled" : "read-only",
                  color: instance.allowWrite ? Color.Orange : Color.SecondaryText,
                },
              },
              { tag: { value: instance.env, color: environmentColor(instance.env) } },
              ...(instance.authMode === "sso"
                ? [
                    {
                      // Worth seeing before a request fails.
                      tag: {
                        value: signedIn[instance.id] ? "signed in" : "sign in needed",
                        color: signedIn[instance.id] ? Color.Green : Color.Orange,
                      },
                    },
                  ]
                : []),
              ...(instance.enabled ? [] : [{ tag: { value: "excluded", color: Color.SecondaryText } }]),
            ]}
            actions={
              <ActionPanel>
                <ActionPanel.Section>
                  <Action
                    title="Edit Instance"
                    icon={Icon.Pencil}
                    onAction={() => push(<InstanceForm instances={instances} editing={instance} onSaved={persist} />)}
                  />
                  <Action
                    title="Check Reachability"
                    icon={Icon.Network}
                    shortcut={{ modifiers: ["cmd"], key: "t" }}
                    onAction={() => void checkAll(instances)}
                  />
                  <Action
                    title={instance.enabled ? "Exclude from Searches" : "Include in Searches"}
                    icon={instance.enabled ? Icon.EyeDisabled : Icon.Eye}
                    onAction={() =>
                      void persist(upsertInstance(instances, { ...instance, enabled: !instance.enabled }))
                    }
                  />
                </ActionPanel.Section>
                <ActionPanel.Section title="Authentication">
                  {instance.authMode === "sso" ? (
                    <Action
                      title="Log in with Single Sign-On"
                      icon={Icon.Fingerprint}
                      onAction={() => void login(instance)}
                    />
                  ) : null}
                  {instance.authMode === "sso" ? (
                    <Action
                      title="Sign out"
                      icon={Icon.Logout}
                      style={Action.Style.Destructive}
                      onAction={() => void signOut(instance)}
                    />
                  ) : null}
                  {instance.authMode === "token" ? (
                    <Action
                      title="Set API Token"
                      icon={Icon.Key}
                      onAction={() => push(<TokenForm instance={instance} />)}
                    />
                  ) : null}
                  {instance.authMode === "token" ? (
                    <Action
                      title="Clear API Token"
                      icon={Icon.Trash}
                      style={Action.Style.Destructive}
                      onAction={async () => {
                        await clearSecrets(instance.id);
                        await showToast({ style: Toast.Style.Success, title: "Token removed" });
                      }}
                    />
                  ) : null}
                </ActionPanel.Section>
                <ActionPanel.Section>
                  <OpenInArgoAction instance={instance} title="Open Argo CD" />
                  <Action.CreateQuicklink
                    title="Create Quicklink for Instance"
                    icon={Icon.Link}
                    quicklink={{ name: `Argo CD: ${instance.name}`, link: searchDeeplink(instance) }}
                  />
                  {activePortForward(instance) ? (
                    <Action
                      title="Disconnect Port Forward"
                      icon={Icon.Plug}
                      onAction={() => void disconnect(instance)}
                    />
                  ) : null}
                  <Action
                    title="Add Instance"
                    icon={Icon.Plus}
                    shortcut={Keyboard.Shortcut.Common.New}
                    onAction={() => push(<InstanceForm instances={instances} onSaved={persist} />)}
                  />
                  <Action
                    title="Remove Instance"
                    icon={Icon.Trash}
                    style={Action.Style.Destructive}
                    shortcut={{ modifiers: ["ctrl"], key: "x" }}
                    onAction={() => void remove(instance)}
                  />
                </ActionPanel.Section>
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}

function TokenForm({ instance }: { instance: ArgoInstance }) {
  const { pop } = useNavigation();
  const [token, setToken] = useState("");
  const [hasExisting, setHasExisting] = useState(false);

  useEffect(() => {
    void readApiToken(instance.id)
      .then((existing: string | undefined) => setHasExisting(existing !== undefined))
      .catch(() => setHasExisting(false));
  }, [instance.id]);

  return (
    <Form
      navigationTitle={`API token for ${instance.name}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Store Token"
            icon={Icon.Key}
            onSubmit={async () => {
              const trimmed = token.trim();
              if (trimmed.length === 0) {
                await showToast({ style: Toast.Style.Failure, title: "The token is empty" });
                return;
              }
              try {
                // writeApiToken reads the value back before it returns, so reaching this toast
                // means the store really holds the token. That habit is inherited from a
                // keychain write that announced success having stored nothing.
                await writeApiToken(instance.id, trimmed);
              } catch (error) {
                await showToast({
                  style: Toast.Style.Failure,
                  title: "The token was not stored",
                  message: (error as Error).message,
                });
                return;
              }
              await showToast({ style: Toast.Style.Success, title: "Token stored" });
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title="Where it is stored"
        text={`In Raycast's encrypted storage, which only this extension can read.${
          hasExisting ? " A token is already stored for this instance and will be replaced." : ""
        }`}
      />
      <Form.PasswordField
        id="token"
        title="API token"
        placeholder="argocd account generate-token --account <name>"
        value={token}
        onChange={setToken}
      />
    </Form>
  );
}
