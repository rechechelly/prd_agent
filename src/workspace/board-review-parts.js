// Review connected edits together when a changed connector depends on changed endpoints.
export function splitBoardPatch(patch, scene, id) {
  const touched = new Set([...patch.remove, ...patch.elements.map(e => e.id)]);
  const connections = new Map();
  for (const e of [...scene, ...patch.elements]) {
    for (const other of [e.from, e.to, e.startBinding?.elementId, e.endBinding?.elementId, e.containerId]) {
      if (!other || !touched.has(other) || !touched.has(e.id)) continue;
      for (const [a,b] of [[e.id,other],[other,e.id]]) {
        if (!connections.has(a)) connections.set(a, []);
        connections.get(a).push(b);
      }
    }
  }
  const group = new Set([id]);
  for (const current of group) for (const linked of connections.get(current) || []) group.add(linked);
  function partition(selected) {
    return {...patch, remove:patch.remove.filter(key => group.has(key) === selected),
      elements:patch.elements.filter(e => group.has(e.id) === selected)};
  }
  return [partition(true), partition(false)];
}
