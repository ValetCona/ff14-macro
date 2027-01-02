// Local persistence for the public (static) build.
//
// The Space version stores the same data server-side; here everything
// lives in localStorage: saved macros, recipe sets, and the stat
// profile. The skill / recipe-difficulty values are fixed in
// defaults.ts (the master tabs were removed on 2026-12-14); the
// stored document still carries copies of them for shape
// compatibility, but they are always replaced with the fixed values
// on load, so master edits stored by older versions are discarded.
//
// The whole document carries a schemaVersion so future format changes
// can migrate on load (see migrateStored). The JSON backup
// export/import (Backup.tsx) uses the same shape as the Space
// version, so a backup file moves between the two.
//
// macro/ (production) and macro-dev/ (development) share one origin,
// so the storage key is namespaced by the deployment path: the two
// environments never read or overwrite each other's data.

import { z } from "zod";
import {
  DEFAULT_DIFFICULTIES,
  DEFAULT_PROFILE,
  DEFAULT_SKILLS,
} from "./defaults";

const STORAGE_SCHEMA_VERSION = 1;

/** Deployment namespace derived from the URL path: "macro" /
 *  "macro-dev" on the published site, otherwise the path itself
 *  (local preview, file hosting, …) so separate deployments on one
 *  origin stay separate. */
function storageNamespace(): string {
  const segments = location.pathname.split("/").filter(Boolean);
  if (segments.includes("macro-dev")) return "macro-dev";
  if (segments.includes("macro")) return "macro";
  const path = segments
    .filter((s) => !s.endsWith(".html"))
    .join("-")
    .replace(/[^A-Za-z0-9_-]/g, "");
  return path || "root";
}

const NAMESPACE = storageNamespace();
const STATE_KEY = `ff14-macro-tool:${NAMESPACE}:state`;
/** Editing-state persistence keys (selected macro id, auto-tab
 *  draft) were removed with the 2026-12-22 state model: a reload
 *  always starts from a blank new macro / unselected set, so no
 *  editing state is restored. Values left in localStorage by older
 *  versions under the old keys are simply never read again; saved
 *  macros, recipe sets and the stat profile live in the state
 *  document below and are unaffected. */
const STEP_DIFF_DEFAULT_MIGRATED_KEY = `ff14-macro-tool:${NAMESPACE}:step-diff-default-3-v2`;

// --- Schemas (same shapes and limits as the Space version's actions) ---

const effectSchema = z.object({
  name: z.string().max(40),
  cpPercent: z.number().min(0).max(100),
  cpCap: z.number().int().min(0).max(9999),
  craftsmanshipPercent: z.number().min(0).max(100),
  craftsmanshipCap: z.number().int().min(0).max(9999),
  controlPercent: z.number().min(0).max(100),
  controlCap: z.number().int().min(0).max(9999),
});

const profileSchema = z.object({
  // Base stats; 0 means "not entered yet" (the inputs start blank).
  baseCp: z.number().int().min(0).max(9999),
  baseCraftsmanship: z.number().int().min(0).max(99999),
  baseControl: z.number().int().min(0).max(99999),
  // Crafter class level: drives the difficulty factor rule (base
  // factors apply only at or below the recipe's level). Profiles
  // saved before the field existed read as the level cap, which
  // reproduces the previous behaviour exactly.
  classLevel: z.number().int().min(1).max(100).default(100),
  food: effectSchema,
  medicine: effectSchema,
  foodOn: z.boolean(),
  medicineOn: z.boolean(),
  macroSplitSeOn: z.boolean(),
  deepSearchOn: z.boolean(),
  aggressiveEvalOn: z.boolean(),
  groupingStrategy: z.enum(["mid", "legacy", "both"]),
  // 並列実行数引き上げ: independent, default
  // off. Older documents read as off; the actual worker count
  // still depends on the reported thread count (threads-1,
  // capped at 15 instead of 6).
  parallelBoostOn: z.boolean().default(false),
  foodProposalOn: z.boolean().default(false),
  certifyOn: z.boolean().default(false),
  // Search preferences independent of recipe sets. Defaults keep
  // older stored profiles and backups readable.
  autoMaxSteps: z.number().int().min(5).max(60).default(30),
  sharedTailOverrunOn: z.boolean().default(false),
  sharedTailOverrunCount: z.number().int().min(1).max(3).default(2),
  sharedMaxStepDiffOn: z.boolean().default(false),
  sharedMaxStepDiffCount: z.number().int().min(0).max(60).default(3),
});

const macroSchema = z.object({
  id: z.number(),
  name: z.string(),
  recipeLevel: z.string(),
  cp: z.number(),
  craftsmanship: z.number(),
  control: z.number(),
  // Macros saved before the field existed read as the level cap.
  classLevel: z.number().int().min(1).max(100).default(100),
  durabilityMax: z.number(),
  requiredProgress: z.number().nullable(),
  requiredQuality: z.number().nullable(),
  initialQuality: z.number().nullable(),
  cosmicSteadyHandAllowed: z.boolean(),
  // Added after macros already existed; older stored macros and
  // backups read as Meister skills not allowed.
  meisterAllowed: z.boolean().default(false),
  foodOn: z.boolean(),
  medicineOn: z.boolean(),
  steps: z.array(z.string()),
  updatedAt: z.string(),
});

const skillSchema = z.object({
  id: z.number(),
  name: z.string(),
  category: z.string(),
  progressEff: z.number(),
  qualityEff: z.number(),
  durability: z.number(),
  fullRestore: z.boolean(),
  cp: z.number(),
  inner: z.number(),
  waitSeconds: z.number(),
});

const difficultySchema = z.object({
  id: z.number(),
  label: z.string(),
  progDiv: z.number(),
  progFactor: z.number(),
  qualDiv: z.number(),
  qualFactor: z.number(),
  // The recipe's 製作Lv: the base factors apply only while the
  // crafter's class level is at or below it.
  level: z.number(),
});

const recipeSetItemSchema = z.object({
  name: z.string().max(80),
  recipeLevel: z.string().max(20),
  durabilityMax: z.number().int().min(0).max(999),
  requiredProgress: z.number().int().min(0).max(999999),
  requiredQuality: z.number().int().min(0).max(999999),
  initialQuality: z.number().int().min(0).max(999999),
});

const recipeSetSchema = z.object({
  id: z.number(),
  name: z.string(),
  cosmicSteadyHandAllowed: z.boolean(),
  // Added after recipe sets already existed; older stored sets and
  // backups read as Meister skills not allowed.
  meisterAllowed: z.boolean().default(false),
  // Base stats and food/medicine toggles, as in a saved manual macro.
  // Null in sets saved before these fields existed: loading such a
  // set leaves the current common settings untouched.
  cp: z.number().int().min(0).max(9999).nullable().default(null),
  craftsmanship: z.number().int().min(0).max(99999).nullable().default(null),
  control: z.number().int().min(0).max(99999).nullable().default(null),
  classLevel: z.number().int().min(1).max(100).nullable().default(null),
  foodOn: z.boolean().nullable().default(null),
  medicineOn: z.boolean().nullable().default(null),
  items: z.array(recipeSetItemSchema),
  updatedAt: z.string(),
});

const stateSchema = z.object({
  macros: z.array(macroSchema),
  skills: z.array(skillSchema),
  difficulties: z.array(difficultySchema),
  profile: profileSchema,
  recipeSets: z.array(recipeSetSchema),
});

export type Macro = z.infer<typeof macroSchema>;
export type Skill = z.infer<typeof skillSchema>;
export type Difficulty = z.infer<typeof difficultySchema>;
export type Profile = z.infer<typeof profileSchema>;
export type RecipeSet = z.infer<typeof recipeSetSchema>;
export type State = z.infer<typeof stateSchema>;

/** ApiResponse<typeof api, "getState">, as in the Space version. */
export type ApiResponse<T, K extends keyof T> = T[K] extends (
  ...args: never[]
) => Promise<infer R>
  ? R
  : never;

const macroInputSchema = z.object({
  id: z.number().int().positive().nullable(),
  name: z.string().trim().min(1).max(80),
  recipeLevel: z.string().trim().max(20),
  cp: z.number().int().min(0).max(9999),
  craftsmanship: z.number().int().min(0).max(99999),
  control: z.number().int().min(0).max(99999),
  classLevel: z.number().int().min(1).max(100).default(100),
  durabilityMax: z.number().int().min(0).max(999),
  requiredProgress: z.number().int().min(0).max(999999).nullable(),
  requiredQuality: z.number().int().min(0).max(999999).nullable(),
  initialQuality: z.number().int().min(0).max(999999).nullable(),
  cosmicSteadyHandAllowed: z.boolean(),
  meisterAllowed: z.boolean().default(false),
  foodOn: z.boolean(),
  medicineOn: z.boolean(),
  steps: z.array(z.string().max(40)).max(60),
});
type MacroInput = z.infer<typeof macroInputSchema>;

const skillInputSchema = z.object({
  name: z.string().trim().min(1).max(40),
  category: z.string().trim().min(1).max(20),
  progressEff: z.number().min(0).max(9999),
  qualityEff: z.number().min(0).max(9999),
  durability: z.number().min(-999).max(999),
  fullRestore: z.boolean(),
  cp: z.number().int().min(0).max(9999),
  inner: z.number().int().min(0).max(10),
  waitSeconds: z.number().min(0).max(60),
});

const difficultyInputSchema = z.object({
  label: z.string().trim().min(1).max(20),
  progDiv: z.number().positive().max(9999),
  progFactor: z.number().positive().max(99),
  qualDiv: z.number().positive().max(9999),
  qualFactor: z.number().positive().max(99),
});

const recipeSetInputSchema = z.object({
  id: z.number().int().positive().nullable(),
  name: z.string().trim().min(1).max(80),
  cosmicSteadyHandAllowed: z.boolean(),
  meisterAllowed: z.boolean().default(false),
  cp: z.number().int().min(0).max(9999).nullable().default(null),
  craftsmanship: z.number().int().min(0).max(99999).nullable().default(null),
  control: z.number().int().min(0).max(99999).nullable().default(null),
  classLevel: z.number().int().min(1).max(100).nullable().default(null),
  foodOn: z.boolean().nullable().default(null),
  medicineOn: z.boolean().nullable().default(null),
  items: z.array(recipeSetItemSchema).min(1).max(30),
});

// Full-data import (backup restore): replaces macros, recipe sets,
// and the stat profile with the exported contents. Version 2 dropped
// the skill / difficulty masters (fixed values now); a version 1 file
// still imports, with its master contents validated but ignored and
// its legacy ＋ difficulty labels normalized to ◆. Anything else is
// rejected rather than guessed at.
const importDataSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  macros: z.array(macroInputSchema.omit({ id: true })).max(500),
  recipeSets: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        cosmicSteadyHandAllowed: z.boolean(),
        meisterAllowed: z.boolean().default(false),
        cp: z.number().int().min(0).max(9999).nullable().default(null),
        craftsmanship: z
          .number()
          .int()
          .min(0)
          .max(99999)
          .nullable()
          .default(null),
        control: z.number().int().min(0).max(99999).nullable().default(null),
        classLevel: z
          .number()
          .int()
          .min(1)
          .max(100)
          .nullable()
          .default(null),
        foodOn: z.boolean().nullable().default(null),
        medicineOn: z.boolean().nullable().default(null),
        items: z.array(recipeSetItemSchema).min(1).max(30),
      }),
    )
    .max(200),
  profile: profileSchema,
  skills: z.array(skillInputSchema).min(1).max(200).optional(),
  difficulties: z.array(difficultyInputSchema).min(1).max(300).optional(),
});
export type ImportData = z.infer<typeof importDataSchema>;

// --- Stored document ---

interface StoredDocument {
  schemaVersion: number;
  state: State;
  /** Next ids to hand out, so deleted ids are never reused. */
  nextMacroId: number;
  nextRecipeSetId: number;
}

function defaultState(): State {
  return {
    macros: [],
    skills: DEFAULT_SKILLS.map((s, i) => ({ id: i + 1, ...s })),
    difficulties: DEFAULT_DIFFICULTIES.map((d, i) => ({ id: i + 1, ...d })),
    profile: structuredClone(DEFAULT_PROFILE),
    recipeSets: [],
  };
}

function defaultDocument(): StoredDocument {
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    state: defaultState(),
    nextMacroId: 1,
    nextRecipeSetId: 1,
  };
}

// Legacy difficulty labels: high-difficulty recipes carried ＋ until
// 2026-12-14 and now carry ◆ (after the game's expert-recipe diamond
// mark), and Lv100 / Lv90 normal ★1–★4 were listed per star count
// until the same day and were aggregated into 100★〜★★★★ /
// 90★〜★★★★ / 80★〜★★★★ / 70★〜★★★★ / 50★〜★★★★ (Lv80 expert ★1–★5◆ likewise into
// 80◆). The 2026-12-30 class-level rework split those aggregates
// (except at Lv100, where ★1–★4 share one factor set) into ★★〜★★★★
// and ★ entries, because their base factors differ; an old aggregate
// label maps to the ★★〜★★★★ side (the conservative direction: it
// never overstates efficiency). Since 2027-01-02 the canonical
// labels carry a half-width space after the level (the official
// notation), so every unspaced label also maps to its spaced form.
// Anything stored or imported with an old label is normalized on
// the way in.
const LEGACY_DIFFICULTY_LABELS: Record<string, string> = {
  // Per-star labels and ＋ labels from before the 2026-12-30 split:
  // the aggregate side they belonged to (per-star ★★ and up map to
  // the ★★〜★★★★ side; ★5 expert labels fold into ◆).
  "100★": "100 ★〜★★★★",
  "100★★": "100 ★〜★★★★",
  "100★★★": "100 ★〜★★★★",
  "100★★★★": "100 ★〜★★★★",
  "100★★★★＋": "100 ★★★★◆",
  "100＋": "100 ◆",
  "90★★": "90 ★★〜★★★★",
  "90★★★": "90 ★★〜★★★★",
  "90★★★★": "90 ★★〜★★★★",
  "90＋": "90 ◆",
  "80★★": "80 ★★〜★★★★",
  "80★★★": "80 ★★〜★★★★",
  "80★★★★": "80 ★★〜★★★★",
  "80★◆": "80 ◆",
  "80★★◆": "80 ◆",
  "80★★★◆": "80 ◆",
  "80★★★★◆": "80 ◆",
  "80★★★★★◆": "80 ◆",
  "80＋": "80 ◆",
  "70★★": "70 ★★〜★★★★",
  "70★★★": "70 ★★〜★★★★",
  "70★★★★": "70 ★★〜★★★★",
  "60★★": "60 ★★〜★★★★",
  "60★★★": "60 ★★〜★★★★",
  "60★★★★": "60 ★★〜★★★★",
  "50★★": "50 ★★〜★★★★",
  "50★★★": "50 ★★〜★★★★",
  "50★★★★": "50 ★★〜★★★★",
  "50": "50以下",
  // Pre-split aggregates: the ★★〜★★★★ side (conservative).
  "90★〜★★★★": "90 ★★〜★★★★",
  "80★〜★★★★": "80 ★★〜★★★★",
  "70★〜★★★★": "70 ★★〜★★★★",
  "60★〜★★★★": "60 ★★〜★★★★",
  "50★〜★★★★": "50 ★★〜★★★★",
  // Unspaced labels, replaced 2027-01-02 by the official-style
  // notation (a half-width space after the level, ◆ after the
  // stars, as in the Lodestone recipe database).
  "100★★★★◆": "100 ★★★★◆",
  "100◆": "100 ◆",
  "100★〜★★★★": "100 ★〜★★★★",
  "90◆": "90 ◆",
  "90★★〜★★★★": "90 ★★〜★★★★",
  "90★": "90 ★",
  "80◆": "80 ◆",
  "80★★〜★★★★": "80 ★★〜★★★★",
  "80★": "80 ★",
  "70★★〜★★★★": "70 ★★〜★★★★",
  "70★": "70 ★",
  "60★★〜★★★★": "60 ★★〜★★★★",
  "60★": "60 ★",
  "50★★〜★★★★": "50 ★★〜★★★★",
  "50★": "50 ★",
};

export function normalizeDifficultyLabel(label: string): string {
  return LEGACY_DIFFICULTY_LABELS[label] ?? label;
}

/** Bring a stored document of an older schemaVersion up to date.
 *  Only version 1 exists so far; add a case here (transforming the
 *  document step by step) when the stored shape changes. Returns
 *  null for anything unrecognized, which the caller treats as
 *  "start fresh" rather than guessing. Either way, the skill /
 *  difficulty values are replaced with the fixed ones and legacy
 *  difficulty labels in saved data are normalized (＋ to ◆, Lv100
 *  per-star labels to 100★〜★★★★, the old ★〜★★★★ aggregates and
 *  per-star ★★–★★★★ labels to the ★★〜★★★★ entries, Lv80 expert
 *  per-star labels to 80◆, plain 50 to 50以下). */
let stepDiffMigrated = false;
function migrateStored(raw: unknown): StoredDocument | null {
  if (typeof raw !== "object" || raw === null) return null;
  const doc = raw as Partial<StoredDocument>;
  if (doc.schemaVersion !== STORAGE_SCHEMA_VERSION) return null;
  const state = stateSchema.safeParse(doc.state);
  if (!state.success) return null;
  // One-time default change (2026-12-18): step-difference limit
  // default +2 -> +3. Existing profiles still at the old default
  // move to +3 once; a later deliberate +2 is kept.
  try {
    if (
      state.data.profile.sharedMaxStepDiffCount === 2 &&
      localStorage.getItem(STEP_DIFF_DEFAULT_MIGRATED_KEY) === null
    ) {
      state.data.profile.sharedMaxStepDiffCount = 3;
      stepDiffMigrated = true;
      localStorage.setItem(STEP_DIFF_DEFAULT_MIGRATED_KEY, "1");
    }
  } catch {
    // Migration is best-effort.
  }
  const maxMacroId = state.data.macros.reduce((m, x) => Math.max(m, x.id), 0);
  const maxSetId = state.data.recipeSets.reduce(
    (m, x) => Math.max(m, x.id),
    0,
  );
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    state: {
      ...state.data,
      skills: DEFAULT_SKILLS.map((s, i) => ({ id: i + 1, ...s })),
      difficulties: DEFAULT_DIFFICULTIES.map((d, i) => ({
        id: i + 1,
        ...d,
      })),
      macros: state.data.macros.map((m) => ({
        ...m,
        recipeLevel: normalizeDifficultyLabel(m.recipeLevel),
      })),
      recipeSets: state.data.recipeSets.map((r) => ({
        ...r,
        items: r.items.map((item) => ({
          ...item,
          recipeLevel: normalizeDifficultyLabel(item.recipeLevel),
        })),
      })),
    },
    nextMacroId: Math.max(doc.nextMacroId ?? 1, maxMacroId + 1),
    nextRecipeSetId: Math.max(doc.nextRecipeSetId ?? 1, maxSetId + 1),
  };
}

let cached: StoredDocument | null = null;

function loadDocument(): StoredDocument {
  if (cached) return cached;
  let doc: StoredDocument | null = null;
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw !== null) doc = migrateStored(JSON.parse(raw) as unknown);
  } catch {
    doc = null;
  }
  cached = doc ?? defaultDocument();
  if (stepDiffMigrated) {
    stepDiffMigrated = false;
    try {
      persist(cached);
    } catch {
      // In-memory value is already migrated for this session.
    }
  }
  return cached;
}

function persist(doc: StoredDocument): void {
  cached = doc;
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(doc));
  } catch (e) {
    throw new Error(
      `ブラウザに保存できませんでした（保存容量の上限か、プライベートモードの可能性があります）: ${
        e instanceof Error ? e.message : String(e)
      }`,
    );
  }
}

/** Validate an input the way the Space version's server does, with a
 *  readable message naming the first problem. */
function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join(".") ?? "";
  throw new Error(
    `入力が不正です${path ? `（${path}）` : ""}: ${issue?.message ?? ""}`,
  );
}

function macroFromInput(id: number, input: Omit<MacroInput, "id">): Macro {
  return {
    id,
    ...input,
    recipeLevel: normalizeDifficultyLabel(input.recipeLevel),
    updatedAt: new Date().toISOString(),
  };
}

// The api surface mirrors the Space version's server actions, so the
// UI code is shared unchanged between the two builds.
export const api = {
  async getState(_args: Record<string, never>): Promise<State> {
    return structuredClone(loadDocument().state);
  },

  async saveMacro(args: MacroInput): Promise<{ id: number }> {
    const input = parseInput(macroInputSchema, args);
    const doc = loadDocument();
    const { id: _id, ...values } = input;
    if (input.id === null) {
      const id = doc.nextMacroId;
      persist({
        ...doc,
        nextMacroId: id + 1,
        state: {
          ...doc.state,
          macros: [...doc.state.macros, macroFromInput(id, values)],
        },
      });
      return { id };
    }
    persist({
      ...doc,
      state: {
        ...doc.state,
        macros: doc.state.macros.map((m) =>
          m.id === input.id ? macroFromInput(input.id, values) : m,
        ),
      },
    });
    return { id: input.id };
  },

  async deleteMacro(args: { id: number }): Promise<{ ok: boolean }> {
    const doc = loadDocument();
    persist({
      ...doc,
      state: {
        ...doc.state,
        macros: doc.state.macros.filter((m) => m.id !== args.id),
      },
    });
    return { ok: true };
  },

  async saveStatProfile(args: Profile): Promise<{ ok: boolean }> {
    const profile = parseInput(profileSchema, args);
    const doc = loadDocument();
    persist({ ...doc, state: { ...doc.state, profile } });
    return { ok: true };
  },

  async saveRecipeSet(
    args: z.infer<typeof recipeSetInputSchema>,
  ): Promise<{ id: number }> {
    const input = parseInput(recipeSetInputSchema, args);
    const doc = loadDocument();
    const values = {
      name: input.name,
      cosmicSteadyHandAllowed: input.cosmicSteadyHandAllowed,
      meisterAllowed: input.meisterAllowed,
      cp: input.cp,
      craftsmanship: input.craftsmanship,
      control: input.control,
      classLevel: input.classLevel,
      foodOn: input.foodOn,
      medicineOn: input.medicineOn,
      items: input.items.map((item) => ({
        ...item,
        recipeLevel: normalizeDifficultyLabel(item.recipeLevel),
      })),
      updatedAt: new Date().toISOString(),
    };
    if (input.id === null) {
      const id = doc.nextRecipeSetId;
      persist({
        ...doc,
        nextRecipeSetId: id + 1,
        state: {
          ...doc.state,
          recipeSets: [...doc.state.recipeSets, { id, ...values }],
        },
      });
      return { id };
    }
    persist({
      ...doc,
      state: {
        ...doc.state,
        recipeSets: doc.state.recipeSets.map((r) =>
          r.id === input.id ? { id: input.id, ...values } : r,
        ),
      },
    });
    return { id: input.id };
  },

  async deleteRecipeSet(args: { id: number }): Promise<{ ok: boolean }> {
    const doc = loadDocument();
    persist({
      ...doc,
      state: {
        ...doc.state,
        recipeSets: doc.state.recipeSets.filter((r) => r.id !== args.id),
      },
    });
    return { ok: true };
  },

  async importData(args: ImportData): Promise<{ ok: boolean }> {
    const data = parseInput(importDataSchema, args);
    const now = new Date().toISOString();
    persist({
      schemaVersion: STORAGE_SCHEMA_VERSION,
      nextMacroId: data.macros.length + 1,
      nextRecipeSetId: data.recipeSets.length + 1,
      state: {
        macros: data.macros.map((m, i) => ({
          id: i + 1,
          ...m,
          recipeLevel: normalizeDifficultyLabel(m.recipeLevel),
          updatedAt: now,
        })),
        recipeSets: data.recipeSets.map((r, i) => ({
          id: i + 1,
          ...r,
          items: r.items.map((item) => ({
            ...item,
            recipeLevel: normalizeDifficultyLabel(item.recipeLevel),
          })),
          updatedAt: now,
        })),
        profile: data.profile,
        // Fixed values; a version 1 file's masters are ignored.
        skills: DEFAULT_SKILLS.map((s, i) => ({ id: i + 1, ...s })),
        difficulties: DEFAULT_DIFFICULTIES.map((d, i) => ({
          id: i + 1,
          ...d,
        })),
      },
    });
    return { ok: true };
  },
};
