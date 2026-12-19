import { WordSegmenter } from "icu";
import { isSearchToken, normalizeSearchText } from "./tokenize.ts";

export function createIcuTokenizer() {
  const segmenter = WordSegmenter.createAuto();
  return (text: string) => {
    const normalized = normalizeSearchText(text);
    const breaks = segmenter.segment(normalized);
    const tokens: string[] = [];
    let start = 0;
    for (let end = breaks.next(); end !== -1; end = breaks.next()) {
      const token = normalized.slice(start, end);
      if (isSearchToken(token)) tokens.push(token);
      start = end;
    }
    return tokens;
  };
}
