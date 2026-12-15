"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { describeError } from "./errors";
import { useI18n } from "./i18n";

export type RequestState<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

type Result<T> = { request: { run: () => Promise<T> } } & (
  { status: "error"; error: unknown } | { status: "ready"; data: T }
);

/** Ignore late responses and never render data for a different facility, file or page. */
export function useRequest<T>(fn: () => Promise<T>, deps: unknown[]): RequestState<T> & { reload: () => void } {
  const { t } = useI18n();
  const [result, setResult] = useState<Result<T> | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick(t => t + 1), []);

  // The caller declares which inputs identify a request. Waiting for an effect
  // to clear the previous result would first paint that result under a new label.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const request = useMemo(() => ({ run: fn }), [...deps, tick]);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const data = await request.run();
        if (active) setResult({ request, status: "ready", data });
      } catch (error) {
        if (active) setResult({ request, status: "error", error });
      }
    }
    void load();
    return () => { active = false; };
  }, [request]);
  if (result?.request !== request) return { status: "loading", reload };
  if (result.status === "error") return { status: "error", message: describeError(result.error, "load", t), reload };
  return { status: "ready", data: result.data, reload };
}
