/**
 * bounded(): cleanup happens the moment the wrapper settles, whichever of result, error, timeout or abort wins,
 * even when the wrapped promise never settles.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bounded } from '../src/modules/outbox/worker.js';

const never = () => new Promise<never>(() => undefined);
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function watched() {
  const ctl = new AbortController();
  const added = vi.spyOn(ctl.signal, 'addEventListener');
  const removed = vi.spyOn(ctl.signal, 'removeEventListener');
  return { ctl, added, removed };
}

describe('bounded() cleanup', () => {
  it('timeout wins while the promise stays pending: listener removed and no timer left, immediately', async () => {
    vi.useFakeTimers();
    const { ctl, added, removed } = watched();
    const w = bounded(never(), ctl.signal, 100, 'render');
    expect(added).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(100);
    await expect(w).rejects.toThrow('render timeout');
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1]);
    expect(vi.getTimerCount()).toBe(0);
    ctl.abort('later'); // a later abort finds nothing attached and changes nothing
  });

  it('abort wins while the promise stays pending: timer cleared and listener removed, immediately', async () => {
    vi.useFakeTimers();
    const { ctl, added, removed } = watched();
    const w = bounded(never(), ctl.signal, 10_000);
    ctl.abort('shutdown');
    await expect(w).rejects.toMatchObject({ name: 'StageAborted', reason: 'shutdown' });
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the promise resolving or rejecting first also cleans up', async () => {
    vi.useFakeTimers();
    const a = watched();
    await expect(bounded(Promise.resolve(7), a.ctl.signal, 1000)).resolves.toBe(7);
    expect(a.removed).toHaveBeenCalledTimes(1);
    const b = watched();
    await expect(bounded(Promise.reject(new Error('db down')), b.ctl.signal, 1000)).rejects.toThrow('db down');
    expect(b.removed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an already aborted signal rejects at once without attaching anything', async () => {
    vi.useFakeTimers();
    const { ctl, added } = watched();
    ctl.abort('shutdown');
    await expect(bounded(never(), ctl.signal, 1000)).rejects.toMatchObject({ name: 'StageAborted' });
    expect(added).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a late rejection of the original promise after the wrapper gave up is handled (no unhandled rejection)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    process.on('unhandledRejection', onUnhandled);
    try {
      let lateReject!: (e: Error) => void;
      const p = new Promise<never>((_r, rej) => { lateReject = rej; });
      const ctl = new AbortController();
      await expect(bounded(p, ctl.signal, 20)).rejects.toThrow('operation timeout');
      lateReject(new Error('finished late'));
      const ctl2 = new AbortController(); ctl2.abort();
      bounded(Promise.reject(new Error('late too')), ctl2.signal).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
