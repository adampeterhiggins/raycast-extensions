import { Color, type List } from "@raycast/api";
import { problemOf, type ResourceNode, type ResourceSummary } from "../lib/argocd/tree";
import { ageSince, statusDot } from "./statusVisuals";

function when(verb: string, iso: string): List.Item.Accessory {
  return { text: `${verb} ${ageSince(iso)}`, tooltip: new Date(iso).toLocaleString() };
}

/** The few facts that decide whether to open it: what is wrong, its pods, and its last change. */
export function summaryAccessories({ node, pods, updatedAt, problem }: ResourceSummary): List.Item.Accessory[] {
  const out: List.Item.Accessory[] = [];
  if (problem) {
    out.push({
      tag: { value: problem, color: statusDot(node.health, problem).tintColor },
      tooltip: node.healthMessage,
    });
  } else if (node.health && node.health !== "Healthy") {
    out.push({ tag: { value: node.health, color: statusDot(node.health).tintColor }, tooltip: node.healthMessage });
  }
  if (updatedAt) {
    out.push(when(node.kind === "CronJob" ? "ran" : "updated", updatedAt));
  }
  if (pods) {
    const text = pods.total === 0 ? "no pods" : `${pods.ready}/${pods.total} pods`;
    out.push({ text: pods.ready < pods.total ? { value: text, color: Color.Orange } : text, tooltip: "Pods ready" });
  }
  return out;
}

export function partAccessories(node: ResourceNode): List.Item.Accessory[] {
  const out: List.Item.Accessory[] = [];
  const { "Restart Count": restarts, "Status Reason": status } = node.info;
  const problem = problemOf(node);
  if (restarts && restarts !== "0") {
    out.push({ text: { value: `${restarts} restart${restarts === "1" ? "" : "s"}`, color: Color.Orange } });
  }
  const state = problem ?? status ?? node.health;
  if (state) {
    out.push(problem ? { tag: { value: state, color: Color.Red }, tooltip: node.healthMessage } : { text: state });
  }
  if (node.createdAt) {
    out.push(when("started", node.createdAt));
  }
  return out;
}
