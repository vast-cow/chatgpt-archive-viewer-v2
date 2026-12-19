import { createIntlTokenizer } from "./tokenize.ts";
import { searchFields } from "./types.ts";
import type { SearchDocument, SegmentedDocument } from "./types.ts";

export function createDocumentSegmenter(tokenize = createIntlTokenizer()) {
  return (documents: SearchDocument[]) => documents.map((document) => {
    const segmented = { id: document.id } as SegmentedDocument;
    for (const field of searchFields) {
      const counts = new Map<string, number>();
      for (const token of tokenize(document[field])) counts.set(token, (counts.get(token) ?? 0) + 1);
      segmented[field] = [...counts];
    }
    return segmented;
  });
}
