import type { MediaResource } from "../rich/media.ts";

export type Source = "chatgpt" | "codex";
export type TurnStatus = "completed" | "interrupted" | "failed";

export interface Attachment {
  name: string;
  path?: string;
}

export interface Reference {
  label: string;
  url?: string;
  keys?: string[];
  attachment?: string;
}

export interface CodeExcerpt {
  label: string;
  language: string;
  text: string;
  firstLine?: number;
}

export interface PullRequest {
  title: string;
  description: string;
  files?: number;
  added?: number;
  removed?: number;
  diff?: CodeExcerpt;
}

export interface Message {
  id: string;
  parent?: string;
  role: "user" | "assistant";
  markdown: string;
  date?: string;
  model?: string;
  status?: TurnStatus;
  attachments: Attachment[];
  references?: Reference[];
  media?: MediaResource[];
  excerpts?: CodeExcerpt[];
  pulls?: PullRequest[];
}

export interface Conversation {
  id: string;
  source: Source;
  title: string;
  created?: string;
  updated?: string;
  archived: boolean;
  starred: boolean;
  messages: Message[];
  selected: string[];
  alternatives: string[];
}

export function dateString(value: unknown): string | undefined {
  if (typeof value !== "number" && typeof value !== "string") return;
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  if (Number.isFinite(date.getTime())) return date.toISOString();
}

export function pathSegment(id: string): string {
  if (/^[a-z\d_-]+$/i.test(id)) return id;
  return "~" + Buffer.from(id, "utf8").toString("base64url");
}

export function requireId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Missing conversation or message ID.");
  return value;
}
