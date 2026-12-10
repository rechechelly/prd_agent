// Some realtime models start a new language-tagged hypothesis inside one utterance.
// Only align text across those explicit boundaries. Repetitions inside speech are literal.
const windowHeader = /(?:^|\n)language [^\n<]+<asr_text>/g;
const partialHeader = /(?:^|\n)language[^\n]*$/;
const wordCharacter = /[\p{L}\p{M}\p{N}]/gu;

function appendWindow(previous, next, partial) {
  if (!previous || !next) return previous || next;
  const tail = previous.slice(-2048);
  const chars = [...tail.matchAll(wordCharacter)];
  const left = chars.map(match => match[0].toLowerCase());
  const right = (next.slice(0, 2048).match(wordCharacter) || []).map(c => c.toLowerCase());
  if (partial && left.join("").includes(right.join(""))) return previous;
  // Ignore short coincidences and keep punctuation/spelling outside the shared suffix.
  for (let length = Math.min(left.length, right.length, 512); length >= 4; length--) {
    const start = left.length - length;
    if (left[start] !== right[0]) continue;
    if (left.slice(start).every((c, i) => c === right[i]))
      return previous.slice(0, previous.length - tail.length + chars[start].index) + next;
  }
  return previous + "\n" + next;
}

export function decodeWindows(raw, partial = false) {
  const windows = raw.split(windowHeader);
  const last = windows.length - 1;
  if (partial) windows[last] = windows[last].replace(partialHeader, "");
  if (!last) return { text: windows[0], multiple: false };
  let result = windows[0];
  for (let i = 1; i < windows.length; i++)
    result = appendWindow(result, windows[i], partial && i === windows.length - 1);
  return { text: result, multiple: windows.length > 2 };
}
