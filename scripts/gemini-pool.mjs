// One managed browser per profile in this MCP process. Each caller owns one tab.
export function browserPool(acquire, launch, maxTabs = 2) {
  const profiles = new Map();
  async function start(profile, signal, longQueue) {
    const release = await acquire(profile, signal, longQueue);
    try {
      signal.throwIfAborted();
      const edge = await launch(signal, profile);
      return { edge, release };
    } catch (err) {
      release();
      throw err;
    }
  }
  return async function withBrowser(profile, signal, run, longQueue = false) {
    let slot = profiles.get(profile);
    if (!slot) {
      const controller = new AbortController();
      slot = { controller, ready: start(profile, controller.signal, longQueue), count: 0, tabs: 0, queue: new Set() };
      profiles.set(profile, slot);
    }
    slot.count++;
    let abort, reserved = false;
    try {
      signal.throwIfAborted();
      const { edge } = await Promise.race([slot.ready, new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      })]);
      signal.throwIfAborted();
      if (slot.tabs >= maxTabs) {
        await new Promise((resolve, reject) => {
          const admit = () => {
            signal.removeEventListener('abort', cancel);
            slot.queue.delete(admit);
            resolve();
          };
          const cancel = () => { slot.queue.delete(admit); reject(signal.reason); };
          signal.addEventListener('abort', cancel, { once: true });
          slot.queue.add(admit);
        });
      } else slot.tabs++;
      reserved = true;
      signal.throwIfAborted();
      return await run(edge);
    } finally {
      if (reserved) {
        const next = slot.queue.values().next().value;
        if (next) next();
        else slot.tabs--;
      }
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
