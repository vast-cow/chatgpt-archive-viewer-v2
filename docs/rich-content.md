# Rich content in ChatGPT exports

The viewer renders rich markup in ChatGPT assistant messages. The message copy button and the **Original text** disclosure retain the exported text, including custom markup. User messages, Codex transcripts, and Markdown code examples follow the regular Markdown pipeline.

Citations use reference identifiers or explicit marker ranges from the export. Search result metadata supplies titles for matching URLs. Domain-grouped results without identifiers cannot establish the target of a citation. In that case the badge retains the identifier in its tooltip. Saved file references can link to attachments through the message's reference list.

Writing blocks have their own Markdown region. Code blocks use the same highlighting, copy control, and optional full-text code search as fenced code. Search indexes visible link and writing labels and omits reference identifiers and widget payloads.

Cards, boxes, rows, columns, grids, lists, and tables can contain other components or Markdown. Layout values accept quoted text, numbers, booleans, and literal objects. Semantic colors follow the viewer theme, and grids stack at narrow viewport widths.

The build renders charts and SVG from saved data. Charts include an expandable data table. SVG attributes and references are scoped to each drawing. Inline and display math use the viewer's MathJax pipeline.

The build-time expression grammar accepts literal values, local declarations, property reads, selected numeric and string operations, conditions, repetitions, and template literals. Expressions outside that grammar leave a readable fallback and the original text available for inspection.

Media components use saved attachments and exported metadata where available. Remote image previews load through a separate page with a no-referrer policy. Image queries, names, prices, locations, and saved destinations remain visible when the export lacks a retrievable image or service response. Location links use the saved URL or coordinates. The viewer does not query a product catalog or run an image search to fill gaps in the archive.
