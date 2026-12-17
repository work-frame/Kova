/**
 * Tracks database work that a request starts without waiting for it (audit rows, session "last used" times).
 *
 * In production this only records each promise while it runs. Tests use it so that resetting the database between
 * tests can wait for every such write, including one that has been called but has not yet asked for a connection,
 * and can stop new ones from starting while the tables are wiped (a gate). Without it, a late write from one test
 * could land in the next test's empty tables.
 */
const running = new Set<Promise<unknown>>();
type Gate = { opened: Promise<void>; open: () => void; calls: Promise<unknown>[] };
let gate: Gate | null = null;

function newGate(): Gate {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  return { opened, open, calls: [] };
}

/** Open a gate that is no longer the current one, and report what waited at it */
function openGate(g: Gate): GateRelease {
  g.open();
  return { held: g.calls.length, settled: Promise.allSettled(g.calls).then(() => undefined) };
}

/**
 * Run background work and track it from the moment of the call. If a gate is closed, the work waits at it
 * (it does not start, so it cannot touch the database) and runs once that gate opens.
 */
export function trackBackground<T>(fn: () => Promise<T>): Promise<T> {
  const start = () => {
    const p = fn();
    running.add(p);
    p.then(() => running.delete(p), () => running.delete(p));
    return p;
  };
  if (!gate) return start();
  const held = gate.opened.then(start);
  gate.calls.push(held);
  return held;
}

/** Result of opening a gate: how many calls waited at it, and a promise that settles when all of them have settled */
export type GateRelease = { held: number; settled: Promise<void> };

/**
 * A closed gate held by one caller (the test reset). There is never a moment between rotate() and release() when
 * no gate is closed: rotate() puts the next closed gate in place before it opens the previous one, in the same
 * synchronous step. Only release() removes the gate.
 */
export type GateHold = {
  /** Calls waiting at the current gate */
  readonly held: number;
  /** True once release() has run */
  readonly released: boolean;
  /** Close a new gate first, then open the current one. Calls made from now on (including by released work) wait. */
  rotate(): GateRelease;
  /** Open the current gate and remove it, synchronously. Later calls run at once. Calling it again does nothing. */
  release(): GateRelease;
};

export const backgroundWork = {
  /** Background work that has passed the gate and has not settled yet */
  get running() { return running.size; },

  /** True while a gate is closed */
  get gated() { return gate !== null; },

  /**
   * Close the gate and return the hold. Released calls start just after their gate opens (not immediately), so a
   * caller that must not leave them running waits for `settled`, not only for `drain`.
   */
  hold(): GateHold {
    if (gate) throw new Error('backgroundWork.hold(): a gate is already closed');
    let current = newGate();
    gate = current;
    let done = false;
    return {
      get held() { return current.calls.length; },
      get released() { return done; },
      rotate() {
        if (done) throw new Error('backgroundWork: rotate() after release()');
        const previous = current;
        current = newGate();
        gate = current;                 // the next gate is closed before the previous one opens
        return openGate(previous);
      },
      release() {
        if (done) return { held: 0, settled: Promise.resolve() };
        done = true;
        if (gate === current) gate = null;
        return openGate(current);
      },
    };
  },

  /** Wait until all running background work has settled, or fail clearly after limitMs */
  async drain(limitMs: number): Promise<void> {
    const deadline = Date.now() + limitMs;
    while (running.size > 0) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`${running.size} background database write(s) still running after ${limitMs} ms`);
      await Promise.race([
        Promise.allSettled([...running]),
        new Promise((r) => setTimeout(r, Math.min(left, 50))),
      ]);
    }
  },
};
