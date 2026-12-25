import { Action, ActionPanel, Form, Icon, useNavigation } from "@raycast/api";
import { randomUUID } from "node:crypto";
import { useState } from "react";
import {
  ValidationError,
  upsertInstance,
  validateInstance,
  type ArgoInstance,
  type AuthMode,
  type Connection,
  type Environment,
} from "../lib/config/instances";
import type { PortForward } from "../lib/kube/portForward";

interface Props {
  instances: ArgoInstance[];
  editing?: ArgoInstance;
  onSaved: (instances: ArgoInstance[]) => Promise<void>;
}

export function InstanceForm({ instances, editing, onSaved }: Props) {
  const { pop } = useNavigation();
  const [name, setName] = useState(editing?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? "");
  const [env, setEnv] = useState<Environment>(editing?.env ?? "dev");
  const [authMode, setAuthMode] = useState<AuthMode>(editing?.authMode ?? "sso");
  const [connection, setConnection] = useState<Connection>(editing?.connection ?? "direct");
  const [service, setService] = useState(editing?.portForward?.service ?? "argocd-server");
  const [namespace, setNamespace] = useState(editing?.portForward?.namespace ?? "argocd");
  const [port, setPort] = useState(String(editing?.portForward?.port ?? 80));
  const [protocol, setProtocol] = useState<PortForward["protocol"]>(editing?.portForward?.protocol ?? "http");
  const [kubeconfig, setKubeconfig] = useState(editing?.portForward?.kubeconfig ?? "");
  const [context, setContext] = useState(editing?.portForward?.context ?? "");
  const [connectorId, setConnectorId] = useState(editing?.connectorId ?? "");
  const [renewInBackground, setRenewInBackground] = useState(editing?.renewInBackground ?? false);
  const [allowWrite, setAllowWrite] = useState(editing?.allowWrite ?? true);
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  const forwarded = connection === "port-forward";

  async function submit() {
    setErrors({});
    try {
      const instance = validateInstance(
        {
          ...(editing ? { id: editing.id } : {}),
          name,
          baseUrl: forwarded ? editing?.baseUrl : baseUrl,
          connection,
          portForward: forwarded
            ? {
                service: service.trim(),
                namespace: namespace.trim(),
                port: Number(port),
                protocol,
                kubeconfig: kubeconfig.trim(),
                context: context.trim(),
              }
            : editing?.portForward,
          env,
          authMode,
          connectorId,
          renewInBackground,
          allowWrite,
          enabled,
        },
        instances,
        () => randomUUID(),
      );
      // A credential invalidated by this edit is dropped by saveInstances, which is the one
      // function every write goes through. Doing it here covered this form and nothing else.
      await onSaved(upsertInstance(instances, instance));
      pop();
    } catch (error) {
      if (error instanceof ValidationError) {
        setErrors({ [error.field]: error.message });
        return;
      }
      throw error;
    }
  }

  return (
    <Form
      navigationTitle={editing ? `Edit ${editing.name}` : "Add an Argo CD instance"}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={editing ? "Save Instance" : "Add Instance"} icon={Icon.Check} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title="Name"
        placeholder="prod-tooling"
        info="How this instance is labelled in the search results."
        value={name}
        error={errors.name}
        onChange={setName}
      />
      <Form.Dropdown
        id="connection"
        title="Connection"
        value={connection}
        onChange={(value) => setConnection(value as Connection)}
      >
        <Form.Dropdown.Item value="direct" title="Direct" icon={Icon.Globe} />
        <Form.Dropdown.Item value="port-forward" title="Kubernetes Port Forward" icon={Icon.Plug} />
      </Form.Dropdown>
      {forwarded ? (
        <>
          <Form.TextField
            id="service"
            title="Service"
            placeholder="argocd-server"
            info="The extension runs kubectl port-forward to this service when it needs it, and stops it after 30 minutes without use."
            value={service}
            error={errors.service}
            onChange={setService}
          />
          <Form.TextField id="namespace" title="Namespace" value={namespace} onChange={setNamespace} />
          <Form.TextField id="port" title="Service Port" value={port} onChange={setPort} />
          <Form.Dropdown
            id="protocol"
            title="Protocol"
            info="HTTP when Argo CD runs with server.insecure. HTTPS needs a certificate this Mac trusts for 127.0.0.1."
            value={protocol}
            onChange={(value) => setProtocol(value as PortForward["protocol"])}
          >
            <Form.Dropdown.Item value="http" title="HTTP" />
            <Form.Dropdown.Item value="https" title="HTTPS" />
          </Form.Dropdown>
          <Form.TextField
            id="kubeconfig"
            title="Kubeconfig"
            placeholder="~/.kube/config"
            info="Leave empty for kubectl's default."
            value={kubeconfig}
            onChange={setKubeconfig}
          />
          <Form.TextField
            id="context"
            title="Context"
            info="Leave empty for the kubeconfig's current context. That can change, so name one if the file holds several clusters."
            value={context}
            onChange={setContext}
          />
        </>
      ) : (
        <Form.TextField
          id="baseUrl"
          title="Server URL"
          placeholder="https://argocd.example.com"
          info="The base URL of the Argo CD web UI. https only."
          value={baseUrl}
          error={errors.baseUrl}
          onChange={setBaseUrl}
        />
      )}
      <Form.Dropdown id="env" title="Environment" value={env} onChange={(value) => setEnv(value as Environment)}>
        <Form.Dropdown.Item value="prod" title="Production" icon={Icon.Warning} />
        <Form.Dropdown.Item value="preprod" title="Pre-production" />
        <Form.Dropdown.Item value="canary" title="Canary" />
        <Form.Dropdown.Item value="dev" title="Development" />
      </Form.Dropdown>
      <Form.Dropdown
        id="authMode"
        title="Authentication"
        value={authMode}
        onChange={(value) => setAuthMode(value as AuthMode)}
        info="Single sign-on uses your own identity and permissions. An API token carries its account's instead."
      >
        <Form.Dropdown.Item value="sso" title="Single sign-on" icon={Icon.Fingerprint} />
        <Form.Dropdown.Item value="token" title="API token" icon={Icon.Key} />
      </Form.Dropdown>
      {authMode === "sso" ? (
        <>
          <Form.TextField
            id="connectorId"
            title="Dex Connector"
            placeholder="Optional, for example github"
            info="Goes straight to one sign-in method when the server's bundled Dex offers several. Leave empty to choose in the browser."
            value={connectorId}
            error={errors.connectorId}
            onChange={setConnectorId}
          />
          <Form.Checkbox
            id="renewInBackground"
            label="Renew in the background on servers that use Dex"
            info="Dex keeps one renewable session per person, shared with the argocd CLI. With this on, signing in here ends the CLI's, and signing in with the CLI ends this one. Off, you sign in again when the session expires, usually once a day. Other providers always renew."
            value={renewInBackground}
            onChange={setRenewInBackground}
          />
        </>
      ) : null}
      <Form.Separator />
      <Form.Checkbox
        id="allowWrite"
        label="Allow sync and other write operations"
        value={allowWrite}
        onChange={setAllowWrite}
        info="When off, the sync actions are hidden and the client refuses any write. When on, each sync still asks for confirmation."
      />
      <Form.Checkbox
        id="enabled"
        label="Include in searches"
        value={enabled}
        onChange={setEnabled}
        info="Turn off to keep the instance configured without querying it."
      />
    </Form>
  );
}
