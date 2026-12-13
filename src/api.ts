// Local persistence for the public (static) build.
//
// The Space version stores the same data server-side; here everything
// lives in localStorage: saved macros, recipe sets, the stat profile,
// and both masters (skill / recipe difficulty). Master defaults are
// embedded in defaults.ts; only the user's edits are stored, as part
// of the single state document below.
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
/** Selected macro id, kept beside the state document. */
export const SELECTED_MACRO_KEY = `ff14-macro-tool:${NAMESPACE}:selected-id`;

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
  food: effectSchema,
  medicine: effectSchema,
  foodOn: z.boolean(),
  medicineOn: z.boolean(),
  macroSplitSeOn: z.boolean(),
  deepSearchOn: z.boolean(),
  aggressiveEvalOn: z.boolean(),
  groupingStrategy: z.enum(["mid", "legacy", "both"]),
});

const macroSchema = z.object({
  id: z.number(),
  name: z.string(),
  recipeLevel: z.string(),
  cp: z.number(),
  craftsmanship: z.number(),
  control: z.number(),
  durabilityMax: z.number(),
  requiredProgress: z.number().nullable(),
  requiredQuality: z.number().nullable(),
  initialQuality: z.number().nullable(),
  cosmicSteadyHandAllowed: z.boolean(),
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
  durabilityMax: z.number().int().min(0).max(999),
  requiredProgress: z.number().int().min(0).max(999999).nullable(),
  requiredQuality: z.number().int().min(0).max(999999).nullable(),
  initialQuality: z.number().int().min(0).max(999999).nullable(),
  cosmicSteadyHandAllowed: z.boolean(),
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
  items: z.array(recipeSetItemSchema).min(1).max(12),
});

// Full-data import (backup restore): replaces macros, recipe sets,
// the stat profile, and both masters with the exported contents.
// schemaVersion lets future format changes migrate on import; only
// version 1 exists so far, and anything else is rejected rather than
// guessed at.
const importDataSchema = z.object({
  schemaVersion: z.literal(1),
  macros: z.array(macroInputSchema.omit({ id: true })).max(500),
  recipeSets: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        cosmicSteadyHandAllowed: z.boolean(),
        items: z.array(recipeSetItemSchema).min(1).max(12),
      }),
    )
    .max(200),
  profile: profileSchema,
  skills: z.array(skillInputSchema).min(1).max(200),
  difficulties: z.array(difficultyInputSchema).min(1).max(300),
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

/** Bring a stored document of an older schemaVersion up to date.
 *  Only version 1 exists so far; add a case here (transforming the
 *  document step by step) when the stored shape changes, e.g. when a
 *  patch's master updates must reach users who already have stored
 *  masters. Returns null for anything unrecognized, which the caller
 *  treats as "start fresh" rather than guessing. */
function migrateStored(raw: unknown): StoredDocument | null {
  if (typeof raw !== "object" || raw === null) return null;
  const doc = raw as Partial<StoredDocument>;
  if (doc.schemaVersion !== STORAGE_SCHEMA_VERSION) return null;
  const state = stateSchema.safeParse(doc.state);
  if (!state.success) return null;
  const maxMacroId = state.data.macros.reduce((m, x) => Math.max(m, x.id), 0);
  const maxSetId = state.data.recipeSets.reduce(
    (m, x) => Math.max(m, x.id),
    0,
  );
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    state: state.data,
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
  return { id, ...input, updatedAt: new Date().toISOString() };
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

  async saveSkills(args: {
    skills: z.infer<typeof skillInputSchema>[];
  }): Promise<{ ok: boolean }> {
    const skills = parseInput(
      z.array(skillInputSchema).min(1).max(200),
      args.skills,
    );
    const doc = loadDocument();
    persist({
      ...doc,
      state: {
        ...doc.state,
        skills: skills.map((s, i) => ({ id: i + 1, ...s })),
      },
    });
    return { ok: true };
  },

  async resetSkills(
    _args: Record<string, never>,
  ): Promise<{ ok: boolean }> {
    const doc = loadDocument();
    persist({
      ...doc,
      state: {
        ...doc.state,
        skills: DEFAULT_SKILLS.map((s, i) => ({ id: i + 1, ...s })),
      },
    });
    return { ok: true };
  },

  async saveDifficulties(args: {
    difficulties: z.infer<typeof difficultyInputSchema>[];
  }): Promise<{ ok: boolean }> {
    const difficulties = parseInput(
      z.array(difficultyInputSchema).min(1).max(300),
      args.difficulties,
    );
    const doc = loadDocument();
    persist({
      ...doc,
      state: {
        ...doc.state,
        difficulties: difficulties.map((d, i) => ({ id: i + 1, ...d })),
      },
    });
    return { ok: true };
  },

  async resetDifficulties(
    _args: Record<string, never>,
  ): Promise<{ ok: boolean }> {
    const doc = loadDocument();
    persist({
      ...doc,
      state: {
        ...doc.state,
        difficulties: DEFAULT_DIFFICULTIES.map((d, i) => ({
          id: i + 1,
          ...d,
        })),
      },
    });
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
      items: input.items,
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
          updatedAt: now,
        })),
        recipeSets: data.recipeSets.map((r, i) => ({
          id: i + 1,
          ...r,
          updatedAt: now,
        })),
        profile: data.profile,
        skills: data.skills.map((s, i) => ({ id: i + 1, ...s })),
        difficulties: data.difficulties.map((d, i) => ({
          id: i + 1,
          ...d,
        })),
      },
    });
    return { ok: true };
  },
};
