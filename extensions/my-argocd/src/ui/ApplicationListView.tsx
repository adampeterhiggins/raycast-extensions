/**
 * The applications list, shared by the Search Applications command and by the filtered view an
 * ApplicationSet pushes.
 *
 * Raycast's own filtering is off and the ranking is ours, for one reason: rendering is the
 * bottleneck, not matching. A few thousand List.Item nodes is what makes the command feel slow,
 * so the list never renders more than `limit` rows and says so when it truncates.
 */

import { Action, ActionPanel, Icon, List } from "@raycast/api";
import type { ComponentProps } from "react";
import { useMemo, useState } from "react";
import { UnreachableError } from "../lib/argocd/errors";
import { AuthError } from "../lib/auth/provider";
import type { AppSummary } from "../lib/argocd/types";
import type { ArgoInstance } from "../lib/config/instances";
import { parseQuery } from "../lib/search/filter";
import { appKey, defaultOrder, rankApps } from "../lib/search/score";
import { ApplicationListItem } from "./ApplicationListItem";
import { FailedInstanceItem } from "./FailedInstanceItem";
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
  // Taken from the component rather than rebuilt from List.Dropdown: an equivalent-looking
  // ReactElement<DropdownProps> is not assignable to it under newer @types/react.
  searchBarAccessory?: ComponentProps<typeof List>["searchBarAccessory"];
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

export function ApplicationListView({
  states,
  loading,
  limit,
  recentKeys,
  onRefresh,
  onLogin,
  navigationTitle,
  searchBarAccessory,
  filter,
  emptyTitle,
}: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const { pins, togglePin } = usePins();
  const { text, test } = useMemo(() => parseQuery(query), [query]);

  const instanceById = useMemo(() => new Map(states.map((state) => [state.instance.id, state.instance])), [states]);

  const apps = useMemo(() => {
    const all = states.flatMap((state) => state.apps);
    return all.filter((app) => (!filter || filter(app)) && (!test || test(app)));
  }, [states, filter, test]);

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

  const total = states.reduce((sum, state) => sum + state.apps.length, 0);
  const showInstance = states.length > 1;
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
      searchBarPlaceholder="Search applications, or try is:degraded or project:name"
      onSearchTextChange={setQuery}
      onSelectionChange={(id) => setSelected(id ?? undefined)}
      navigationTitle={navigationTitle}
      searchBarAccessory={searchBarAccessory}
    >
      <List.EmptyView
        icon={Icon.MagnifyingGlass}
        title={emptyTitle ?? (total === 0 ? "No applications cached yet" : "Nothing matches")}
        description="Refresh to query the instances again."
        actions={
          <ActionPanel>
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
            title={showInstance ? state.instance.name : "Applications"}
            subtitle={`${rows.length} shown, ${stateSubtitle(state)}`}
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
                  selected={selected === appKey(app)}
                  pinned={pins.includes(appKey(app))}
                  onTogglePin={togglePin}
                  listed={listed}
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
