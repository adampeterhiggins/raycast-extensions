import { useState } from "react";
import {
  Action,
  ActionPanel,
  Alert,
  Color,
  confirmAlert,
  environment,
  Form,
  Icon,
  List,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { usePromise } from "@raycast/utils";
import {
  activePortForward,
  ConnectionMethod,
  deleteVault,
  getActiveVaultOrUndefined,
  importVaults,
  listVaults,
  LoginMethod,
  saveVault,
  setActiveVault,
  vaultAddress,
  VAULT_COLORS,
  VaultColor,
  vaultIcon,
  VaultImport,
  VaultInstance,
} from "../vaults";
import { clearVaultTokens, disconnectVault, getVaultNamespaceConfiguration, isVaultConnected } from "../utils";
import { describePortForward, isKubernetesName, isPort, PortForward } from "../port-forward";
import { VaultNamespace } from "./namespace";
import { VaultTree } from "./tree";

// Author from package.json, used to build deeplinks back into this extension
const EXTENSION_AUTHOR = "fonimus";

function vaultDeeplink(vault: VaultInstance): string {
  const context = encodeURIComponent(JSON.stringify({ vaultId: vault.id }));
  return `raycast://extensions/${EXTENSION_AUTHOR}/${environment.extensionName}/vault?launchContext=${context}`;
}

export function VaultHome() {
  return getVaultNamespaceConfiguration() === undefined ? <VaultNamespace /> : <VaultTree path={"/"} />;
}

export function VaultList() {
  const { push } = useNavigation();
  const { data, isLoading, revalidate } = usePromise(async () => {
    const vaults = await listVaults();
    const connected = await Promise.all(vaults.map(isVaultConnected));
    return { vaults, connectedIds: vaults.filter((_, index) => connected[index]).map(({ id }) => id) };
  });
  const { vaults = [], connectedIds = [] } = data ?? {};
  const activeVaultId = getActiveVaultOrUndefined()?.id;

  async function openVault(vault: VaultInstance) {
    await setActiveVault(vault);
    push(<VaultHome />);
  }

  async function removeVault(vault: VaultInstance) {
    if (
      await confirmAlert({
        title: `Delete ${vault.name}?`,
        message: "Its settings and favorites will be removed from this extension.",
        icon: Icon.Trash,
        primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
      })
    ) {
      await disconnectVault(vault);
      await deleteVault(vault.id);
      await showToast({ style: Toast.Style.Success, title: `Deleted ${vault.name}` });
      await revalidate();
    }
  }

  async function disconnect(vault: VaultInstance) {
    await disconnectVault(vault);
    await showToast({ style: Toast.Style.Success, title: `Disconnected ${vault.name}` });
    await revalidate();
  }

  const addVault = (
    <Action.Push
      icon={Icon.Plus}
      title="Add Vault"
      shortcut={{ modifiers: ["cmd"], key: "n" }}
      target={<VaultForm onSave={revalidate} />}
    />
  );

  return (
    <List isLoading={isLoading} navigationTitle="Vaults" searchBarPlaceholder="Search vaults">
      <List.EmptyView
        icon={Icon.Lock}
        title="No vaults configured"
        description="Add a Vault instance to get started"
        actions={<ActionPanel>{addVault}</ActionPanel>}
      />
      {vaults.map((vault) => (
        <List.Item
          key={vault.id}
          icon={vaultIcon(vault)}
          title={vault.name}
          subtitle={vaultAddress(vault)}
          accessories={[
            ...(connectedIds.includes(vault.id) ? [{ tag: { value: "connected", color: Color.Blue } }] : []),
            ...(!vault.enableWrite && !vault.enableDelete ? [{ tag: { value: "read-only", color: Color.Green } }] : []),
            ...(vault.enableDelete ? [{ tag: { value: "delete enabled", color: Color.Red } }] : []),
            { tag: vault.loginMethod },
            ...(vault.id === activeVaultId ? [{ icon: Icon.Checkmark, tooltip: "Current vault" }] : []),
          ]}
          actions={
            <ActionPanel>
              <Action icon={Icon.ArrowRight} title="Open Vault" onAction={() => openVault(vault)} />
              <Action.Push
                icon={Icon.Pencil}
                title="Edit Vault"
                shortcut={{ modifiers: ["cmd"], key: "e" }}
                target={<VaultForm vault={vault} onSave={revalidate} />}
              />
              {connectedIds.includes(vault.id) && (
                <Action
                  icon={Icon.Plug}
                  title="Disconnect Port Forward"
                  shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
                  onAction={() => disconnect(vault)}
                />
              )}
              {addVault}
              <Action.CreateQuicklink
                title="Create Quicklink for Vault"
                shortcut={{ modifiers: ["cmd", "shift"], key: "q" }}
                quicklink={{ name: `Vault: ${vault.name}`, link: vaultDeeplink(vault) }}
              />
              {/* The current vault backs the screens behind this one, so it can't be deleted from here */}
              {vault.id !== activeVaultId && (
                <Action
                  icon={Icon.Trash}
                  title="Delete Vault"
                  style={Action.Style.Destructive}
                  shortcut={{ modifiers: ["ctrl"], key: "x" }}
                  onAction={() => removeVault(vault)}
                />
              )}
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}

interface VaultFormValues {
  name: string;
  color: string;
  connection: string;
  url: string;
  protocol?: string;
  service?: string;
  kubernetesNamespace?: string;
  port?: string;
  kubeconfig?: string;
  context?: string;
  secretEngine: string;
  loginMethod: string;
  ldap?: string;
  password?: string;
  token?: string;
  technicalPaths?: string;
  favoriteNamespaces?: string;
  enableWrite: boolean;
  enableDelete: boolean;
}

type FormErrors = Partial<Record<keyof VaultFormValues, string>>;

export function VaultForm(props: { vault?: VaultInstance; onSave?: () => unknown }) {
  const { vault, onSave } = props;
  const { pop } = useNavigation();
  const [loginMethod, setLoginMethod] = useState<LoginMethod>(vault?.loginMethod ?? "oidc");
  const [connection, setConnection] = useState<ConnectionMethod>(vault?.connection ?? "direct");
  const [errors, setErrors] = useState<FormErrors>({});
  const usesPortForward = connection === "port-forward";

  async function submit(values: VaultFormValues) {
    const name = values.name.trim();
    const url = values.url.trim();
    const portForward: PortForward | undefined = usesPortForward
      ? {
          kubeconfig: values.kubeconfig?.trim() || undefined,
          context: values.context?.trim() || undefined,
          namespace: values.kubernetesNamespace?.trim() ?? "",
          service: values.service?.trim() ?? "",
          port: Number(values.port),
          protocol: values.protocol === "https" ? "https" : "http",
        }
      : vault?.portForward;

    const found: FormErrors = {};
    if (!name) {
      found.name = "Name is required";
    }
    if (!/^https?:\/\/.+/.test(url) && !(usesPortForward && !url)) {
      found.url = "Enter a URL like https://vault.example.com";
    }
    if (usesPortForward && portForward) {
      if (!isKubernetesName(portForward.namespace)) {
        found.kubernetesNamespace = "Enter the service's namespace";
      }
      if (!isKubernetesName(portForward.service)) {
        found.service = "Enter the service's name";
      }
      if (!isPort(portForward.port)) {
        found.port = "Enter a port, usually 8200";
      }
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    const saved = await saveVault({
      id: vault?.id,
      name,
      color: values.color as VaultColor,
      url,
      connection,
      portForward,
      secretEngine: values.secretEngine.trim() || "secret",
      loginMethod: values.loginMethod as LoginMethod,
      ldap: values.ldap?.trim() || undefined,
      password: values.password || undefined,
      token: values.token || undefined,
      technicalPaths: values.technicalPaths?.trim() || undefined,
      favoriteNamespaces: values.favoriteNamespaces?.trim() || undefined,
      enableWrite: values.enableWrite,
      enableDelete: values.enableDelete,
    });
    if (
      vault &&
      ((["loginMethod", "ldap", "password", "token"] as const).some((field) => vault[field] !== saved[field]) ||
        vault.url !== saved.url ||
        JSON.stringify(activePortForward(vault)) !== JSON.stringify(activePortForward(saved)))
    ) {
      await disconnectVault(vault);
      await clearVaultTokens(saved);
    }
    await showToast({ style: Toast.Style.Success, title: `Saved ${saved.name}` });
    await onSave?.();
    pop();
  }

  function errorProps(field: keyof VaultFormValues) {
    return { error: errors[field], onChange: () => setErrors((current) => ({ ...current, [field]: undefined })) };
  }

  return (
    <Form
      navigationTitle={vault ? `Edit ${vault.name}` : "Add Vault"}
      actions={
        <ActionPanel>
          <Action.SubmitForm icon={Icon.Check} title="Save Vault" onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.TextField id="name" title="Name" placeholder="Prod" defaultValue={vault?.name} {...errorProps("name")} />
      <Form.Dropdown id="color" title="Color" defaultValue={vault?.color ?? "blue"}>
        {Object.entries(VAULT_COLORS).map(([key, color]) => (
          <Form.Dropdown.Item
            key={key}
            value={key}
            title={key[0].toUpperCase() + key.slice(1)}
            icon={{ source: Icon.CircleFilled, tintColor: color }}
          />
        ))}
      </Form.Dropdown>
      <Form.Separator />
      <Form.Dropdown
        id="connection"
        title="Connection"
        value={connection}
        onChange={(value) => setConnection(value as ConnectionMethod)}
      >
        <Form.Dropdown.Item value="direct" title="Direct" />
        <Form.Dropdown.Item value="port-forward" title="Kubernetes Port Forward" />
      </Form.Dropdown>
      <Form.TextField
        id="url"
        title={usesPortForward ? "Vault URL (optional)" : "Vault URL"}
        info={usesPortForward ? "Not used while the connection is a port forward" : undefined}
        placeholder="https://vault.example.com"
        defaultValue={vault?.url}
        {...errorProps("url")}
      />
      {usesPortForward && (
        <>
          <Form.TextField
            id="service"
            title="Service"
            placeholder="vault-active"
            defaultValue={vault?.portForward?.service}
            {...errorProps("service")}
          />
          <Form.TextField
            id="kubernetesNamespace"
            title="Kubernetes Namespace"
            placeholder="vault"
            defaultValue={vault?.portForward?.namespace}
            {...errorProps("kubernetesNamespace")}
          />
          <Form.TextField
            id="port"
            title="Service Port"
            defaultValue={String(vault?.portForward?.port ?? 8200)}
            {...errorProps("port")}
          />
          <Form.Dropdown
            id="protocol"
            title="Protocol"
            info="What Vault speaks inside the cluster. HTTPS needs a certificate that is valid for 127.0.0.1."
            defaultValue={vault?.portForward?.protocol ?? "http"}
          >
            <Form.Dropdown.Item value="http" title="HTTP" />
            <Form.Dropdown.Item value="https" title="HTTPS" />
          </Form.Dropdown>
          <Form.TextField
            id="kubeconfig"
            title="Kubeconfig File"
            info="Leave empty to use ~/.kube/config"
            placeholder="~/.kube/config"
            defaultValue={vault?.portForward?.kubeconfig}
          />
          <Form.TextField
            id="context"
            title="Kubernetes Context"
            info="Leave empty to use the kubeconfig's current context"
            defaultValue={vault?.portForward?.context}
          />
        </>
      )}
      <Form.Separator />
      <Form.TextField
        id="secretEngine"
        title="Secret Engine"
        info="Used only if not set by the 'List Engines' action"
        defaultValue={vault?.secretEngine ?? "secret"}
      />
      <Form.Separator />
      <Form.Dropdown
        id="loginMethod"
        title="Login Method"
        value={loginMethod}
        onChange={(value) => setLoginMethod(value as LoginMethod)}
      >
        <Form.Dropdown.Item value="oidc" title="Oidc" />
        <Form.Dropdown.Item value="ldap" title="Ldap" />
        <Form.Dropdown.Item value="token" title="Token" />
      </Form.Dropdown>
      {loginMethod === "ldap" && (
        <>
          <Form.TextField id="ldap" title="Ldap" info="Ldap identifier" defaultValue={vault?.ldap} />
          <Form.PasswordField id="password" title="Password" defaultValue={vault?.password} />
        </>
      )}
      {loginMethod === "token" && <Form.PasswordField id="token" title="Token" defaultValue={vault?.token} />}
      <Form.Separator />
      <Form.TextField
        id="technicalPaths"
        title="Technical Paths"
        info="Technical paths to hide, separated by space"
        defaultValue={vault?.technicalPaths}
      />
      <Form.TextField
        id="favoriteNamespaces"
        title="Favorite Namespaces"
        info="Favorite namespaces, separated by space (for easy switch)"
        defaultValue={vault?.favoriteNamespaces}
      />
      <Form.Checkbox id="enableWrite" label="Enable write" defaultValue={vault?.enableWrite ?? true} />
      <Form.Checkbox id="enableDelete" label="Enable delete" defaultValue={vault?.enableDelete ?? false} />
    </Form>
  );
}

// A kubeconfig can run commands to sign in, so show which one would be used
function describeImportedForward(portForward: PortForward): string {
  return `${describePortForward(portForward)} using ${portForward.kubeconfig ?? "~/.kube/config"}`;
}

// Deeplinks can come from anywhere, so show what would be imported and wait for the user to confirm
export function VaultImportConfirmation(props: { vaults: VaultImport[] }) {
  const { push } = useNavigation();

  async function confirmImport() {
    try {
      const imported = await importVaults(props.vaults);
      // An import can change how a vault is reached, so don't send it a login from before
      await Promise.all(imported.filter(activePortForward).map(clearVaultTokens));
      await showToast({ style: Toast.Style.Success, title: `Imported ${imported.map(({ name }) => name).join(", ")}` });
      push(<VaultList />);
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: "Could not import vaults", message: String(error) });
    }
  }

  return (
    <List navigationTitle="Import Vaults" searchBarPlaceholder="Review the vaults to import">
      <List.Section title={`Import ${props.vaults.length} vault${props.vaults.length === 1 ? "" : "s"}?`}>
        {props.vaults.map((vault, index) => (
          <List.Item
            key={`${vault.url}-${index}`}
            icon={{ source: Icon.CircleFilled, tintColor: VAULT_COLORS[vault.color ?? "blue"] ?? Color.Blue }}
            title={String(vault.name)}
            subtitle={vault.portForward ? describeImportedForward(vault.portForward) : String(vault.url)}
            accessories={[
              ...(vault.enableWrite === false ? [{ tag: { value: "read-only", color: Color.Green } }] : []),
              { tag: vault.loginMethod ?? "oidc" },
            ]}
            actions={
              <ActionPanel>
                <Action icon={Icon.Download} title="Import Vaults" onAction={confirmImport} />
                <Action.Push icon={Icon.XMarkCircle} title="Cancel" target={<VaultList />} />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}
