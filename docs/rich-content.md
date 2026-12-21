# Rich content in ChatGPT exports

The viewer renders rich markup in ChatGPT assistant messages. The message copy button and the **Original text** disclosure retain the exported text, including custom markup. User messages, Codex transcripts, and Markdown code examples follow the regular Markdown pipeline.

Citations use reference identifiers or explicit marker ranges from the export. Search result metadata supplies titles for matching URLs. Domain-grouped results without identifiers cannot establish the target of a citation. In that case the badge retains the identifier in its tooltip. Saved file references can link to attachments through the message's reference list.

Writing blocks have their own Markdown region. Code blocks use the same highlighting, copy control, and optional full-text code search as fenced code. Search indexes visible link and writing labels and omits reference identifiers and widget payloads.

A micromark extension recognizes proprietary syntax in ChatGPT assistant responses. Its mdast nodes carry the layout tree, citations, older quote and media markers, and template expressions alongside Markdown. The build walks that tree to produce HTML, body text, headings, and code for search.

Cards, boxes, rows, columns, grids, lists, and tables can contain other components or Markdown. A matched container spans blank lines and establishes a common indentation from its direct children. Raw code keeps its indentation even when it starts to the left of the containing layout. Spaces and tabs follow Markdown indentation rules. Fences, inline code, math, escapes, and ambiguous indented examples keep their normal interpretation. CodeBlock, AppBlock, script, and style bodies have dedicated parsing rules. Incomplete constructs leave readable surrounding text, and structurally incomplete widgets stay inert.

Layout values accept quoted text, numbers, booleans, and literal objects. Semantic colors follow the viewer theme, and grids stack at narrow viewport widths.

The build renders charts and SVG from saved data. Charts include an expandable data table. SVG attributes and references are scoped to each drawing. Inline and display math use the viewer's MathJax pipeline.

The build-time expression grammar accepts literal values, local declarations, property reads, selected numeric and string operations, conditions, repetitions, and template literals. Expressions outside that grammar leave a readable fallback and the original text available for inspection. Chained `{:else if}` clauses can appear as literal text.

Media components use saved attachments and exported metadata where available. Remote image previews load through a separate page with a no-referrer policy. Image queries, names, prices, locations, and saved destinations remain visible when the export lacks a retrievable image or service response. Location links use the saved URL or coordinates. The viewer does not query a product catalog or run an image search to fill gaps in the archive.

## Interactive widgets

Interactive widgets run automatically when they enter the viewport. Archived JavaScript can send widget contents and any entered values to external services. Each widget runs in its own sandboxed iframe with an opaque origin. The viewer sends the iframe its widget template and rendered fragments, and the iframe uses a dedicated page with its own policy. Ordinary Markdown code and scripts remain inert. Restarting a widget clears its state. Switching conversations removes the old widget frames.

The runtime supports state and memo hooks, control handlers, template expressions and scripts, and AppBlock bindings and update callbacks. **Review generated message** shows the text that a widget proposes for a new turn and lets you copy it. This feature does not call ChatGPT. External requests remain subject to browser rules such as CORS and mixed content. Exported widgets that depend on ChatGPT-only APIs or missing payloads may show an error with the original text available for inspection.

The sandbox and separate execution document follow the [iframe sandbox rules](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox) and the [Content Security Policy inheritance rules](https://www.w3.org/TR/CSP3/#security-inherit-csp).

## Archive coverage

The archive scan found rich markup or a legacy marker in about 10,800 of 21,861 ChatGPT conversations. The rendered conventions include cards and standalone boxes, SVG drawings, charts, media results, and interactive controls. The viewer also handles the legacy citation forms embedded in `genui`.

The indentation regression audit identified 352 responses across 311 conversations where the earlier Markdown parse classified a layout delimiter as indented code and component markup appeared in the display. The rebuilt responses cleared the same display check. The comparison matched conversation and message IDs and excluded code, original-text disclosures, tooltips, and widget templates.

An unresolved reference identifier remains available on its badge and in the original message. Product offers, image results, map markers, and charts can only be reconstructed from the values and URLs present in the export. Proprietary learning widgets and service-backed `dil` payloads that only identify a hosted component cannot be replayed. Pronunciation and forecast markers can fall back to saved text or metadata when their original playable or interactive content is missing. Unknown or truncated markers and expressions that fail in the browser remain inspectable in the original message.
