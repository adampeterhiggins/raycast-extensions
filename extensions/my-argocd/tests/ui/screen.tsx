/** Drives a rendered screen the way a person would: read it, search it, press an action on a row. */

import type { ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { Navigator } from "./raycast";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIONS = ["Action", "Action.CopyToClipboard", "Action.OpenInBrowser", "Action.SubmitForm", "Action.Push"];

export class Screen {
  private constructor(private readonly renderer: ReactTestRenderer) {}

  static async open(element: ReactElement): Promise<Screen> {
    let renderer: ReactTestRenderer | undefined;
    await act(async () => {
      renderer = create(<Navigator>{element}</Navigator>);
    });
    return new Screen(renderer as ReactTestRenderer);
  }

  /** The screen on top. */
  get top(): ReactTestInstance {
    const screens = this.renderer.root.findAll((node) => node.type === ("screen" as never));
    return screens[screens.length - 1] as ReactTestInstance;
  }

  all(type: string, inside: ReactTestInstance = this.top): ReactTestInstance[] {
    return inside.findAll((node) => node.type === (type as never));
  }

  get rows(): string[] {
    return this.all("List.Item").map((row) => String(row.props.title?.value ?? row.props.title));
  }

  get sections(): string[] {
    return this.all("List.Section").map((section) => String(section.props.title));
  }

  get markdown(): string {
    return String(this.all("Detail")[0]?.props.markdown ?? "");
  }

  row(title: string): ReactTestInstance {
    const row = this.all("List.Item").find((item) =>
      String(item.props.title?.value ?? item.props.title).includes(title),
    );
    if (!row) {
      throw new Error(`No row "${title}" among: ${this.rows.join(", ")}`);
    }
    return row;
  }

  actions(inside: ReactTestInstance = this.top): ReactTestInstance[] {
    return inside.findAll((node) => typeof node.type === "string" && ACTIONS.includes(node.type));
  }

  actionTitles(inside?: ReactTestInstance): string[] {
    return this.actions(inside).map((action) => String(action.props.title));
  }

  /** Raycast tells the list which row is selected, and only that row has all its actions. */
  async select(title: string): Promise<ReactTestInstance> {
    const { id } = this.row(title).props;
    await act(async () => {
      this.all("List")[0]?.props.onSelectionChange?.(id ?? null);
    });
    return this.row(title);
  }

  async press(title: string, inside: ReactTestInstance = this.top, input?: unknown): Promise<void> {
    const action = this.actions(inside).find((candidate) => candidate.props.title === title);
    if (!action) {
      throw new Error(`No action "${title}" among: ${this.actionTitles(inside).join(", ")}`);
    }
    await act(async () => {
      await (action.props.onAction ?? action.props.onSubmit)(input);
    });
  }

  async search(text: string): Promise<void> {
    await act(async () => {
      this.all("List")[0]?.props.onSearchTextChange(text);
    });
  }

  async choose(value: string): Promise<void> {
    await act(async () => {
      this.all("Dropdown")[0]?.props.onChange(value);
    });
  }

  async openMenu(title: string, inside?: ReactTestInstance): Promise<void> {
    const menu = this.all("ActionPanel.Submenu", inside).find((candidate) => candidate.props.title === title);
    if (!menu) {
      throw new Error(`No menu "${title}"`);
    }
    await act(async () => {
      await menu.props.onOpen?.();
    });
  }

  async until(done: () => boolean, what: string, timeoutMs = 3_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!done()) {
      if (Date.now() > deadline) {
        throw new Error(`Gave up waiting for ${what}. Rows: ${this.rows.join(", ")}`);
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
  }

  async close(): Promise<void> {
    await act(async () => this.renderer.unmount());
  }

  /** Two actions on one key, or two rows with one id: Raycast keeps the first and says nothing. */
  problems(): string[] {
    const found: string[] = [];
    const repeated = (values: string[], what: string) => {
      const seen = new Set<string>();
      for (const value of values) {
        if (seen.has(value)) {
          found.push(`${what}: ${value}`);
        }
        seen.add(value);
      }
    };
    for (const panel of this.all("ActionPanel")) {
      const keyed = panel.findAll((node) => typeof node.type === "string" && node.props.shortcut);
      repeated(
        keyed.map((node) => shortcutKey(node.props.shortcut)),
        "shortcut used twice",
      );
    }
    repeated(
      this.all("List.Item")
        .map((row) => row.props.id as string | undefined)
        .filter((id): id is string => id !== undefined),
      "row id used twice",
    );
    for (const menu of this.all("Dropdown")) {
      repeated(
        this.all("Dropdown.Item", menu).map((item) => String(item.props.value)),
        "menu value used twice",
      );
    }
    return found;
  }
}

/** What Raycast's own names for the shortcuts used here stand for on a Mac. */
const COMMON: Record<string, string> = {
  Copy: "cmd+shift+c",
  Duplicate: "cmd+shift+s",
  Edit: "cmd+e",
  Open: "cmd+o",
  Pin: "cmd+.",
  Refresh: "cmd+r",
  Remove: "ctrl+d",
  Save: "cmd+s",
  ToggleQuickLook: "cmd+y",
};

function shortcutKey(shortcut: { common?: string; modifiers?: string[]; key?: string }): string {
  if (shortcut.common) {
    const known = COMMON[shortcut.common];
    if (!known) {
      throw new Error(`Add ${shortcut.common} to this list, so that a clash with it is noticed.`);
    }
    return known;
  }
  return `${[...(shortcut.modifiers ?? [])].sort().join("+")}+${shortcut.key}`;
}
