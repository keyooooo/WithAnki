export type FetchLike = typeof fetch;

/**
 * Wraps fetch with an AbortController timeout composed with an optional external AbortSignal.
 * Callers must invoke `cleanup()` once response body reading finishes so the timeout also
 * bounds slow/stalled body reads (`res.json()` / `res.arrayBuffer()`).
 */
export async function fetchWithTimeout(
  fetchImpl: FetchLike,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<
  | {
      ok: true;
      response: Response;
      cleanup: () => void;
      isTimedOut: () => boolean;
      isAbortedByCaller: () => boolean;
    }
  | {
      ok: false;
      error: unknown;
      timedOut: boolean;
      abortedByCaller: boolean;
    }
> {
  const externalSignal = init?.signal ?? undefined;
  if (externalSignal?.aborted) {
    return {
      ok: false,
      error: externalSignal.reason ?? new Error('Aborted'),
      timedOut: false,
      abortedByCaller: true,
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const cleanup = () => {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  try {
    const response = await fetchImpl(input, { ...init, signal: controller.signal });
    return {
      ok: true,
      response,
      cleanup,
      isTimedOut: () => timedOut,
      isAbortedByCaller: () => Boolean(externalSignal?.aborted),
    };
  } catch (error) {
    cleanup();
    return {
      ok: false,
      error,
      timedOut,
      abortedByCaller: Boolean(externalSignal?.aborted),
    };
  }
}
