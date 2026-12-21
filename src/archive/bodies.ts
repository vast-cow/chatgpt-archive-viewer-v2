export interface ConversationBody {
  id: string;
  title: string;
  hasMath: boolean;
  html: string;
}

export const bodyDirectory = "bodies";
export const mappingDirectory = "body-map";
export const bucketCount = 256;
export const digestPattern = /^[a-f0-9]{64}$/;
export const mappingFilePattern = /^[a-f0-9]{2}-[a-f0-9]{64}\.json\.gz$/;

export function bodyBucket(id: string): number {
  // FNV-1a partitions IDs deterministically in both Node and the browser.
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  }
  return hash & 0xff;
}

export function bucketPrefix(bucket: number): string {
  return bucket.toString(16).padStart(2, "0");
}
