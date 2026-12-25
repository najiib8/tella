// Saves one document per task or event. Uses the artifact's private per-person storage when the
// page is published, and this browser's localStorage when it is run locally.
const KEY = 'daywright-v1';

function local(onChange) {
  let data = {};
  const read = () => { try { data = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* keep memory */ } };
  read();
  addEventListener('storage', e => { if (e.key === KEY) { read(); onChange({ ...data }); } });
  onChange({ ...data });
  return {
    async save(id, doc) {
      read();
      if (doc) data[id] = doc; else delete data[id];
      localStorage.setItem(KEY, JSON.stringify(data));
    },
  };
}

function remote(db, userId, onChange, onError) {
  const path = `data/users/${userId}`, coll = db.collection(path);
  const toMap = snap => Object.fromEntries(snap.docs.map(d => [d.id, structuredClone(d.data())]));
  let pending = 0, queue = Promise.resolve(), started = false;
  coll.onSnapshot(snap => {
    // An empty cached answer does not prove the plan is empty, so wait for the server.
    if (pending || (!started && !snap.docs.length && snap.metadata?.fromCache)) return;
    started = true;
    onChange(toMap(snap));
  }, onError);
  return {
    save(id, doc) {
      pending++;
      const ref = db.doc(`${path}/${id}`);
      const job = queue.then(() => doc ? ref.set(doc) : ref.delete());
      queue = job.catch(() => {}).then(async () => {
        if (--pending) return;
        try { const snap = await coll.get(); if (!pending) onChange(toMap(snap)); } catch (e) { onError(e); }
      });
      return job;
    },
  };
}

export async function openStore({ onChange, onError, onMode }) {
  if (window.claude?.use) {
    const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
    const id = db && user && await user.id();
    if (id) { onMode('account'); return remote(db, id, onChange, onError); }
  }
  onMode('browser');
  return local(onChange);
}
