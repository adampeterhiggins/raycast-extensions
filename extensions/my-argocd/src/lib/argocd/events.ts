import { asArray, asNumber, asString, dig } from "./json";

export interface ResourceEvent {
  id: string;
  warning: boolean;
  reason: string;
  message: string;
  count: number;
  lastSeen: string | undefined;
  source: string | undefined;
}

/** Newest first. */
export function projectEvents(raw: unknown): ResourceEvent[] {
  return asArray(dig(raw, "items"))
    .map((item, index) => ({
      id: asString(dig(item, "metadata", "uid")) ?? String(index),
      warning: dig(item, "type") === "Warning",
      reason: asString(dig(item, "reason")) ?? "Event",
      message: asString(dig(item, "message")) ?? "",
      count: asNumber(dig(item, "count")) ?? asNumber(dig(item, "series", "count")) ?? 1,
      lastSeen:
        asString(dig(item, "lastTimestamp")) ??
        asString(dig(item, "eventTime")) ??
        asString(dig(item, "metadata", "creationTimestamp")),
      source: asString(dig(item, "source", "component")) ?? asString(dig(item, "reportingComponent")),
    }))
    .sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
}
