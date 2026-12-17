// One local timer and one in-flight collector per Task on this connection.
export function taskMonitor(store, check, notify, {retryMs=30000}={}) {
  const watches = new Map();
  const subscriptions = new Set();
  const paused = new Map();
  const stop = new AbortController();

  function finish(id, state, error) {
    const watch = watches.get(id);
    if (watch) {
      clearTimeout(watch.timer);
      watches.delete(id);
      for (const done of watch.waiters) done(error);
    }
    if (error) paused.set(id, error);
    if (subscriptions.delete(id) && !stop.signal.aborted) notify(id, state);
  }

  function schedule(id, watch, delay) {
    watch.timer = setTimeout(async () => {
      try {
        await check(id, stop.signal);
        if (watches.get(id) !== watch) return;
        const record = store.load(id);
        if (!record) throw new Error('Task expired.');
        if (record.state !== 'running') return finish(id,record.state);
        schedule(id,watch,Math.min(record.next,record.deadline)-Date.now());
      } catch (error) {
        if (watches.get(id) !== watch) return;
        if (!stop.signal.aborted && /profile busy|collection busy/i.test(error.message))
          return schedule(id,watch,retryMs);
        finish(id,'paused',error);
      }
    },Math.max(0,delay));
  }

  function watch(id, subscribe=false) {
    stop.signal.throwIfAborted();
    const record = store.load(id);
    if (!record) throw new Error('Unknown or expired job.');
    paused.delete(id);
    if (subscribe) subscriptions.add(id);
    if (record.state !== 'running') {
      finish(id,record.state);
      return;
    }
    if (!watches.has(id)) {
      const entry={waiters:new Set()};
      watches.set(id,entry);
      schedule(id,entry,Math.min(record.next,record.deadline)-Date.now());
    }
    return watches.get(id);
  }

  function wait(id, signal) {
    signal.throwIfAborted();
    const entry=watch(id);
    if (!entry) return Promise.resolve();
    if (entry.waiters.size>=4) throw new Error('Too many Task waiters.');
    return new Promise((resolve,reject)=>{
      const cancel=()=>done(signal.reason);
      const done=error=>{
        entry.waiters.delete(done);
        signal.removeEventListener('abort',cancel);
        if (error) reject(error);
        else resolve();
      };
      signal.addEventListener('abort',cancel,{once:true});
      entry.waiters.add(done);
    });
  }

  return {
    watch,wait,
    watching:id=>watches.has(id),
    status:id=>paused.has(id)?'paused':store.load(id)?.state,
    unsubscribe:id=>subscriptions.delete(id),
    refresh(id) {
      const record=store.load(id);
      if (record && record.state!=='running') finish(id,record.state);
    },
    close(){
      stop.abort(new Error('Monitor disconnected. Resume with the same Task ID.'));
      for (const id of watches.keys()) finish(id,'paused',stop.signal.reason);
      subscriptions.clear();
      paused.clear();
    }
  };
}
