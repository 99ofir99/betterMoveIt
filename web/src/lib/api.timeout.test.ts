import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

/** A fetch that never answers (stalled mobile connection) but honours abort. */
function hangingFetch() {
  return vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      })
  );
}

describe('search never hangs', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('place search gives up with no results', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const p = api.geocodeSearch('שדרות עמק איילון 83, שוהם');
    await vi.advanceTimersByTimeAsync(13_000);
    await expect(p).resolves.toEqual([]);
  });

  it('stop search ends with an error instead of waiting forever', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const p = api.search('הרצל');
    const done = expect(p).rejects.toThrow(/timeout/);
    await vi.advanceTimersByTimeAsync(41_000);
    await done;
  });
});
