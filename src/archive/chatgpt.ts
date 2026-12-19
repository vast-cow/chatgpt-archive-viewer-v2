import { uniqueAttachments } from "./attachments.ts";
import type { Attachments } from "./attachments.ts";
import type { Attachment, Conversation, Message, Reference } from "./types.ts";
import { dateString, pathSegment, requireId } from "./types.ts";

interface Part {
  content_type?: string;
  asset_pointer?: string;
  audio_asset_pointer?: Part;
  frames_asset_pointers?: Part[];
  video_container_asset_pointer?: Part;
  text?: string;
  name?: string;
}

interface SourceRef {
  type?: string;
  url?: string;
  title?: string;
  name?: string;
  id?: string;
  library_file_id?: string;
  alt?: string;
  refs?: (string | { turn_index?: number; ref_type?: string; ref_index?: number })[];
  items?: SourceRef[];
  fallback_items?: SourceRef[];
  sources?: SourceRef[];
  start_idx?: number;
  end_idx?: number;
  matched_text?: string;
  asset_pointer_links?: Part[];
}

interface RawMessage {
  id?: string;
  author?: { role?: string };
  create_time?: number;
  content?: { content_type?: string; parts?: (string | Part)[] };
  metadata?: {
    is_visually_hidden_from_conversation?: boolean;
    is_hidden?: boolean;
    is_user_system_message?: boolean;
    model_slug?: string;
    content_references?: SourceRef[];
    citations?: SourceRef[];
    attachments?: { id?: string; name?: string; library_file_id?: string }[];
  };
}

interface Node { parent?: string | null; children?: string[]; message?: RawMessage | null }
interface RawConversation {
  id?: string;
  conversation_id?: string;
  title?: string;
  current_node?: string;
  mapping?: Record<string, Node>;
  create_time?: number;
  update_time?: number;
  default_model_slug?: string;
  is_archived?: boolean;
  is_starred?: boolean;
}

const token = /([\w]+)([^]*)/g;
const referenceKey = (value: NonNullable<SourceRef["refs"]>[number]) => typeof value === "string" ? value :
  value?.turn_index !== undefined && value.ref_type && value.ref_index !== undefined
    ? `turn${value.turn_index}${value.ref_type}${value.ref_index}` : undefined;

function webReference(source: SourceRef): Reference | undefined {
  const fromAlt = source.alt?.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/);
  const url = source.url ?? fromAlt?.[2];
  if (!url || !/^https?:\/\//i.test(url)) return;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return;
    return { label: source.title || fromAlt?.[1] || parsed.hostname, url: parsed.href };
  } catch {
    return;
  }
}

function citations(text: string, sources: SourceRef[], anchor: string) {
  const inline = new Map<string, Reference[]>();
  const references: Reference[] = [];
  const index = new Map<string, number>();
  function add(reference: Reference) {
    const key = reference.url ?? reference.label;
    let number = index.get(key);
    if (!number) {
      references.push(reference);
      number = references.length;
      index.set(key, number);
    }
    return number;
  }
  const unkeyed: Reference[][] = [];
  for (const source of sources) {
    if (source.type === "hidden") continue;
    const items = [source, ...(source.items ?? []), ...(source.fallback_items ?? [])];
    const linked = items.flatMap((item) => {
      const ref = webReference(item);
      if (!ref) return [];
      for (const key of (item.refs ?? []).map(referenceKey)) if (key) inline.set(key, [ref]);
      return [ref];
    });
    const marker = source.matched_text ??
      (typeof source.start_idx === "number" ? text.slice(source.start_idx, source.end_idx) : undefined);
    if (marker && [...marker.matchAll(token)].length) inline.set(marker, linked);
    else if (linked.length && ["webpage", "webpage_extended", "grouped_webpages",
      "grouped_webpages_model_predicted_fallback"].includes(source.type ?? "")) unkeyed.push(linked);
  }
  const markers = [...text.matchAll(token)].filter(([, kind]) => kind === "cite");
  let next = 0;
  const markdown = text.replace(token, (literal, kind: string, payload: string) => {
    const ids = payload.split("").filter(Boolean);
    const ordered = kind === "cite" && unkeyed.length === markers.length ? unkeyed[next] : undefined;
    if (kind === "cite") next++;
    const links = inline.get(literal) ?? ids.flatMap((id) => inline.get(id) ?? []);
    const notes = links.length ? links : ordered ?? [{ label: [kind, ...ids].join(" ") }];
    return notes.map((ref) => {
      const number = add(ref);
      return `[${number}](#${anchor}-reference-${number})`;
    }).join(" ");
  });
  for (const source of sources) {
    if (source.type === "hidden") continue;
    for (const item of [source, ...(source.items ?? []), ...(source.fallback_items ?? []), ...(source.sources ?? [])]) {
      const ref = webReference(item);
      if (ref) add(ref);
    }
  }
  return { markdown, references };
}

function restoreMessage(id: string, raw: RawMessage, conversation: RawConversation, files: Attachments): Message | undefined {
  const role = raw.author?.role;
  const type = raw.content?.content_type;
  const meta = raw.metadata;
  if ((role !== "user" && role !== "assistant") ||
      (type !== "text" && type !== "multimodal_text") ||
      meta?.is_visually_hidden_from_conversation || meta?.is_hidden || meta?.is_user_system_message) return;
  const references = [...(meta?.content_references ?? []), ...(meta?.citations ?? [])];
  const attachments: Attachment[] = (meta?.attachments ?? [])
    .map((file) => files.resolve(file.id, file.name, file.library_file_id));
  function addPart(part: Part) {
    if (part.asset_pointer) attachments.push(files.resolve(part.asset_pointer, part.name));
    for (const subpart of [part.audio_asset_pointer, part.video_container_asset_pointer,
      ...(part.frames_asset_pointers ?? [])]) if (subpart && typeof subpart === "object") addPart(subpart);
  }
  const parts = (raw.content?.parts ?? []).flatMap((part) => {
    if (typeof part === "string") return [part];
    if (!part) return [];
    addPart(part);
    return part.content_type === "audio_transcription" && part.text ? [part.text] : [];
  });
  for (const ref of references) {
    if (ref.type === "file") attachments.push(files.resolve(ref.id, ref.name, ref.library_file_id));
    for (const part of ref.asset_pointer_links ?? []) {
      if (typeof part === "string") attachments.push(files.resolve(part));
      else if (part) addPart(part);
    }
  }
  const thread = conversation.conversation_id ?? conversation.id!;
  attachments.push(...files.forMessage(thread, raw.id ?? id));
  if (!parts.some((part) => part.trim()) && !attachments.length) return;
  return {
    id: pathSegment(id), role, ...citations(parts.join("\n\n"), references, `message-${pathSegment(id)}`),
    date: dateString(raw.create_time),
    model: role === "assistant" ? meta?.model_slug ?? conversation.default_model_slug : undefined,
    attachments: uniqueAttachments(attachments),
  };
}

export function restoreChatGPT(input: unknown, files: Attachments): Conversation {
  const raw = input as RawConversation;
  const id = requireId(raw?.conversation_id ?? raw?.id);
  const mapping = raw.mapping;
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) ||
      !raw.current_node || !Object.hasOwn(mapping, raw.current_node)) {
    throw new Error(`Invalid ChatGPT mapping or current_node for ${id}.`);
  }
  // Parent links are authoritative. Some exports omit children even when descendants exist.
  const children = new Map<string | null, string[]>();
  for (const [key, node] of Object.entries(mapping)) {
    const parent = node.parent ?? null;
    if (parent !== null && !Object.hasOwn(mapping, parent)) throw new Error(`Missing parent in ChatGPT conversation ${id}.`);
    const group = children.get(parent) ?? [];
    group.push(key);
    children.set(parent, group);
  }
  const messages: Message[] = [];
  const visible = new Map<string, string | undefined>();
  const leaves = new Set<string>();
  const parents = new Map<string, string | undefined>();
  const stack = (children.get(null) ?? []).slice().reverse();
  while (stack.length) {
    const key = stack.pop()!;
    const node = mapping[key];
    if (node.message !== undefined && node.message !== null && typeof node.message !== "object") {
      throw new Error(`Invalid message in ChatGPT conversation ${id}.`);
    }
    const parent = node.parent ? visible.get(node.parent) : undefined;
    const message = node.message && restoreMessage(key, node.message, raw, files);
    if (message) {
      message.parent = parent;
      messages.push(message);
      parents.set(message.id, parent);
      leaves.add(message.id);
      if (parent) leaves.delete(parent);
    }
    visible.set(key, message ? message.id : parent);
    const descendants = children.get(key) ?? [];
    for (let index = descendants.length - 1; index >= 0; index--) stack.push(descendants[index]);
  }
  if (visible.size !== Object.keys(mapping).length) throw new Error(`Cyclic ChatGPT mapping for ${id}.`);
  const selected: string[] = [];
  const endpoint = visible.get(raw.current_node);
  for (let node = endpoint; node; node = parents.get(node)) selected.push(node);
  selected.reverse();
  return {
    id, source: "chatgpt", title: typeof raw.title === "string" && raw.title.trim() ? raw.title : "",
    created: dateString(raw.create_time), updated: dateString(raw.update_time),
    archived: raw.is_archived === true, starred: raw.is_starred === true,
    messages, selected, alternatives: [...leaves].filter((leaf) => leaf !== endpoint),
  };
}
