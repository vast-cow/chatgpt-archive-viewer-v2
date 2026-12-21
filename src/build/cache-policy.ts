import { searchKinds, searchManifestFile } from "../search/types.ts";
import { bodyDirectory, mappingDirectory } from "../archive/bodies.ts";

export const headersFile = "_headers";
export const revalidate = "private, no-cache";
export const noStore = "no-store";

const oneYear = "private, max-age=31536000, immutable";
const thirtyDays = "private, max-age=2592000, immutable";
const oneDay = "private, max-age=86400";
const gzipOneYear = `${oneYear}, no-transform`;
const gzipRevalidate = `${revalidate}, no-transform`;

const searchStems = ["recent", "details", ...searchKinds];
const chunkStems = ["chunk", "search-ui", "title-search"];
const imageExtensions = ["png", "jpg", "gif", "webp", "avif"];
const attachmentStem = "attachments/([a-f0-9]{64})";
export const attachmentPath = new RegExp(`^${attachmentStem}\\.(?:${[...imageExtensions, "bin"].join("|")})$`);

// Pages patterns cover the generated filenames. Preview also checks the hash format
// so it can safely serve other files from existing builds.
const rules = [
  {
    patterns: [`${bodyDirectory}/:hash.json.gz`, `${mappingDirectory}/:bucket-:hash.json.gz`],
    match: new RegExp(`^(?:${bodyDirectory}/|${mappingDirectory}/[a-f0-9]{2}-)[a-f0-9]{64}\\.json\\.gz$`),
    cacheControl: gzipOneYear,
  },
  {
    patterns: ["list/:generation/:first-:last.json.gz"],
    match: /^list\/[a-f0-9]{16}\/[1-9]\d*-[1-9]\d*\.json\.gz$/,
    cacheControl: gzipOneYear,
  },
  {
    patterns: searchStems.map((stem) => `search/${stem}-:hash.json.gz`),
    match: new RegExp(`^search/(?:${searchStems.join("|")})-[a-f0-9]{16}\\.json\\.gz$`),
    cacheControl: gzipOneYear,
  },
  {
    patterns: chunkStems.map((stem) => `assets/${stem}-:hash.js`),
    match: new RegExp(`^assets/(?:${chunkStems.join("|")})-[A-Z0-9]{8}\\.js$`),
    cacheControl: oneYear,
  },
  {
    patterns: imageExtensions.map((extension) => `attachments/:hash.${extension}`),
    match: new RegExp(`^${attachmentStem}\\.(?:${imageExtensions.join("|")})$`),
    cacheControl: thirtyDays,
  },
  {
    patterns: ["assets/fonts/:name.woff2", "assets/icu/*"],
    match: /^assets\/(?:fonts\/[^/]+\.woff2$|icu\/)/,
    cacheControl: oneDay,
  },
  {
    patterns: ["attachments/:hash.bin"],
    match: new RegExp(`^${attachmentStem}\\.bin$`),
    cacheControl: noStore,
  },
];

export function cacheControlFor(file: string): string {
  return rules.find(({ match }) => match.test(file))?.cacheControl ??
    (file.endsWith(".json.gz") ? gzipRevalidate : revalidate);
}

export function pagesHeaders(basePath: string): string {
  const defaults = `${basePath}*\n  Cache-Control: ${revalidate}`;
  const overrides = [...rules, { patterns: [`search/${searchManifestFile}`], cacheControl: gzipRevalidate }]
    .flatMap(({ patterns, cacheControl }) => patterns.map((pattern) => {
      const gzip = pattern.endsWith(".json.gz") ? "\n  Content-Type: application/gzip\n  ! Content-Encoding" : "";
      return `${basePath}${pattern}\n  ! Cache-Control\n  Cache-Control: ${cacheControl}${gzip}`;
    }));
  return [defaults, ...overrides].join("\n\n") + "\n";
}
