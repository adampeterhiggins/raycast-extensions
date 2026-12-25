/** Defensive readers for API responses, where any field may be missing or the wrong type. */

export type Dict = Record<string, unknown>;

export function asDict(value: unknown): Dict | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Dict) : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asBool(value: unknown): boolean {
  return value === true;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asStringArray(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string");
}

export function dig(root: unknown, ...path: string[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    const dict = asDict(current);
    if (!dict) {
      return undefined;
    }
    current = dict[key];
  }
  return current;
}
