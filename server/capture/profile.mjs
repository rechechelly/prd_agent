import { seal, unseal, setting, set, transaction } from "../storage.mjs";

const key = "capture_profile_v1";
const valid = cookie => cookie.expires === -1 || cookie.expires > Date.now() / 1000;
const cookieKey = c => JSON.stringify([c.domain, c.path, c.name, c.partitionKey]);
const localKey = item => JSON.stringify([item.origin, item.name]);
const locals = state => state.origins.flatMap(({ origin, localStorage }) =>
  localStorage.map(entry => ({ ...entry, origin })));

function read() {
  const value = unseal(setting(key));
  const state = value ? JSON.parse(value) : { cookies: [], origins: [] };
  state.cookies = state.cookies.filter(valid);
  return state;
}

// Apply only this browser's changes. A stale tab must not undo a sign-out
// or overwrite a different login that has already been saved.
function merge(before, after, latest, identify) {
  const index = list => new Map(list.map(item => [identify(item), item]));
  const initial = index(before), current = index(after), result = index(latest);
  for (const id of new Set([...initial.keys(), ...current.keys()])) {
    const old = JSON.stringify(initial.get(id));
    if (old === JSON.stringify(current.get(id)) || old !== JSON.stringify(result.get(id))) continue;
    if (current.has(id)) result.set(id, current.get(id));
    else result.delete(id);
  }
  return [...result.values()];
}

export function captureProfile() {
  const storageState = read();
  return {
    storageState,
    async save(context) {
      const state = await context.storageState();
      if (JSON.stringify(state) === JSON.stringify(storageState)) return;
      transaction(() => {
        const latest = read();
        const cookies = merge(storageState.cookies, state.cookies, latest.cookies, cookieKey).filter(valid);
        const sites = new Map();
        for (const { origin, ...entry } of merge(locals(storageState), locals(state), locals(latest), localKey)) {
          if (!sites.has(origin)) sites.set(origin, []);
          sites.get(origin).push(entry);
        }
        const origins = Array.from(sites, ([origin, localStorage]) => ({ origin, localStorage }));
        set(key, seal(JSON.stringify({ cookies, origins })));
      });
    },
  };
}
