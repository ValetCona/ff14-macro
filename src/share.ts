// Share-link encoding: one macro snapshot (base stats, food / medicine
// incl. their effect values, recipe settings, steps) compressed into
// the URL hash fragment as `#s=<token>`. The hash is never sent to the
// server, so the link works on the static hosting (CloudFront + S3)
// where path routing would 404, and no server-side storage is needed.
//
// Token format: one prefix character + base64url bytes.
//   "d" = deflate-raw compressed UTF-8 JSON (CompressionStream)
//   "p" = plain UTF-8 JSON (fallback where CompressionStream is
//         unavailable; decoding accepts both)
// The JSON carries a format version ("v": 1) so a future format can
// be told apart instead of misread. Steps reference skills by the
// stable numeric IDs below, never by position in the current skill
// master: SKILL_NAMES_BY_ID is append-only — when a skill is added,
// append its name at the end; when one is removed or renamed in the
// master, keep its entry here so old links still decode to the name
// they were written with (the step then shows as 「スキル一覧に無い」
// and calculates as 0 instead of breaking the link). An ID this build
// does not know at all (written by a newer version) decodes to a
// visible placeholder, and an unknown difficulty label is carried
// through as-is (the recipe form shows it as an extra option and the
// efficiency display stays blank). Nothing here overwrites saved
// data: App opens the snapshot as an unsaved new macro.

export interface ShareEffect {
  name: string;
  cpPercent: number;
  cpCap: number;
  craftsmanshipPercent: number;
  craftsmanshipCap: number;
  controlPercent: number;
  controlCap: number;
}

export interface ShareSnapshot {
  name: string;
  recipeLevel: string;
  cp: number | null;
  craftsmanship: number | null;
  control: number | null;
  /** Crafter class level for the difficulty factor rule. Null in
   *  links written before the field existed: read as the level cap
   *  (100), which reproduces the pre-field behaviour. */
  classLevel: number | null;
  durabilityMax: number | null;
  requiredProgress: number | null;
  requiredQuality: number | null;
  initialQuality: number | null;
  cosmicSteadyHandAllowed: boolean;
  // Optional: the auto-build share base does not carry it.
  meisterAllowed?: boolean;
  foodOn: boolean;
  medicineOn: boolean;
  food: ShareEffect;
  medicine: ShareEffect;
  steps: string[];
}

export interface DecodedShare {
  snapshot: ShareSnapshot;
  /** Skill IDs this build does not know (from a newer version). */
  unknownSkillIds: number[];
}

// Stable skill IDs: index + 1 is the ID (0 = empty slot). Append-only;
// never reorder or remove entries (see the header comment). The order
// matches the skill master as of 2026-12-14.
const SKILL_NAMES_BY_ID: readonly string[] = [
  "マスターズメンド",
  "パーフェクトメンド",
  "匠の絶技",
  "倹約",
  "長期倹約",
  "マニピュレーション",
  "ヴェネレーション",
  "確信",
  "作業",
  "模範作業",
  "倹約作業",
  "下地作業",
  "精密作業",
  "イノベーション",
  "グレートストライド",
  "クイックイノベーション",
  "真価",
  "加工",
  "中級加工",
  "上級加工",
  "倹約加工",
  "下地加工",
  "洗練加工",
  "匠の神業",
  "ビエルゴの祝福",
  "最終確認",
  "経過観察",
  "ヘイスティタッチ",
  "デアリングタッチ",
  "突貫作業",
  "集中作業",
  "集中加工",
  "匠の早業",
  "秘訣",
  "一心不乱",
  "設計変更",
  "コスモステディハンド",
];

const SKILL_ID_BY_NAME = new Map(
  SKILL_NAMES_BY_ID.map((name, i) => [name, i + 1]),
);

// Placeholder for a step whose skill ID this build does not know.
// Re-encoding recognizes it and writes the original ID back, so
// re-sharing from an older build does not lose the step.
const UNKNOWN_SKILL_RE = /^不明なスキル（ID (\d+)）$/;

function encodeStep(name: string): number | string {
  if (name === "") return 0;
  const id = SKILL_ID_BY_NAME.get(name);
  if (id !== undefined) return id;
  const unknown = UNKNOWN_SKILL_RE.exec(name);
  if (unknown) return Number(unknown[1]);
  // A name outside the master (hand-typed / removed skill): carry the
  // literal name, prefixed so it cannot be mistaken for an ID.
  return `=${name}`;
}

function effectToArray(e: ShareEffect): (string | number)[] {
  return [
    e.name,
    e.cpPercent,
    e.cpCap,
    e.craftsmanshipPercent,
    e.craftsmanshipCap,
    e.controlPercent,
    e.controlCap,
  ];
}

/** Compact JSON payload (short keys; the version field stays readable
 *  on purpose). Nulls are kept so "not entered" round-trips. */
function snapshotToPayload(s: ShareSnapshot): Record<string, unknown> {
  return {
    v: 1,
    n: s.name,
    r: s.recipeLevel,
    s: [s.cp, s.craftsmanship, s.control, s.classLevel],
    d: s.durabilityMax,
    p: s.requiredProgress,
    q: s.requiredQuality,
    i: s.initialQuality,
    cos: s.cosmicSteadyHandAllowed ? 1 : 0,
    mei: s.meisterAllowed ? 1 : 0,
    f: s.foodOn ? 1 : 0,
    m: s.medicineOn ? 1 : 0,
    food: effectToArray(s.food),
    med: effectToArray(s.medicine),
    steps: s.steps.map(encodeStep),
  };
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function clampNumber(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(min, value));
}

function asString(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

function effectFromArray(value: unknown): ShareEffect {
  const a = Array.isArray(value) ? value : [];
  return {
    name: asString(a[0], 40),
    cpPercent: clampNumber(a[1], 0, 100),
    cpCap: clampInt(a[2], 0, 9999) ?? 0,
    craftsmanshipPercent: clampNumber(a[3], 0, 100),
    craftsmanshipCap: clampInt(a[4], 0, 9999) ?? 0,
    controlPercent: clampNumber(a[5], 0, 100),
    controlCap: clampInt(a[6], 0, 9999) ?? 0,
  };
}

/** Validate + sanitize a decoded payload. Ranges mirror the save
 *  actions, so a hand-crafted link cannot put the editor into a state
 *  the UI itself could not produce. Returns null for anything that is
 *  not a version-1 payload. */
function payloadToSnapshot(payload: unknown): DecodedShare | null {
  if (typeof payload !== "object" || payload === null) return null;
  const o = payload as Record<string, unknown>;
  if (o.v !== 1) return null;
  const stats = Array.isArray(o.s) ? o.s : [];
  const unknownSkillIds: number[] = [];
  const rawSteps = Array.isArray(o.steps) ? o.steps.slice(0, 60) : [];
  const steps = rawSteps.map((step) => {
    if (typeof step === "number" && Number.isFinite(step)) {
      const id = Math.trunc(step);
      if (id === 0) return "";
      const name = SKILL_NAMES_BY_ID[id - 1];
      if (name !== undefined) return name;
      unknownSkillIds.push(id);
      return `不明なスキル（ID ${id}）`;
    }
    if (typeof step === "string" && step.startsWith("=")) {
      return step.slice(1, 41);
    }
    return "";
  });
  return {
    unknownSkillIds,
    snapshot: {
      name: asString(o.n, 80),
      recipeLevel: asString(o.r, 20),
      cp: clampInt(stats[0], 0, 9999),
      craftsmanship: clampInt(stats[1], 0, 99999),
      control: clampInt(stats[2], 0, 99999),
      classLevel: clampInt(stats[3], 1, 100),
      durabilityMax: clampInt(o.d, 0, 999),
      requiredProgress: clampInt(o.p, 0, 999999),
      requiredQuality: clampInt(o.q, 0, 999999),
      initialQuality: clampInt(o.i, 0, 999999),
      cosmicSteadyHandAllowed: o.cos === 1,
      meisterAllowed: o.mei === 1,
      foodOn: o.f === 1,
      medicineOn: o.m === 1,
      food: effectFromArray(o.food),
      medicine: effectFromArray(o.med),
      steps,
    },
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlToBytes(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

// CompressionStream is not in every browser (older Safari), and its
// lib types vary; feature-detect through a minimal local shape and
// fall back to the plain token when it is missing or fails.
interface CompressionStreamLike {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}
type CompressionStreamCtor = new (
  format: "deflate-raw",
) => CompressionStreamLike;

async function transformBytes(
  bytes: Uint8Array,
  ctor: CompressionStreamCtor | undefined,
): Promise<Uint8Array | null> {
  if (!ctor) return null;
  try {
    const stream = new ctor("deflate-raw");
    const writer = stream.writable.getWriter();
    void writer.write(bytes);
    void writer.close();
    const buffer = await new Response(stream.readable).arrayBuffer();
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

function compressionCtor(): CompressionStreamCtor | undefined {
  const g = globalThis as { CompressionStream?: CompressionStreamCtor };
  return g.CompressionStream;
}

function decompressionCtor(): CompressionStreamCtor | undefined {
  const g = globalThis as { DecompressionStream?: CompressionStreamCtor };
  return g.DecompressionStream;
}

/** Encode a snapshot as a `#s=...` hash fragment. */
export async function encodeShareHash(
  snapshot: ShareSnapshot,
): Promise<string> {
  const json = JSON.stringify(snapshotToPayload(snapshot));
  const bytes = new TextEncoder().encode(json);
  const compressed = await transformBytes(bytes, compressionCtor());
  if (compressed && compressed.length < bytes.length) {
    return `#s=d${bytesToBase64Url(compressed)}`;
  }
  return `#s=p${bytesToBase64Url(bytes)}`;
}

/** Base URL (no query, no hash) a share link hangs off, from the
 *  page's origin + pathname. Normally that is just the two joined
 *  (static hosting: "https://ff14.vcona.net" + "/macro/"). Inside
 *  the Muse shell, however, location.pathname carries the page's
 *  full public URL ("https://muse.ai/<id>") instead of a path, so
 *  joining blindly produced a doubled
 *  "https://muse.aihttps://muse.ai/<id>" link that opens nowhere
 *  (reported 2026-12-14). When the pathname is itself an absolute
 *  (or protocol-relative) URL, it already is the base and the
 *  origin must not be prepended again. */
export function shareBaseUrl(origin: string, pathname: string): string {
  const embedded = pathname.replace(/^\/(?=https?:\/\/)/i, "");
  if (/^https?:\/\//i.test(embedded)) {
    try {
      const url = new URL(embedded);
      url.search = "";
      url.hash = "";
      return url.href;
    } catch {
      return embedded.split(/[?#]/)[0] ?? embedded;
    }
  }
  if (pathname.startsWith("//")) {
    const protocol = /^https?:/i.exec(origin)?.[0] ?? "https:";
    return `${protocol}${pathname.split(/[?#]/)[0] ?? pathname}`;
  }
  const baseOrigin = origin === "null" ? "" : origin;
  const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
  // Belt and braces: collapse any remaining "origin + absolute URL"
  // doubling, whichever part it came from.
  return `${baseOrigin}${path}`.replace(
    /^https?:\/\/[^/]+(?=https?:\/\/)/i,
    "",
  );
}

/** Share-link destination override: null here, so the static
 *  version links to its own URL (macro/ links stay on macro/,
 *  macro-dev/ links stay on macro-dev/). The Space version
 *  overrides this with the dev deployment URL because the Space
 *  itself is private and cannot be a share destination
 *  (2026-12-15 request). Do not sync this constant between the
 *  Space and static sources. */
const SHARE_BASE_OVERRIDE: string | null = null;

/** Full share URL (query dropped: the snapshot travels in the hash,
 *  which the server never sees). */
export async function buildShareUrl(
  snapshot: ShareSnapshot,
): Promise<string> {
  const hash = await encodeShareHash(snapshot);
  const base =
    SHARE_BASE_OVERRIDE ??
    shareBaseUrl(window.location.origin, window.location.pathname);
  return `${base}${hash}`;
}

/** The `#s=` token in a hash string, or null when the hash carries no
 *  share payload. */
export function shareTokenFromHash(hash: string): string | null {
  const match = /(?:^#|&)s=([A-Za-z0-9_-]+)/.exec(hash);
  return match?.[1] ?? null;
}

/** Decode a share token; null when it is malformed or not version 1. */
export async function decodeShareToken(
  token: string,
): Promise<DecodedShare | null> {
  const prefix = token[0];
  const bytes = base64UrlToBytes(token.slice(1));
  if (!bytes) return null;
  let jsonBytes: Uint8Array | null = null;
  if (prefix === "p") {
    jsonBytes = bytes;
  } else if (prefix === "d") {
    jsonBytes = await transformBytes(bytes, decompressionCtor());
  }
  if (!jsonBytes) return null;
  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(jsonBytes));
    return payloadToSnapshot(payload);
  } catch {
    return null;
  }
}
