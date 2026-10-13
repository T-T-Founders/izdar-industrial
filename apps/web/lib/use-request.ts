"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError } from "./errors";

export type RequestState<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

/** Загружает данные при монтировании и при смене deps; отменяет устаревшие ответы. */
export function useRequest<T>(fn: () => Promise<T>, deps: unknown[]): RequestState<T> & { reload: () => void } {
  const [state, setState] = useState<RequestState<T>>({ status: "loading" });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    fnRef.current().then(data => { if (active) setState({ status: "ready", data }); })
      .catch(e => { if (active) setState({ status: "error", message: describeError(e) }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  return { ...state, reload };
}
