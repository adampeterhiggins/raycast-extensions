/**
 * The one place that signs in to an instance, so every view reports it the same way.
 */

import { Toast, showToast } from "@raycast/api";
import { instanceHost, type ArgoInstance } from "../lib/config/instances";
import { writeSsoSession } from "./deps";
import { loginWithSso } from "./oidcLogin";

/**
 * The login in progress, if any. Every browser login listens on the same loopback port, so a
 * second one started while the first waits for the browser fails with "port in use". The
 * automatic sign-in after an expiry and the manual action can both start one, so they share it.
 */
let inFlight: { instanceId: string; result: Promise<boolean> } | undefined;

/**
 * Runs the login the instance's mode calls for and reports it in a toast. Resolves true when
 * the caller should refresh, false when nothing was attempted.
 */
export function loginToInstance(instance: ArgoInstance): Promise<boolean> {
  if (inFlight) {
    if (inFlight.instanceId === instance.id) {
      return inFlight.result;
    }
    return showToast({
      style: Toast.Style.Failure,
      title: "Another sign-in is in progress",
      message: "Finish it in your browser, then try again.",
    }).then(() => false);
  }

  const result = runLogin(instance).finally(() => {
    inFlight = undefined;
  });
  inFlight = { instanceId: instance.id, result };
  return result;
}

async function runLogin(instance: ArgoInstance): Promise<boolean> {
  const host = instanceHost(instance);

  if (instance.authMode === "token") {
    await showToast({
      style: Toast.Style.Failure,
      title: `${host} uses an API token`,
      message: "Set it from Manage Instances; there is no interactive sign-in for this mode.",
    });
    return false;
  }

  const toast = await showToast({
    style: Toast.Style.Animated,
    title: `Signing in to ${host}`,
    message: "Finish the sign-in in your browser.",
  });

  try {
    await writeSsoSession(instance.id, await loginWithSso(instance));
    toast.style = Toast.Style.Success;
    toast.title = `Signed in to ${host}`;
    toast.message = undefined;
    return true;
  } catch (error) {
    toast.style = Toast.Style.Failure;
    toast.title = "Sign-in did not complete";
    toast.message = (error as Error).message;
    return false;
  }
}
