// One managed browser per profile in this MCP process. Each caller owns one tab.
export function browserPool(acquire, launch) {
  const profiles = new Map();
  async function start(profile, signal) {
    const release = await acquire(profile, signal);
    try {
      signal.throwIfAborted();
      const edge = await launch(signal, profile);
      return { edge, release };
    } catch (err) {
      release();
      throw err;
    }
  }
  return async function withBrowser(profile, signal, run) {
    let slot = profiles.get(profile);
    if (!slot) {
      const controller = new AbortController();
      slot = { controller, ready: start(profile, controller.signal), count: 0 };
      profiles.set(profile, slot);
    }
    slot.count++;
    let abort;
    try {
      signal.throwIfAborted();
      const { edge } = await Promise.race([slot.ready, new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      })]);
      signal.throwIfAborted();
      return await run(edge);
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
      if (--slot.count === 0) {
        profiles.delete(profile);
        slot.controller.abort();
        const owner = await slot.ready.catch(() => null);
        if (owner) {
          try { await owner.edge.stop(); } finally { owner.release(); }
        }
      }
    }
  };
}
