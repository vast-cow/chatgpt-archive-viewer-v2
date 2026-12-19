import type { Attachments } from "./attachments.ts";
import { uniqueAttachments } from "./attachments.ts";
import type { CodeExcerpt, Conversation, Message, PullRequest, TurnStatus } from "./types.ts";
import { dateString, pathSegment, requireId } from "./types.ts";

interface Range {
  line_range_start?: number;
  line_range_end?: number | null;
}
interface Part extends Range {
  content_type?: string;
  path?: string;
  text?: string;
  asset_pointer?: string;
}
interface SnapshotFile {
  path: string;
  contents?: string | string[];
  line_range_contents?: (Range & { content?: string | string[] })[];
}
interface Item {
  type?: string;
  content?: Part[];
  files?: SnapshotFile[];
  pr_title?: string;
  pr_message?: string;
  output_diff?: {
    diff?: string;
    files_modified?: number;
    lines_added?: number;
    lines_removed?: number;
  };
  asset_pointer?: string;
  name?: string;
}
interface Turn {
  id?: string;
  role?: string;
  input_items?: Item[];
  output_items?: Item[];
  turn_status?: string;
  create_time?: string | number;
  model?: string;
}
interface RawConversation {
  id?: string;
  title?: string;
  archived?: boolean;
  starred?: boolean;
  created_at?: string | number;
  updated_at?: string | number;
  turns?: Turn[];
}

const languages: Record<string, string> = {
  cjs: "javascript", js: "javascript", mjs: "javascript", jsx: "jsx", ts: "typescript",
  tsx: "tsx", py: "python", rb: "ruby", rs: "rust", h: "c", hpp: "cpp",
  sh: "bash", yml: "yaml", md: "markdown", txt: "text",
};
const language = (path: string) => {
  const ext = path.split("/").at(-1)!.split(".").at(-1)!.toLowerCase();
  return languages[ext] ?? ext;
};

function excerpt(part: Part, file: SnapshotFile): CodeExcerpt | undefined {
  const start = Math.max(1, part.line_range_start ?? 1);
  const end = Math.max(start, part.line_range_end ?? start);
  const lines = new Map<number, string>();
  for (const segment of [{ line_range_start: 1, content: file.contents }, ...(file.line_range_contents ?? [])]) {
    if (!segment.content) continue;
    const source = typeof segment.content === "string" ? segment.content.split(/\r?\n/) : segment.content;
    const first = segment.line_range_start ?? 1;
    for (let number = Math.max(first, start); number <= end && number < first + source.length; number++) {
      lines.set(number, source[number - first]);
    }
  }
  if (!lines.size) return;
  const ordered = [...lines.keys()].sort((a, b) => a - b);
  const first = ordered[0];
  const last = ordered.at(-1)!;
  const text: string[] = [];
  for (const [index, number] of ordered.entries()) {
    if (index > 0 && number > ordered[index - 1] + 1) text.push("…");
    text.push(lines.get(number)!);
  }
  return { label: `${file.path}:L${first}${last > first ? `–L${last}` : ""}`,
    firstLine: first, language: language(file.path), text: text.join("\n") };
}

function status(value?: string): TurnStatus | undefined {
  const state = value?.split(".").at(-1)?.toUpperCase();
  if (state === "COMPLETED") return "completed";
  if (state === "FAILED") return "failed";
  if (state === "CANCELLED" || state === "CANCELED" || state === "INTERRUPTED") return "interrupted";
}

export function restoreCodex(input: unknown, files: Attachments): Conversation {
  const raw = input as RawConversation;
  const id = requireId(raw?.id);
  if (!Array.isArray(raw.turns)) throw new Error(`Invalid Codex turns for ${id}.`);
  const messages: Message[] = [];
  const snapshots = new Map<string, SnapshotFile>();
  const ids = new Set<string>();
  for (const turn of raw.turns) {
    if (turn.role !== "user" && turn.role !== "assistant") throw new Error(`Invalid Codex turn role in ${id}.`);
    const messageId = pathSegment(requireId(turn.id));
    if (ids.has(messageId)) throw new Error(`Duplicate Codex turn in ${id}.`);
    ids.add(messageId);
    const items = turn.role === "user" ? (turn.input_items ?? []) : (turn.output_items ?? []);
    const current = new Map<string, SnapshotFile>();
    for (const item of items) {
      if (item.type === "partial_repo_snapshot") {
        for (const file of item.files ?? []) current.set(file.path, file);
      }
    }
    const excerpts = new Map<string, CodeExcerpt>();
    const references: NonNullable<Message["references"]> = [];
    const attachments: Message["attachments"] = [];
    const pulls: PullRequest[] = [];
    const text: string[] = [];
    for (const item of items) {
      if (item.type === "image_asset_pointer") attachments.push(files.resolve(item.asset_pointer, item.name ?? "Image"));
      if (item.type === "pr" || item.type === "follow_up_diff") {
        const diff = item.output_diff;
        pulls.push({
          title: item.pr_title ?? "", description: item.pr_message ?? "",
          files: diff?.files_modified, added: diff?.lines_added, removed: diff?.lines_removed,
          diff: diff?.diff ? { label: "Diff", language: "diff", text: diff.diff } : undefined,
        });
      }
      if (item.type !== "message") continue;
      let markdown = "";
      for (const part of item.content ?? []) {
        if (part.content_type === "text") {
          markdown += part.text ?? "";
        } else if (part.content_type === "repo_file_citation" && part.path) {
          const file = current.get(part.path) ?? snapshots.get(part.path);
          const code = file && excerpt(part, file);
          if (code) excerpts.set(code.label, code);
          else references.push({ label: `${part.path}${part.line_range_start ? `:${part.line_range_start}` : ""}` });
        } else if (part.content_type === "image_asset_pointer_citation") {
          attachments.push(files.resolve(part.asset_pointer, "Image"));
        }
      }
      if (markdown.trim()) text.push(markdown);
    }
    for (const [path, file] of current) snapshots.set(path, file);
    messages.push({
      id: messageId, parent: messages.at(-1)?.id, role: turn.role, markdown: text.join("\n\n"),
      date: dateString(turn.create_time), model: turn.model, status: status(turn.turn_status),
      attachments: uniqueAttachments(attachments), excerpts: [...excerpts.values()], pulls,
      references: [...new Map(references.map((ref) => [ref.label, ref])).values()],
    });
  }
  return {
    id, source: "codex", title: typeof raw.title === "string" && raw.title.trim() ? raw.title : "",
    created: dateString(raw.created_at), updated: dateString(raw.updated_at),
    archived: raw.archived === true, starred: raw.starred === true,
    messages, selected: messages.map(({ id }) => id), alternatives: [],
  };
}
