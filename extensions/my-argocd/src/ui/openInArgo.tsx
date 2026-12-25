/**
 * Opens or copies a page of an instance's web UI.
 *
 * For an instance behind a port forward the address isn't known in advance: the local port
 * changes, and which address the web UI accepts a sign-in on is up to the server. So it is worked
 * out when the action runs.
 */

import { Action, Clipboard, Icon, Keyboard, Toast, open, showToast } from "@raycast/api";
import { fetchServerUrl } from "../lib/argocd/settings";
import { fixedLocalPort } from "../lib/auth/endpoints";
import { activePortForward, type ArgoInstance } from "../lib/config/instances";
import { answersAsArgo } from "../lib/argocd/probe";
import { getBaseUrl, holdPortForward } from "./deps";

const PUBLIC_CHECK_MS = 3_000;

async function webBaseUrl(instance: ArgoInstance): Promise<string> {
  if (!activePortForward(instance)) {
    return instance.baseUrl;
  }
  const baseUrl = await getBaseUrl(instance);
  const serverUrl = await fetchServerUrl(baseUrl, { fetch: globalThis.fetch });
  const localPort = fixedLocalPort(serverUrl);
  if (serverUrl && localPort !== undefined) {
    // The server is set up to be opened on this port, and only signs people in there.
    await getBaseUrl(instance, localPort);
    holdPortForward(instance);
    return serverUrl;
  }
  if (serverUrl && (await answersAsArgo(serverUrl, { fetch: globalThis.fetch, timeoutMs: PUBLIC_CHECK_MS }))) {
    return serverUrl;
  }
  holdPortForward(instance);
  return baseUrl;
}

async function run(instance: ArgoInstance, action: (baseUrl: string) => Promise<unknown>): Promise<void> {
  try {
    await action(await webBaseUrl(instance));
  } catch (error) {
    await showToast({
      style: Toast.Style.Failure,
      title: `Could not reach ${instance.name}`,
      message: (error as Error).message,
    });
  }
}

export function openInArgo(instance: ArgoInstance, path = ""): Promise<void> {
  return run(instance, (baseUrl) => open(`${baseUrl}${path}`));
}

interface Props {
  instance: ArgoInstance;
  path?: string;
  title?: string;
}

export function OpenInArgoAction({ instance, path, title = "Open in Argo CD" }: Props) {
  return <Action title={title} icon={Icon.Globe} onAction={() => void openInArgo(instance, path)} />;
}

export function CopyArgoUrlAction({ instance, path = "" }: Props) {
  return (
    <Action
      title="Copy Argo CD URL"
      icon={Icon.Clipboard}
      shortcut={Keyboard.Shortcut.Common.Copy}
      onAction={() =>
        void run(instance, async (baseUrl) => {
          await Clipboard.copy(`${baseUrl}${path}`);
          await showToast({ style: Toast.Style.Success, title: "Copied the URL" });
        })
      }
    />
  );
}
