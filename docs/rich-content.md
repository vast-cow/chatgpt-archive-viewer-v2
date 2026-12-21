# Rich content in ChatGPT exports

The viewer renders rich markup in ChatGPT assistant messages. The message copy button and the **Original text** disclosure retain the exported text, including custom markup. User messages, Codex transcripts, and Markdown code examples follow the regular Markdown pipeline.

Citations use reference identifiers or explicit marker ranges from the export. Search result metadata supplies titles for matching URLs. Domain-grouped results without identifiers cannot establish the target of a citation. In that case the badge retains the identifier in its tooltip. Saved file references can link to attachments through the message's reference list.

Writing blocks have their own Markdown region. Code blocks use the same highlighting, copy control, and optional full-text code search as fenced code. Search indexes visible link and writing labels and omits reference identifiers and widget payloads.

Cards, boxes, rows, columns, grids, lists, and tables can contain other components or Markdown. Layout values accept quoted text, numbers, booleans, and literal objects. Semantic colors follow the viewer theme, and grids stack at narrow viewport widths.
