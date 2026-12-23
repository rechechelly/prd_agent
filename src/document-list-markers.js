const bullets = ["disc", "circle", "square"];
const numbers = ["decimal", "lower-alpha", "lower-roman"];

// A nested list cancels its parent's manual inset. Only the current item's
// Tab offset adds to the depth of the actual list containers.
export function listMarkers(depth, { ordered, start = 1, type }) {
  const styles = ordered ? numbers : bullets;
  const counters = [{ indent: 0, next: start }];
  return indent => {
    if (!Number.isSafeInteger(indent) || indent < 0) indent = 0;
    // Leave top-level defaults and explicitly formatted lists to the browser.
    const marker = indent || (depth && !type) ? styles[(depth + indent) % styles.length] : undefined;
    if (!ordered) return { marker };

    // Keep native numbering within a run. On a level change, start a new
    // sequence or resume the outer one without counting its indented items.
    const changed = counters.at(-1).indent !== indent;
    while (counters.at(-1).indent > indent) counters.pop();
    if (counters.at(-1).indent < indent) counters.push({ indent, next: 1 });
    const value = counters.at(-1).next++;
    return { marker, value: changed ? value : undefined };
  };
}
