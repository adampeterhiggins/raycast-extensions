/**
 * The application list's filters. Raycast allows one menu next to the search box, so that menu picks
 * one filter, and the Filter action combines several.
 */

import { Action, ActionPanel, Color, Icon, List } from "@raycast/api";
import { useCallback, useMemo, useState } from "react";
import type { AppSummary } from "../lib/argocd/types";
import { filterGroups, filterTitle, toggleFilter, type FilterGroup } from "../lib/search/filter";
import { healthIcon, syncIcon } from "./statusVisuals";

export interface ScopeChoice {
  value: string;
  choices: { value: string; title: string; icon: Icon }[];
  onChange: (value: string) => void;
}

export interface Filters {
  groups: FilterGroup[];
  chosen: string[];
  /** Leaves only this one on. */
  only: (value: string) => void;
  toggle: (value: string) => void;
  clear: () => void;
}

/** Never remembered: a filter left on from yesterday hides things. */
export function useFilters(apps: AppSummary[]): Filters {
  const [chosen, setChosen] = useState<string[]>([]);
  const groups = useMemo(() => filterGroups(apps), [apps]);
  const only = useCallback((value: string) => setChosen([value]), []);
  const toggle = useCallback((value: string) => setChosen((current) => toggleFilter(groups, current, value)), [groups]);
  const clear = useCallback(() => setChosen([]), []);
  return { groups, chosen, only, toggle, clear };
}

function filterIcon(value: string) {
  switch (value) {
    case "is:attention":
      return { source: Icon.Warning, tintColor: Color.Orange };
    case "is:outofsync":
      return syncIcon("OutOfSync");
    case "is:synced":
      return syncIcon("Synced");
    case "is:degraded":
      return healthIcon("Degraded");
    case "is:progressing":
      return healthIcon("Progressing");
    case "is:missing":
      return healthIcon("Missing");
    case "is:suspended":
      return healthIcon("Suspended");
    case "is:healthy":
      return healthIcon("Healthy");
    case "is:syncing":
      return { source: Icon.Repeat, tintColor: Color.Blue };
    case "is:failed":
      return { source: Icon.XMarkCircle, tintColor: Color.Red };
    case "is:manual":
      return { source: Icon.Pause, tintColor: Color.SecondaryText };
    default:
      return { source: value.startsWith("project:") ? Icon.Folder : Icon.Tag, tintColor: Color.SecondaryText };
  }
}

const NONE = "none";
const SEVERAL = "several";

interface DropdownProps {
  filters: Filters;
  total: number;
  scope?: ScopeChoice;
}

export function FilterDropdown({ filters, total, scope }: DropdownProps) {
  const { groups, chosen, only, clear } = filters;
  const [first, ...others] = chosen;
  const offered = groups.some(({ choices }) => choices.some(({ value }) => value === first));
  return (
    <List.Dropdown
      tooltip="Filter applications (⌘P)"
      value={first === undefined ? (scope?.value ?? NONE) : others.length > 0 || !offered ? SEVERAL : first}
      onChange={(value) => {
        if (value === SEVERAL) {
          return;
        }
        if (value === NONE) {
          clear();
        } else if (scope?.choices.some((choice) => choice.value === value)) {
          clear();
          scope.onChange(value);
        } else {
          only(value);
        }
      }}
    >
      {first !== undefined && (others.length > 0 || !offered) ? (
        <List.Dropdown.Item value={SEVERAL} title={chosen.map(filterTitle).join(" + ")} icon={Icon.Filter} />
      ) : null}
      {scope ? (
        <List.Dropdown.Section title="Instance">
          {scope.choices.map((choice) => (
            <List.Dropdown.Item key={choice.value} {...choice} />
          ))}
        </List.Dropdown.Section>
      ) : (
        <List.Dropdown.Item value={NONE} title={`Filter: All (${total})`} icon={Icon.Filter} />
      )}
      {groups.map((group) => (
        <List.Dropdown.Section key={group.title} title={group.title}>
          {group.choices.map(({ value, title, count }) => (
            <List.Dropdown.Item key={value} value={value} title={`${title} (${count})`} icon={filterIcon(value)} />
          ))}
        </List.Dropdown.Section>
      ))}
    </List.Dropdown>
  );
}

export function FilterActions({ filters }: { filters: Filters }) {
  const { groups, chosen, toggle, clear } = filters;
  return (
    <ActionPanel.Section title="Filter">
      {chosen.length > 0 ? (
        <Action
          title="Clear Filters"
          icon={Icon.XMarkCircle}
          shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
          onAction={clear}
        />
      ) : null}
      <ActionPanel.Submenu title="Filter…" icon={Icon.Filter} shortcut={{ modifiers: ["cmd"], key: "f" }}>
        {groups.map((group) => (
          <ActionPanel.Section key={group.title} title={group.title}>
            {group.choices.map(({ value, title, count }) => (
              <Action
                key={value}
                title={`${title} (${count})`}
                icon={
                  chosen.includes(value)
                    ? { source: Icon.CheckCircle, tintColor: Color.PrimaryText }
                    : filterIcon(value)
                }
                onAction={() => toggle(value)}
              />
            ))}
          </ActionPanel.Section>
        ))}
      </ActionPanel.Submenu>
    </ActionPanel.Section>
  );
}
