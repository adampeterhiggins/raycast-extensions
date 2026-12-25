/**
 * What rows say on the right. Raycast has no columns: it sets these against the right edge, one after
 * another. So the last one is always there and as wide on every row, which lines up the one before it.
 */

import { Color, type List } from "@raycast/api";
import { problemOf, type ResourceNode, type ResourceSummary } from "../lib/argocd/tree";
import { ageSince, statusDot } from "./statusVisuals";

/** As wide as a digit. Raycast would trim an ordinary space. */
const FIGURE_SPACE = "\u2007";

function age(verb: string, iso: string): List.Item.Accessory {
  return { text: ageSince(iso), tooltip: `${verb} ${new Date(iso).toLocaleString()}` };
}

function ratio(text: string, unit: string, width: number, short: boolean): List.Item.Accessory {
  const value = `${text.padStart(width, FIGURE_SPACE)} ${unit}`;
  return { text: short ? { value, color: Color.Orange } : value };
}

function podRatio({ pods }: ResourceSummary): string {
  return pods ? `${pods.ready}/${pods.total}` : "";
}

/** The widest pod count in a list, for the others to match. */
export function podWidth(summaries: Iterable<ResourceSummary>): number {
  return Math.max(0, ...[...summaries].map((summary) => podRatio(summary).length));
}

/** The few facts that decide whether to open it: what is wrong, its last change, and its pods. */
export function summaryAccessories(summary: ResourceSummary, width = 0): List.Item.Accessory[] {
  const { node, pods, updatedAt, problem } = summary;
  const out: List.Item.Accessory[] = [];
  const state = problem ?? (node.health === "Healthy" ? undefined : node.health);
  if (state) {
    out.push({ tag: { value: state, color: statusDot(node.health, problem).tintColor }, tooltip: node.healthMessage });
  }
  if (updatedAt) {
    out.push(age(node.kind === "CronJob" ? "Last ran" : "Last updated", updatedAt));
  }
  if (pods) {
    out.push(ratio(podRatio(summary), "pods", width, pods.ready < pods.total));
  }
  return out;
}

export function partAccessories(node: ResourceNode): List.Item.Accessory[] {
  const out: List.Item.Accessory[] = [];
  const { "Restart Count": restarts, "Status Reason": status, Containers: containers } = node.info;
  const problem = problemOf(node);
  const state = problem ?? (status === "Running" || node.health === "Healthy" ? undefined : (status ?? node.health));
  if (state) {
    out.push({
      tag: { value: state, color: problem ? Color.Red : Color.SecondaryText },
      tooltip: node.healthMessage,
    });
  }
  if (restarts && restarts !== "0") {
    out.push({ text: { value: `${restarts} restart${restarts === "1" ? "" : "s"}`, color: Color.Orange } });
  }
  if (node.createdAt) {
    out.push(age("Created", node.createdAt));
  }
  if (containers) {
    const [ready, total] = containers.split("/");
    out.push(ratio(containers, "ready", 0, ready !== total && !status?.startsWith("Complete")));
  }
  return out;
}
