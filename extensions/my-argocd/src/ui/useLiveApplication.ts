/**
 * One application and its resource tree, kept up to date while the screen is open.
 *
 * It polls rather than streams: a missed poll is retried, while a dropped stream has to be noticed
 * first. It polls faster while something is happening, or just after a change made from here.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { buildNodes, type ResourceNode } from "../lib/argocd/tree";
import type { AppDetail, AppSummary } from "../lib/argocd/types";
import { AuthError } from "../lib/auth/provider";
import type { ArgoInstance } from "../lib/config/instances";
import { makeClient } from "./deps";

const FAST_MS = 3_000;
const SLOW_MS = 15_000;
const FAST_FOR_MS = 45_000;

export interface LiveApplication {
  detail: AppDetail | undefined;
  nodes: ResourceNode[];
  error: Error | undefined;
  loading: boolean;
}

export function useLiveApplication(
  { name, namespace }: Pick<AppSummary, "name" | "namespace">,
  instance: ArgoInstance,
  /** What the screen before already has, so this one opens with something in it. */
  seed?: Pick<LiveApplication, "detail" | "nodes">,
): LiveApplication & { reload: () => void } {
  const [state, setState] = useState<LiveApplication>({
    detail: seed?.detail,
    nodes: seed?.nodes ?? [],
    error: undefined,
    loading: true,
  });
  const [generation, setGeneration] = useState(0);
  const fastUntil = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick() {
      let busy = false;
      try {
        const client = makeClient(instance);
        const [detail, tree] = await Promise.all([
          client.getApplication(name, namespace, undefined, signal),
          client.getResourceTree({ name, namespace }, signal),
        ]);
        if (signal.aborted) {
          return;
        }
        setState({ detail, nodes: buildNodes(tree, detail.resources), error: undefined, loading: false });
        busy = detail.phase === "Running" || detail.phase === "Terminating" || detail.health === "Progressing";
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        // What was already on screen stays, with the error next to it.
        setState((current) => ({ ...current, error: error as Error, loading: false }));
        if (error instanceof AuthError) {
          return;
        }
      }
      timer = setTimeout(() => void tick(), busy || Date.now() < fastUntil.current ? FAST_MS : SLOW_MS);
    }

    setState((current) => ({ ...current, loading: true }));
    void tick();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [instance, name, namespace, generation]);

  const reload = useCallback(() => {
    fastUntil.current = Date.now() + FAST_FOR_MS;
    setGeneration((value) => value + 1);
  }, []);

  return { ...state, reload };
}
