// Preserve complete Unicode code points even when a transport budget is tight.
export function compactText(text: string, bytes = 512) {
  let used = 0;
  let end = 0;
  for (const char of text) {
    used += Buffer.byteLength(char);
    if (used > bytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

// Share the primary budget before spending space on repeated parent context.
// Inputs are ordered by delivery priority. Small messages return unused space.
export function previewLengths(texts: string[], budget = 12000) {
  const sizes = texts.map(() => 0);
  let active = texts.map((s, i) => ({ i, max: Math.min(1200, s.length) }));
  while (active.length && budget) {
    const share = Math.max(1, Math.floor(budget / active.length));
    active = active.filter(({ i, max }) => {
      const n = Math.min(share, max - sizes[i], budget);
      sizes[i] += n;
      budget -= n;
      return sizes[i] < max;
    });
  }
  return sizes;
}

export function previewText(text: string, size: number) {
  if (size < text.length && size > 0 && /[\uD800-\uDBFF]/.test(text[size - 1]))
    size--;
  return text.slice(0, size);
}
