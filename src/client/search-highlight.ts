type Range = { start: number; end: number };

const graphemes = (() => {
  try {
    return new Intl.Segmenter(undefined, { granularity: "grapheme" });
  } catch {
    return undefined;
  }
})();

export function highlightTerms(terms: readonly string[]): string[] {
  return [...new Set(terms.map((term) => term.normalize("NFKC").toLowerCase()).filter(Boolean))];
}

function normalizedSpans(text: string, normalized: string): Range[] {
  const parts = graphemes?.segment(text) ??
    Array.from(text.matchAll(/\P{M}\p{M}*|\p{M}+/gu), ({ 0: segment, index }) => ({ segment, index }));
  const spans: Range[] = [];
  let offset = 0;
  for (const { segment, index } of parts) {
    const piece = segment.normalize("NFKC");
    if (!normalized.startsWith(piece, offset)) break;
    const range = { start: index, end: index + segment.length };
    for (let unit = 0; unit < piece.length; unit++) spans.push(range);
    offset += piece.length;
  }
  if (offset === normalized.length) return spans;

  // NFKC can compose across original grapheme boundaries, for example with half-width Hangul.
  // Extend the source span whenever adding a segment rewrites part of the normalized prefix.
  spans.length = 0;
  let previous = "";
  for (const { segment, index } of parts) {
    const end = index + segment.length;
    const prefix = text.slice(0, end).normalize("NFKC");
    let common = 0;
    for (const character of previous) {
      if (!prefix.startsWith(character, common)) break;
      common += character.length;
    }
    const range = { start: spans[common]?.start ?? index, end };
    spans.length = common;
    while (spans.length < prefix.length) spans.push(range);
    previous = prefix;
  }
  return spans;
}

export function findHighlightRanges(text: string, terms: readonly string[]): Range[] {
  const normalized = text.normalize("NFKC");
  const folded = normalized.toLowerCase();
  const matches: Range[] = [];
  for (const term of terms) {
    if (!term) continue;
    for (let index = folded.indexOf(term); index !== -1; index = folded.indexOf(term, index + 1)) {
      matches.push({ start: index, end: index + term.length });
    }
  }
  if (!matches.length) return [];

  let spans = normalizedSpans(text, normalized);
  if (folded.length !== normalized.length) {
    // Use the whole string for contextual casing and each character's width for the offset map.
    const foldedSpans: Range[] = [];
    let offset = 0;
    for (const character of normalized) {
      const width = character.toLowerCase().length;
      for (let unit = 0; unit < width; unit++) foldedSpans.push(spans[offset]);
      offset += character.length;
    }
    spans = foldedSpans;
  }
  const original = matches.map(({ start, end }) => ({ start: spans[start].start, end: spans[end - 1].end }));
  original.sort((a, b) => a.start - b.start);
  const merged: Range[] = [];
  for (const range of original) {
    const previous = merged.at(-1);
    if (previous && range.start < previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  return merged;
}

export function appendHighlightedText(parent: HTMLElement, text: string, terms: readonly string[]) {
  let offset = 0;
  for (const { start, end } of findHighlightRanges(text, terms)) {
    if (offset < start) parent.append(text.slice(offset, start));
    const mark = parent.ownerDocument.createElement("mark");
    mark.textContent = text.slice(start, end);
    parent.append(mark);
    offset = end;
  }
  if (offset < text.length) parent.append(text.slice(offset));
}
