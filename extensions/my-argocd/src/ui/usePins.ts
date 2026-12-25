import { useCallback, useEffect, useState } from "react";
import { loadPins, savePins } from "./storage";

/** Pinned applications, by key, in the order they were pinned. */
export function usePins(): { pins: string[]; togglePin: (key: string) => void } {
  const [pins, setPins] = useState<string[]>([]);

  useEffect(() => {
    void loadPins().then(setPins);
  }, []);

  const togglePin = useCallback((key: string) => {
    void (async () => {
      const current = await loadPins();
      const next = current.includes(key) ? current.filter((pin) => pin !== key) : [...current, key];
      await savePins(next);
      setPins(next);
    })();
  }, []);

  return { pins, togglePin };
}
