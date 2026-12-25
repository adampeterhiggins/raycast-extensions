/**
 * Stands in for `@raycast/api`, which only exists inside Raycast, so a screen can be rendered and
 * its actions pressed in a test. It draws nothing: it keeps what each component was given, and
 * refuses the mistakes Raycast would refuse or quietly get wrong.
 */

import { Fragment, createContext, createElement, isValidElement, useContext, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Props = Record<string, unknown> & { children?: ReactNode };

/** Raycast passes these as props but draws them, so they have to be rendered too. */
const SLOTS = ["actions", "detail", "metadata", "searchBarAccessory"];

function host(type: string) {
  function Component(props: Props): ReactElement {
    const rest: Record<string, unknown> = {};
    const slots: ReactNode[] = [];
    for (const [key, value] of Object.entries(props)) {
      if (SLOTS.includes(key) && isValidElement(value)) {
        slots.push(createElement(`slot:${key}`, { key }, value));
      } else if (key !== "children") {
        rest[key] = value;
      }
    }
    return createElement(type, rest, props.children, slots);
  }
  Component.displayName = type;
  return Component;
}

function family<T extends Record<string, unknown>>(type: string, parts: T) {
  return Object.assign(host(type), parts);
}

/** Every icon and colour, by its own name. The type checker already knows which exist. */
const names = new Proxy({} as Record<string, string>, { get: (_, name) => String(name) });
export const Icon = names;
export const Color = names;

export const Keyboard = {
  Shortcut: {
    Common: new Proxy({} as Record<string, unknown>, { get: (_, name) => ({ common: String(name) }) }),
  },
};

const metadata = (type: string) =>
  family(type, {
    Label: host(`${type}.Label`),
    Link: host(`${type}.Link`),
    Separator: host(`${type}.Separator`),
    TagList: family(`${type}.TagList`, { Item: host(`${type}.TagList.Item`) }),
  });

const dropdown = (type: string) => family(type, { Item: host(`${type}.Item`), Section: host(`${type}.Section`) });

export const List = Object.assign(host("List"), {
  Item: Object.assign(host("List.Item"), {
    Detail: Object.assign(host("List.Item.Detail"), { Metadata: metadata("Metadata") }),
  }),
  Section: host("List.Section"),
  EmptyView: host("List.EmptyView"),
  Dropdown: dropdown("Dropdown"),
});

export const Detail = Object.assign(host("Detail"), { Metadata: metadata("Metadata") });

export const Form = Object.assign(host("Form"), {
  TextField: host("Form.TextField"),
  PasswordField: host("Form.PasswordField"),
  Checkbox: host("Form.Checkbox"),
  Description: host("Form.Description"),
  Separator: host("Form.Separator"),
  Dropdown: dropdown("Form.Dropdown"),
  TagPicker: family("Form.TagPicker", { Item: host("Form.TagPicker.Item") }),
});

export const ActionPanel = Object.assign(host("ActionPanel"), {
  Section: host("ActionPanel.Section"),
  Submenu: host("ActionPanel.Submenu"),
});

export const Action = Object.assign(host("Action"), {
  Style: { Regular: "regular", Destructive: "destructive" },
  CopyToClipboard: host("Action.CopyToClipboard"),
  OpenInBrowser: host("Action.OpenInBrowser"),
  SubmitForm: host("Action.SubmitForm"),
  Push: host("Action.Push"),
});

/** What the extension did outside its own screens. */
export const outside = {
  toasts: [] as { style: string; title: string; message?: string }[],
  questions: [] as { title: string; message?: string }[],
  /** What the operator answers when asked to confirm. */
  answer: true,
  storage: new Map<string, string>(),
};

export const Toast = { Style: { Animated: "animated", Success: "success", Failure: "failure" } };
export const Alert = { ActionStyle: { Default: "default", Destructive: "destructive", Cancel: "cancel" } };

export async function showToast(options: { style: string; title: string; message?: string }) {
  const toast = { ...options, hide: async () => undefined, show: async () => undefined };
  outside.toasts.push(toast);
  return toast;
}

export async function confirmAlert(options: { title: string; message?: string }): Promise<boolean> {
  outside.questions.push(options);
  return outside.answer;
}

export const LocalStorage = {
  getItem: async (key: string) => outside.storage.get(key),
  setItem: async (key: string, value: string) => void outside.storage.set(key, value),
  removeItem: async (key: string) => void outside.storage.delete(key),
};

export class Cache {
  private readonly entries = new Map<string, string>();
  get = (key: string) => this.entries.get(key);
  set = (key: string, value: string) => void this.entries.set(key, value);
  remove = (key: string) => this.entries.delete(key);
  has = (key: string) => this.entries.has(key);
  clear = () => this.entries.clear();
  subscribe = () => () => undefined;
}

export const environment = {
  supportPath: mkdtempSync(join(tmpdir(), "my-argocd-test-")),
  extensionName: "my-argocd",
  commandName: "test",
  isDevelopment: false,
  launchType: "userInitiated",
  canAccess: () => false,
};
export const LaunchType = { UserInitiated: "userInitiated", Background: "background" };
export const getPreferenceValues = () => ({});
export const Clipboard = { copy: async () => undefined };
const nothing = async () => undefined;
export {
  nothing as closeMainWindow,
  nothing as launchCommand,
  nothing as open,
  nothing as openExtensionPreferences,
  nothing as popToRoot,
  nothing as showHUD,
  nothing as showInFinder,
};
export const createDeeplink = () => "";

interface Navigation {
  push: (screen: ReactElement) => void;
  pop: () => void;
}
const NavigationContext = createContext<Navigation>({ push: () => undefined, pop: () => undefined });
export const useNavigation = () => useContext(NavigationContext);

/** Raycast keeps the screens underneath mounted, so this does too. */
export function Navigator({ children }: { children: ReactElement }) {
  const [stack, setStack] = useState<ReactElement[]>([children]);
  const [navigation] = useState<Navigation>(() => ({
    push: (screen) => setStack((current) => [...current, screen]),
    pop: () => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current)),
  }));
  useEffect(() => () => setStack([]), []);
  return createElement(
    NavigationContext.Provider,
    { value: navigation },
    stack.map((screen, index) => createElement("screen", { key: index }, createElement(Fragment, undefined, screen))),
  );
}
