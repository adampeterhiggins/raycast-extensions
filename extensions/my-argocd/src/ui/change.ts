/** The two halves of every change: asking first, and reporting what happened. */

import { Alert, Icon, Toast, confirmAlert, showToast } from "@raycast/api";
import type { ArgoInstance } from "../lib/config/instances";

interface Question {
  title: string;
  message?: string;
  action: string;
}

/** Names the instance and its environment every time, because that is the mistake to catch. */
export function confirmChange(instance: ArgoInstance, { title, message, action }: Question): Promise<boolean> {
  const where =
    instance.env === "prod" ? `This is production, on ${instance.name}.` : `On ${instance.name} (${instance.env}).`;
  return confirmAlert({
    title,
    message: [where, message].filter(Boolean).join(" "),
    icon: Icon.Warning,
    primaryAction: { title: action, style: Alert.ActionStyle.Destructive },
  });
}

/** Resolves to whether it worked, so the caller only moves on when it did. */
export async function runChange(
  titles: { busy: string; done: string; failed: string },
  change: () => Promise<unknown>,
) {
  const toast = await showToast({ style: Toast.Style.Animated, title: titles.busy });
  try {
    await change();
    toast.style = Toast.Style.Success;
    toast.title = titles.done;
    return true;
  } catch (error) {
    toast.style = Toast.Style.Failure;
    toast.title = titles.failed;
    toast.message = (error as Error).message;
    return false;
  }
}
