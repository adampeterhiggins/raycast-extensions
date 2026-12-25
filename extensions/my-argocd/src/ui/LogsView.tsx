/**
 * Logs as a list, one line per row, because then the search box filters them. A structured line
 * shows its message, and opens to show the rest.
 */

import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Action, ActionPanel, Color, Detail, Icon, Keyboard, List, showInFinder, useNavigation } from "@raycast/api";
import { usePromise } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import { expandLine, summarizeLine, type LogLevel, type LogLine } from "../lib/argocd/logs";
import type { ResourceNode } from "../lib/argocd/tree";
import type { AppSummary } from "../lib/argocd/types";
import { containersOf } from "../lib/argocd/workload";
import type { ArgoInstance } from "../lib/config/instances";
import { runChange } from "./change";
import { makeClient } from "./deps";
import { codeBlock } from "./markdown";

interface Props {
  app: AppSummary;
  instance: ArgoInstance;
  node: ResourceNode;
}

const FOLLOW_MS = 5_000;
const FIRST_TAIL = 500;
const MORE = 10;
const MAX_TAIL = 50_000;
/** Raycast draws every row it's given, so the list stops here and searching covers the rest. */
const MAX_ROWS = 300;
const PREVIOUS = "previous:";

const LEVEL_COLOR: Record<LogLevel, Color> = {
  error: Color.Red,
  warn: Color.Orange,
  info: Color.Blue,
  debug: Color.SecondaryText,
};

function clock(time: string | undefined): string | undefined {
  return time ? new Date(time).toLocaleTimeString(undefined, { hour12: false }) : undefined;
}

function plain(lines: LogLine[]): string {
  return lines.map((line) => [line.time, line.text].filter(Boolean).join(" ")).join("\n");
}

export function LogsView({ app, instance, node }: Props) {
  const { push } = useNavigation();
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState("");
  const [tail, setTail] = useState(FIRST_TAIL);
  const [serverFilter, setServerFilter] = useState("");
  const [following, setFollowing] = useState(true);
  const [newestFirst, setNewestFirst] = useState(true);

  const { data: containers, isLoading: findingContainers } = usePromise(
    async (name: string, namespace: string) => {
      try {
        return containersOf(await makeClient(instance).getLiveManifest({ name, namespace }, node));
      } catch {
        // Most pods have one container, and the server finds that one by itself.
        return [];
      }
    },
    [app.name, app.namespace],
  );

  const previous = choice.startsWith(PREVIOUS);
  const container = (previous ? choice.slice(PREVIOUS.length) : choice) || containers?.[0]?.name;

  const {
    data: lines,
    isLoading,
    error,
    revalidate,
  } = usePromise(
    (selected: string | undefined, before: boolean, tailLines: number, filter: string) =>
      makeClient(instance).getLogs(app, {
        group: node.group,
        kind: node.kind,
        namespace: node.namespace,
        name: node.name,
        container: selected,
        previous: before,
        tailLines,
        filter: filter || undefined,
      }),
    [container, previous, tail, serverFilter],
    { execute: !findingContainers, onError: () => undefined },
  );

  // Not while searching the whole log on the server, which is a big request to repeat.
  const live = following && !previous && !serverFilter;
  useEffect(() => {
    if (!live || isLoading) {
      return;
    }
    const timer = setTimeout(() => void revalidate(), FOLLOW_MS);
    return () => clearTimeout(timer);
  }, [live, isLoading, revalidate]);

  const matching = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = (lines ?? []).filter((line) => {
      const text = line.text.toLowerCase();
      return terms.every((term) => text.includes(term));
    });
    return newestFirst ? found.reverse() : found;
  }, [lines, query, newestFirst]);

  const severalPods = useMemo(() => new Set((lines ?? []).map((line) => line.pod)).size > 1, [lines]);
  const restarted = (containers ?? []).filter((entry) => entry.restarts > 0);
  const wanted = query.trim();
  const inOrder = newestFirst ? [...matching].reverse() : matching;

  async function save() {
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    const file = join(homedir(), "Downloads", `${node.name}-${container ?? "logs"}-${stamp}.log`);
    if (
      await runChange({ busy: "Saving", done: "Saved to Downloads", failed: "Could not save the logs" }, () =>
        writeFile(file, `${plain(inOrder)}\n`, { mode: 0o600 }),
      )
    ) {
      await showInFinder(file);
    }
  }

  const general = (
    <>
      <ActionPanel.Section title="Logs">
        {wanted && wanted !== serverFilter ? (
          <Action
            title="Search Older Logs Too"
            icon={Icon.MagnifyingGlass}
            shortcut={{ modifiers: ["cmd"], key: "f" }}
            onAction={() => {
              setServerFilter(wanted);
              setTail(MAX_TAIL);
            }}
          />
        ) : null}
        {serverFilter ? (
          <Action
            title="Back to Recent Logs"
            icon={Icon.Undo}
            onAction={() => {
              setServerFilter("");
              setTail(FIRST_TAIL);
            }}
          />
        ) : null}
        {!serverFilter && tail < MAX_TAIL && (lines?.length ?? 0) >= tail ? (
          <Action
            title="Load Older Lines"
            icon={Icon.ArrowUp}
            onAction={() => setTail(Math.min(tail * MORE, MAX_TAIL))}
          />
        ) : null}
        {!previous && !serverFilter ? (
          <Action
            title={following ? "Stop Following" : "Follow New Lines"}
            icon={following ? Icon.Pause : Icon.Play}
            shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
            onAction={() => setFollowing(!following)}
          />
        ) : null}
        <Action
          title={newestFirst ? "Show Oldest First" : "Show Newest First"}
          icon={Icon.ArrowDown}
          onAction={() => setNewestFirst(!newestFirst)}
        />
        <Action
          title="Show as Text"
          icon={Icon.Text}
          shortcut={{ modifiers: ["cmd"], key: "t" }}
          onAction={() => push(<LogText title={node.name} lines={inOrder} />)}
        />
        <Action
          title="Reload"
          icon={Icon.ArrowClockwise}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          onAction={() => void revalidate()}
        />
      </ActionPanel.Section>
      <ActionPanel.Section>
        <Action.CopyToClipboard
          title="Copy All These Lines"
          content={plain(inOrder)}
          shortcut={Keyboard.Shortcut.Common.Copy}
        />
        <Action title="Save to Downloads" icon={Icon.Download} onAction={() => void save()} />
        <Action.CopyToClipboard
          title="Copy Kubectl Command"
          content={`kubectl -n ${node.namespace} logs -f ${node.kind === "Pod" ? "" : `${node.kind.toLowerCase()}/`}${node.name}${container ? ` -c ${container}` : ""}`}
        />
      </ActionPanel.Section>
    </>
  );

  return (
    <List
      isLoading={isLoading || findingContainers}
      filtering={false}
      onSearchTextChange={setQuery}
      navigationTitle={`Logs of ${node.name} on ${instance.name}`}
      searchBarPlaceholder="Search these lines"
      searchBarAccessory={
        containers && (containers.length > 1 || restarted.length > 0) ? (
          <List.Dropdown tooltip="Container" onChange={setChoice}>
            {containers.map((entry) => (
              <List.Dropdown.Item
                key={entry.name}
                value={entry.name}
                title={entry.init ? `${entry.name} (init)` : entry.name}
              />
            ))}
            {restarted.length > 0 ? (
              <List.Dropdown.Section title="Before the last restart">
                {restarted.map((entry) => (
                  <List.Dropdown.Item key={entry.name} value={`${PREVIOUS}${entry.name}`} title={entry.name} />
                ))}
              </List.Dropdown.Section>
            ) : null}
          </List.Dropdown>
        ) : undefined
      }
    >
      <List.EmptyView
        icon={error ? Icon.XMarkCircle : Icon.Terminal}
        title={error ? "Could not load the logs" : wanted ? `No line has "${wanted}"` : "No logs"}
        description={
          error?.message ?? (wanted && !serverFilter ? "Search Older Logs Too looks further back." : undefined)
        }
        actions={<ActionPanel>{general}</ActionPanel>}
      />
      <List.Section
        title={
          serverFilter
            ? `Every line with "${serverFilter}"`
            : previous
              ? "Before the last restart"
              : live
                ? "Following"
                : "Paused"
        }
        subtitle={
          matching.length > MAX_ROWS
            ? `${newestFirst ? "newest" : "oldest"} ${MAX_ROWS} of ${matching.length}`
            : `${matching.length} lines`
        }
      >
        {matching.slice(0, MAX_ROWS).map((line) => {
          const { message, level } = summarizeLine(line.text);
          return (
            <List.Item
              key={line.id}
              icon={{ source: Icon.Dot, tintColor: level ? LEVEL_COLOR[level] : Color.SecondaryText }}
              title={message.slice(0, 400) || " "}
              accessories={[
                ...(severalPods && line.pod
                  ? [{ text: line.pod.split("-").pop() ?? line.pod, tooltip: line.pod }]
                  : []),
                ...(line.time ? [{ text: clock(line.time), tooltip: line.time }] : []),
              ]}
              actions={
                <ActionPanel>
                  <Action title="Show Line" icon={Icon.Eye} onAction={() => push(<LogLineDetail line={line} />)} />
                  <Action.CopyToClipboard title="Copy Line" content={line.text} />
                  {general}
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
    </List>
  );
}

function LogLineDetail({ line }: { line: LogLine }) {
  const expanded = expandLine(line.text);
  return (
    <Detail
      navigationTitle={line.pod}
      markdown={codeBlock(expanded, expanded === line.text ? "" : "json")}
      metadata={
        <Detail.Metadata>
          {line.time ? <Detail.Metadata.Label title="Time" text={new Date(line.time).toLocaleString()} /> : null}
          {line.pod ? <Detail.Metadata.Label title="Pod" text={line.pod} /> : null}
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Line" content={expanded} />
        </ActionPanel>
      }
    />
  );
}

/** In the order they were written, which is how a stack trace has to be read. */
function LogText({ title, lines }: { title: string; lines: LogLine[] }) {
  const text = lines
    .slice(-1000)
    .map((line) => [clock(line.time), line.text].filter(Boolean).join("  "))
    .join("\n");
  return (
    <Detail
      navigationTitle={title}
      markdown={codeBlock(text)}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy All These Lines" content={plain(lines)} />
        </ActionPanel>
      }
    />
  );
}
