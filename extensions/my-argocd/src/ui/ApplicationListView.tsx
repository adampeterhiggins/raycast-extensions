/**
 * The applications list, shared by the Search Applications command and by the filtered view an
 * ApplicationSet pushes.
 *
 * Raycast's own filtering is off and the ranking is ours, for one reason: rendering is the
 * bottleneck, not matching. A few thousand List.Item nodes is what makes the command feel slow,
 * so the list never renders more than `limit` rows and says so when it truncates.
 */

import { Action, ActionPanel, Icon, List } from "@raycast/api";
import { useMemo, useState } from "react";
import { UnreachableError } from "../lib/argocd/errors";
import { AuthError } from "../lib/auth/provider";
import type { AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { filterTitle, parseQuery, passesFilters } from "../lib/search/filter";
import { appKey, defaultOrder, rankApps } from "../lib/search/score";
import { ApplicationListItem } from "./ApplicationListItem";
import { FailedInstanceItem } from "./FailedInstanceItem";
import { FilterActions, FilterDropdown, type ScopeChoice, useFilters } from "./filters";
import { humanAge } from "./statusVisuals";
import type { InstanceState } from "./useApplications";
import { usePins } from "./usePins";

interface Props {
  states: InstanceState[];
  loading: boolean;
  limit: number;
  recentKeys: string[];
  onRefresh: (instanceId?: string) => void;
  onLogin: (instance: ArgoInstance) => void;
  navigationTitle?: string;
  /** Which instances to search, when there is a choice. */
  scope?: ScopeChoice;
  /** Restricts the rows without hiding the instance sections. */
  filter?: (app: AppSummary) => boolean;
  emptyTitle?: string;
}

function stateSubtitle(state: InstanceState): string {
  const age = state.ageSeconds === undefined ? undefined : humanAge(state.ageSeconds);
  if (state.error instanceof UnreachableError) {
    return age ? `cached ${age}, instance unreachable` : "instance unreachable";
  }
  if (state.error instanceof AuthError) {
    // Not "expired": there may never have been a session. The empty state carries the exact
    // reason; this line only has room to say that credentials are the problem.
    return age ? `cached ${age}, needs authentication` : "needs authentication";
  }
  if (state.error) {
    return age ? `cached ${age}, refresh failed` : "refresh failed";
  }
  return age ?? "loading";
}

/** What is in the list and what is wrong with it, or what it's filtered by, and the key for either. */
function sectionFacts(all: AppSummary[], shown: number, chosen: readonly string[]): string[] {
  const count = shown === all.length ? `${all.length} apps` : `${shown} of ${all.length} apps`;
  if (chosen.length > 0) {
    return [count, chosen.map(filterTitle).join(" + "), "⌘⇧F to clear"];
  }
  const outOfSync = all.filter((app) => app.sync === "OutOfSync").length;
  const degraded = all.filter((app) => app.health === "Degraded").length;
  return [
    count,
    ...(degraded > 0 ? [`${degraded} degraded`] : []),
    ...(outOfSync > 0 ? [`${outOfSync} out of sync`] : []),
    "⌘F to filter",
  ];
}

export function ApplicationListView({
  states,
  loading,
  limit,
  recentKeys,
  onRefresh,
  onLogin,
  navigationTitle,
  scope,
  filter,
  emptyTitle,
}: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const { pins, togglePin } = usePins();
  const { text, test } = useMemo(() => parseQuery(query), [query]);

  const instanceById = useMemo(() => new Map(states.map((state) => [state.instance.id, state.instance])), [states]);

  const everything = useMemo(() => {
    const all = states.flatMap((state) => state.apps);
    return filter ? all.filter(filter) : all;
  }, [states, filter]);
  const filters = useFilters(everything);

  const apps = useMemo(
    () => everything.filter((app) => passesFilters(app, filters.chosen) && (!test || test(app))),
    [everything, filters.chosen, test],
  );

  const ranked = useMemo(
    () => (text === "" ? defaultOrder(apps, [...pins, ...recentKeys], limit) : rankApps(apps, text, { limit })),
    [apps, text, pins, recentKeys, limit],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, AppSummary[]>();
    for (const app of ranked.items) {
      const bucket = map.get(app.instanceId);
      if (bucket) {
        bucket.push(app);
      } else {
        map.set(app.instanceId, [app]);
      }
    }
    return map;
  }, [ranked]);

  const showInstance = states.length > 1;
  const showProject = new Set(everything.map((app) => app.project)).size > 1;
  const searching = query.trim().length > 0;

  /**
   * An instance that needs signing in to says so even when it has cached rows, because nothing
   * else on screen offers that. While searching it goes last, so Enter still opens the best match.
   */
  function failureRow(state: InstanceState, rowCount: number) {
    if (!state.error || (rowCount > 0 && !(state.error instanceof AuthError))) {
      return null;
    }
    return (
      <FailedInstanceItem
        instance={state.instance}
        error={state.error}
        onLogin={onLogin}
        onRetry={() => onRefresh(state.instance.id)}
      />
    );
  }

  return (
    <List
      isLoading={loading}
      filtering={false}
      throttle={false}
      searchBarPlaceholder="Search applications"
      onSearchTextChange={setQuery}
      onSelectionChange={(id) => setSelected(id ?? undefined)}
      navigationTitle={navigationTitle}
      searchBarAccessory={<FilterDropdown filters={filters} total={everything.length} scope={scope} />}
    >
      <List.EmptyView
        icon={Icon.MagnifyingGlass}
        title={emptyTitle ?? (everything.length === 0 ? "No applications cached yet" : "Nothing matches")}
        description={
          filters.chosen.length > 0
            ? `Only showing: ${filters.chosen.map(filterTitle).join(", ")}`
            : "Refresh to query the instances again."
        }
        actions={
          <ActionPanel>
            <FilterActions filters={filters} />
            <Action title="Refresh All Instances" icon={Icon.ArrowClockwise} onAction={() => onRefresh()} />
          </ActionPanel>
        }
      />

      {states.map((state) => {
        const rows = grouped.get(state.instance.id) ?? [];
        // Ranked by name there may be more than the list shows, and those weren't seen, so not included.
        const listed = text === "" ? apps.filter((app) => app.instanceId === state.instance.id) : rows;
        if (rows.length === 0 && !state.error) {
          return null;
        }
        return (
          <List.Section
            key={state.instance.id}
            title={state.instance.name}
            subtitle={[
              ...sectionFacts(
                everything.filter((app) => app.instanceId === state.instance.id),
                rows.length,
                filters.chosen,
              ),
              stateSubtitle(state),
            ].join("  ·  ")}
          >
            {searching ? null : failureRow(state, rows.length)}
            {rows.map((app) => {
              const instance = instanceById.get(app.instanceId);
              if (!instance) {
                return null;
              }
              return (
                <ApplicationListItem
                  key={`${app.instanceId}/${app.namespace}/${app.name}`}
                  app={app}
                  instance={instance}
                  showInstance={showInstance}
                  showProject={showProject}
                  selected={selected === appKey(app)}
                  pinned={pins.includes(appKey(app))}
                  onTogglePin={togglePin}
                  listed={listed}
                  filterActions={<FilterActions filters={filters} />}
                  onRefresh={onRefresh}
                />
              );
            })}
            {searching ? failureRow(state, rows.length) : null}
          </List.Section>
        );
      })}

      {ranked.truncated ? (
        <List.Section
          title="Truncated"
          subtitle={`showing ${ranked.items.length} of ${ranked.total}, refine the search`}
        >
          <List.Item
            icon={Icon.Ellipsis}
            title={`${ranked.total - ranked.items.length} more applications match`}
            subtitle="Type more of the name, the project or the namespace to narrow it down."
          />
        </List.Section>
      ) : null}
    </List>
  );
}
