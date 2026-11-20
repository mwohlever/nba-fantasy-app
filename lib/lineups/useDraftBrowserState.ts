"use client";
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";

/** No mount/loading effect can overwrite a deliberate browser choice. Stale callbacks
 * only affect their original draft, and a newly mounted session starts with defaults. */
export function useDraftBrowserState<T extends string | number | boolean>(scope: string, initialValue: T): readonly [T, Dispatch<SetStateAction<T>>] {
  const [choices, setChoices] = useState<Record<string, T>>({});
  const value = Object.hasOwn(choices, scope) ? choices[scope] : initialValue;
  const setValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    setChoices(previous => ({ ...previous, [scope]: typeof next === "function"
      ? next(Object.hasOwn(previous, scope) ? previous[scope] : initialValue) : next }));
  }, [scope, initialValue]);
  return [value, setValue];
}
