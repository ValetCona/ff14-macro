// Automatic macro construction by state-space search (方式A: in-tool
// search engine, no external information). A beam search over crafting
// states, using exactly the same transition rules as calc.ts simulate():
// progress/quality rise -> completion check -> durability cost ->
// failure check -> per-turn buff processing, including the completing
// action's durability exemption, 下地作業's halving, combo CP/Inner
// bonuses, buff durations and use limits. The found sequence is verified
// by the caller with simulate() before it is shown.
//
// Search space restrictions (macro-safe actions only):
// - Success rate below 100% (ヘイスティタッチ / デアリングタッチ /
//   突貫作業) are only expanded while コスモステディハンド (Cosmic
//   Exploration, when the recipe allows it) guarantees success, and
//   デアリングタッチ only under 匠の好機 from a guaranteed ヘイスティ.
//   匠の早業 / 設計変更 / 経過観察 are excluded.
// - 高品質-only actions (秘訣 / 集中加工 / 集中作業) are only expanded
//   while 一心不乱 is active.
// - Meister-only actions (クイックイノベーション / 一心不乱) are only
//   expanded when the caller allows them.
// - Actions whose use condition is unmet (真価/確信 after turn 1,
//   倹約作業/倹約加工 under 倹約, ビエルゴの祝福 at Inner 0,
//   匠の神業 below Inner 10, クイックイノベーション under
//   イノベーション, use-limit overruns) are not expanded.
// - A progress action that would complete the item before the quality
//   target is reached is not expanded (最終確認's cap excepted, which
//   the transition applies).
// Some dominated variants are pruned to keep branching manageable
// (中級加工/上級加工 only on combo, buffs not refreshed while active,
// durability restores only when enough has been consumed).
//
// Beam pruning keeps state diversity: candidates are deduplicated by an
// exact state signature, then accepted with a per-bucket cap where the
// bucket is (progress ratio, quality ratio, Inner Quiet, cumulative
// consumption). The cap is 7 normally (benchmarked 2026-12-20 against Raphael optima: cap 7 beat cap 20 on mean step gap and explored count); 深掘りモード (deepSearch) raises
// it to 200 and quadruples the beam width, keeping far more near-tied
// states per bucket at the cost of roughly an order of magnitude more
// search time. Both limits bind: with the cap alone raised the 10000
// beam width fills first and the extra per-bucket room never
// materializes (verified on a durability-20 recipe: cap 200 alone
// still returns 17 steps, cap 200 + beam 40000 finds the 14-step
// solution the normal search prunes away). This keeps e.g. a
// パーフェクトメンド reset path (low
// cumulative consumption, lower progress/quality so far) alive next to
// paths that spent durability on progress/quality. The ranking score
// also values remaining resources (durability, CP, Inner Quiet, active
// buffs), not just progress+quality ratios, for the same reason. Inner
// Quiet is valued as the amplified ビエルゴの祝福 finisher it enables
// (convex in the stack count), so stacking paths whose payoff is
// concentrated in the finisher are not pruned before firing it.
//
// 手数最小 (steps, single and shared) runs several passes and keeps
// the best result: the standard scoring above, an "aggressive" pass
// (手数重み 12 instead of 4, durability/Inner/buff credits x3), and a
// "linear" pass that values Inner Quiet with the old flat credit
// (inner*5, +10 at 10 stacks, max 60) instead of the Byregot-finisher
// valuation. The standard score prices
// CP at face value, which biases the beam toward CP-efficient states;
// when CP is plentiful relative to the recipe (e.g. low-durability
// Cosmic Exploration recipes sharing one macro, where the known
// 14-step solution spends CP freely on durability management), the
// fewest-steps solution is pruned before it forms and only a longer,
// CP-cheaper one survives. Discounting CP relative to step/setup
// value fixes that, but on CP-tight recipes the aggressive scoring
// alone is worse (it can miss solutions entirely), so neither scoring
// replaces the other: both run, the better (steps, then CP) wins, and
// the result is never worse than the standard pass alone. Experiment
// (2026-12-13): capping depth alone changes
// nothing (beam evolution up to the cap is identical); raising the
// step weight alone also changed nothing; scaling the credits with
// it is what surfaced the 14-step shared solution. 深掘りモード adds
// the aggressive pass on top of its normal+deep pair the same way.
// The linear pass exists because the convex finisher valuation can
// prune paths that gain progress and quality together （精密作業）
// before their Inner stacks pay off; experiment (2026-12-15) on the
// user's 7-recipe Cosmic set: adding it as a fourth pass took the
// total from 110 to 109 steps, at no wall-clock cost while passes
// run in parallel (it is a normal-beam pass, shorter than deep).
// Both 深掘りモード and the aggressive pass are 軽量化オプション in
// the UI: on by default (best result first), and turning them off
// lightens the search on slow devices (deep search costs roughly an
// order of magnitude, the aggressive pass up to ~2x). The linear
// pass follows the aggressive toggle: turning 積極評価 off drops
// both extra evaluation passes, leaving normal (+ deep). The UI
// toggle states are saved in the stat profile; here they arrive as
// the deepSearch / aggressiveSearch options.
//
// 緩和DP bound + 目標手数パス (2026-12-20, benchmarked against
// Raphael optima on 40 cases): a relaxed DP over a unified
// CP+durability currency gives optimistic quality/progress upper
// bounds; states that cannot finish within maxSteps even under the
// bound are pruned, and the score penalizes bound shortfall within
// the estimated remaining steps. After the standard passes find an
// incumbent of L steps, target passes re-search with maxSteps = L-1,
// bound horizon = L-1, bucket cap 10 and beam 15000 (three scoring
// variants in parallel), repeating while they improve. Together:
// mean step gap 0.94 -> 0.65, optimal 9/36 -> 14/36, explored +15%.
// For 手数最小 this replaces the deep pass; deep remains for the
// other objectives and the shared search. LNS (suffix/segment
// destroy + beam repair) was measured and rejected: no step
// improvement at +18% to several-x explored.
//
// DFS改善パス (2026-12-21, サイクル5/6): after the target passes,
// a depth-first branch-and-bound search tries target = incumbent-1
// with a separated-DP remaining-steps lower bound (quality and
// progress tables over a unified CP+durability currency, RATE=1.4 /
// bucket 20, ported from the cycle5 prototype), a per-signature
// dominance cache, and children in candidate-generation order. Its
// candidate generation applies the two relaxations measured in
// cycles 2/3/5 ONLY inside this pass: マスターズメンド threshold
// lowered to cumulative 10 (and the <55 cap dropped), and 下地加工
// gated by its actual durability cost under 倹約系 / 匠の絶技
// instead of a flat 20; 経過観察 is also a candidate here (the
// oracle rotations use it), unlike the beam passes. The pass
// repeats (target lowered again) up to DFS_IMPROVE_MAX_ITERATIONS
// times with DFS_IMPROVE_NODE_BUDGET expansions per iteration; on
// budget exhaustion it keeps the incumbent, so it can never worsen
// the result (anytime). It runs sequentially in searchMacro itself
// (the orchestrator), never inside a worker task: core passes run
// through searchPool, but this pass runs after they finish, on the
// calling thread, so no worker protocol change is needed. Shared
// grouping singles also run it (v2.0: measured in
// v2-shared-experiments.md — individual totals -7/-4 steps on the
// two benchmark sets at +0.1%..+17.5% explored, no total-step
// regression).
//
// v2.0: ノイズ再スタートは廃止し、決定的パス＋DFS改善パスに一本化した。
//
// 並列実行数引き上げ is a separate option: it raises the
// worker-pool cap from 6 to BOOSTED_WORKER_CAP (15), i.e.
// threads-1 up to 15, It only
// changes how many independent searches run at once.
//
// Parallelism: the beam search itself is sequential, but the
// independent core searches around it (normal / deep / aggressive /
// linear passes, grouping singles, speculative
// subset trials within a size
// tier, 個別モード rows) run through the Web Worker pool in
// searchPool.ts, with sequential local execution as the fallback
// when no worker can start. Adoption and budget accounting stay
// deterministic and equal to sequential execution (see
// searchSharedMacro); maxParallelWorkers: 1 forces the sequential
// path for verification.
//
// 品質の余裕最大 (quality) maximizes the reached quality (equivalently
// minimizes the required initial quality) among sequences that complete
// within the CP / durability limits; leftover CP has no value, so this
// objective keeps pushing quality past the target instead of switching
// to the endgame candidate set, credits surplus quality in the score,
// and accepts a completing sequence even when its quality is below the
// target (the result then reports how much initial quality it needs).

import { simulate, type BuffState, type DifficultyDef, type MacroParams, type SkillDef } from "./calc";
import {
  BOOSTED_WORKER_CAP,
  ensureSearchPool,
  registerSearchExecutor,
  runSearchTasks,
  type SearchTask,
} from "./searchPool";
import { WASM_BEAM_B64 } from "./wasmBeamData";
import { WASM_SHARED_B64 } from "./wasmSharedData";

export type SearchObjective = "quality" | "steps" | "time";

export interface SearchOptions {
  objective: SearchObjective;
  allowMeister: boolean;
  /** Recipe allows コスモステディハンド (duty action 2, once per craft). */
  allowCosmicSteadyHand: boolean;
  maxSteps: number;
  /** Assumed initial quality (HQ materials); quality gain needed is
   * requiredQuality - initialQuality. */
  initialQuality: number;
  beamWidth?: number;
  /** CP headroom for the near-miss candidate side beam: how far
   *  above the effective CP a candidate sequence may overspend.
   *  The caller sets it to (base CP + 127) - effective CP, clamped
   *  to 0..127, so with food/medicine already on the side beam
   *  only reaches CP values a preset combination can actually
   *  reach. Undefined = 127. */
  candidateCpHeadroom?: number;
  /** 深掘りモード: raise the per-bucket beam cap from 7 to 200 and
   *  quadruple the beam width. Slower (roughly 10x), but keeps states
   *  the normal limits prune. */
  deepSearch?: boolean;
  /** 積極評価 toggle （軽量化オプション, UI default on): run the
   *  aggressive second pass for 手数最小. False runs the standard
   *  scoring only, roughly halving the search time at the risk of a
   *  longer macro when CP is plentiful. Undefined = on. */
  aggressiveSearch?: boolean;
  /** Internal: aggressive steps scoring for the second pass of a
   *  手数最小 search (see the header comment). Not a UI option;
   *  searchMacro sets it for its own second pass. */
  aggressiveSteps?: boolean;
  /** 並列実行数引き上げ: raise the worker cap to threads-1
   *  (max 15) instead of 6. */
  parallelBoost?: boolean;
  /** Internal: linear Inner Quiet valuation (inner*5, +10 at 10
   *  stacks, max 60) for the linear pass of a 手数最小 search.
   *  Not a UI option; searchMacro sets it for that pass. */
  linearInner?: boolean;
  /** Parallel worker cap for the independent passes of this search.
   *  1 forces sequential local
   *  execution; undefined uses the worker pool default. Not a UI
   *  option; verification uses it to compare parallel vs sequential. */
  maxParallelWorkers?: number;
  /** Internal: label prefix for progress display (recipe name). */
  progressLabel?: string;
  /** Internal: relaxed-DP bound penalty weight (steps objective).
   *  searchMacro sets 1 for the standard passes and 2 for the
   *  target-depth passes. Undefined = off. */
  boundWeight?: number;
  /** Internal: target depth for the bound horizon in target passes. */
  targetDepth?: number;
  /** Internal: per-bucket cap override for target passes. */
  bucketCapOverride?: number;
  /** Internal: DFS改善パス (see header). Undefined = on for a
   *  top-level 手数最小 single search; searchSharedMacro's grouping
   *  singles run it too (v2.0). Not a UI option. */
  dfsImprove?: boolean;
  /** 最小手数保証 (opt-in, default off): after the improvement
   *  pass, keep running the target-limited DFS with a much larger
   *  budget (CERTIFY_NODE_BUDGET per target) until a target is
   *  exhausted (certified) or the budget runs out. Very slow on
   *  deep cases; the result reports certified / not certified. */
  certify?: boolean;
  /** Shared run-level certification budget (total-budget guard):
   *  one mutable counter object shared by every searchMacro call
   *  of a single 個別構築 run. Certification expansions are charged
   *  against it; when it runs out, later recipes skip certification
   *  (certified = false, certifyBudgetExhausted = true) instead of
   *  piling per-recipe worst cases on top of each other. Undefined
   *  = no run-level cap (the per-call CERTIFY_TOTAL_NODE_BUDGET
   *  still applies). */
  certifyBudget?: { limit: number; used: number };
}

/** Calm, aggregate progress for the UI: phase label, completed /
 *  total units (total 0 = not known upfront, e.g. subset trials),
 *  explored count, worker count and the labels of tasks currently
 *  running. Updated on completions and at most twice a second, so
 *  parallel trials do not make the display flicker. */
export interface SearchRunProgress {
  label: string;
  detail?: string;
  completed: number;
  total: number;
  workers: number;
  explored: number;
  /** Per-worker task cards: label plus latest depth / beam /
   *  explored for that task. Local improvement phases (which run
   *  outside the worker pool) report a single card with `detail`
   *  set instead of depth / beam numbers. */
  activeTasks: {
    label: string;
    depth: number;
    beamSize: number;
    explored: number;
    detail?: string;
  }[];
}

/** Per-bucket beam caps: normal vs 深掘りモード. */
const NORMAL_BUCKET_CAP = 7;
/** Shared-macro beam cap: grouping quality regressed at cap 7
 *  (2026-12-20 regression: set A 5 groups/69 steps at cap 20 vs
 *  6/85 at cap 7; set B 5/83 vs 6/95, deep off), so the shared
 *  search keeps the wider cap while single-recipe uses 7. */
const SHARED_BUCKET_CAP = 20;
const DEEP_BUCKET_CAP = 200;

/** Base seed for シード固定 mode. The i-th restart's seed is derived
 *  deterministically as hash(base, i) (splitmix32 finalizer over
 *  base + i * golden-ratio constant), never from a stored list:
 *  the same input always produces the same result, and raising the
 *  restart count keeps the leading seeds, so the adopted best can
 *  only improve (monotonic). */

/** Old flat Inner Quiet credit for the linear pass: inner*5, +10 at
 *  10 stacks, max 60 (the valuation before the Byregot-finisher
 *  pricing). Zero once the quality target is met. */
function linearInnerValue(inner: number, qualityRemaining: boolean): number {
  if (inner <= 0 || !qualityRemaining) return 0;
  return Math.min(60, inner * 5 + (inner >= 10 ? 10 : 0));
}

/**
 * Diversity-preserving beam selection from a score-sorted pool: first
 * the best state of each bucket, then fill up to the per-bucket cap.
 * In 深掘りモード the normal selection (cap 7, base beam width) runs
 * first and the deep room (cap 200, 4x width) only adds states on top
 * of it, so the deep beam is always a superset of the normal beam.
 * Filling straight to the deep limits instead is not a superset: the
 * extra states picked early in score order can crowd out states the
 * normal selection would have kept, and 深掘り could return a worse
 * solution than normal mode (observed: 16 steps vs normal's 15).
 */
function selectBeam<T>(
  pool: T[],
  bucketKeyOf: (s: T) => string,
  baseBeamWidth: number,
  deepSearch: boolean | undefined,
  bucketCap: number = NORMAL_BUCKET_CAP,
): T[] {
  const nextBeam: T[] = [];
  const selected = new Set<T>();
  const bucketCounts = new Map<string, number>();
  for (const s of pool) {
    if (nextBeam.length >= baseBeamWidth) break;
    const key = bucketKeyOf(s);
    if ((bucketCounts.get(key) ?? 0) >= 1) continue;
    bucketCounts.set(key, 1);
    selected.add(s);
    nextBeam.push(s);
  }
  for (const s of pool) {
    if (nextBeam.length >= baseBeamWidth) break;
    if (selected.has(s)) continue;
    const key = bucketKeyOf(s);
    const count = bucketCounts.get(key) ?? 0;
    if (count >= bucketCap) continue;
    bucketCounts.set(key, count + 1);
    selected.add(s);
    nextBeam.push(s);
  }
  if (deepSearch) {
    const deepWidth = baseBeamWidth * 4;
    for (const s of pool) {
      if (nextBeam.length >= deepWidth) break;
      if (selected.has(s)) continue;
      const key = bucketKeyOf(s);
      const count = bucketCounts.get(key) ?? 0;
      if (count >= DEEP_BUCKET_CAP) continue;
      bucketCounts.set(key, count + 1);
      selected.add(s);
      nextBeam.push(s);
    }
  }
  return nextBeam;
}

export interface SearchProgress {
  depth: number;
  beamSize: number;
  explored: number;
  bestQualityRatio: number;
  bestProgressRatio: number;
}


export interface SearchResult {
  objective: SearchObjective;
  found: boolean;
  steps: string[];
  /** CP spent / progress / quality gain of the found sequence. */
  totalCp: number;
  totalProgress: number;
  totalQuality: number;
  /** Estimated macro execution time in seconds (sum of fixed wait values). */
  timeSeconds: number;
  explored: number;
  /** Wall-clock time of the whole search (passes run in parallel). */
  elapsedMs: number;
  /** Workers used for the passes; 1 = sequential. */
  parallelWorkers?: number;
  /** 最小手数保証 (certify option): true when the DFS certification
   *  exhausted target = steps-1 inside this solver's candidate space,
   *  proving no shorter sequence exists there; false when the
   *  certification budget ran out; undefined when not requested. */
  certified?: boolean;
  /** Expansions spent in the certification phase of this call. */
  certifyExplored?: number;
  /** True when certification was skipped or cut short because the
   *  shared run-level certify budget (CERTIFY_RUN_NODE_BUDGET) ran
   *  out, so the UI can say so instead of a plain 未認証. */
  certifyBudgetExhausted?: boolean;
  /** Closest state seen, for an honest "not found" report. */
  closest: {
    progress: number;
    quality: number;
    steps: number;
    /** The closest sequence itself, for reverse-calculating what
     *  stats (e.g. with food/medicine) would make it pass. */
    sequence: string[];
    /** A few near-miss sequences (best first by estimated required
     *  stat multiplier), for the same reverse-calculation check. */
    candidateSequences: string[][];
  } | null;
}

// How the worker pool (searchPool.ts) executes a core-search task.
// Registered here so the pool stays free of search internals; in a
// worker this module evaluates as part of the bundle and registers
// before any task message is handled.
registerSearchExecutor({
  run: (task, onProgress, cancelled) =>
    task.kind === "macroCore"
      ? runMacroCoreWithWasm(task, onProgress, cancelled)
      : runSharedCoreWithWasm(task, onProgress, cancelled),
  cancelledResult: (task) =>
    task.kind === "macroCore"
      ? {
          objective: task.options.objective,
          found: false,
          steps: [],
          totalCp: 0,
          totalProgress: 0,
          totalQuality: 0,
          timeSeconds: 0,
          explored: 0,
          elapsedMs: 0,
          closest: null,
        }
      : {
          found: false,
          steps: [],
          totalCp: 0,
          timeSeconds: 0,
          explored: 0,
          closest: null,
        },
});

const NO_TURN = new Set(["最終確認", "一心不乱", "クイックイノベーション", "設計変更"]);
const GOOD_ONLY = new Set(["秘訣", "集中加工", "集中作業"]);
const EXCLUDED = new Set(["匠の早業", "設計変更", "経過観察"]);
/** Success-rate actions: macro-safe only under コスモステディハンド. */
const SUCCESS_RATE = new Set([
  "ヘイスティタッチ",
  "デアリングタッチ",
  "突貫作業",
]);
const MEISTER = new Set(["クイックイノベーション", "一心不乱", "設計変更"]);

interface State {
  parent: State | null;
  skillName: string;
  depth: number;
  cpTotal: number;
  progress: number;
  quality: number;
  inner: number;
  cumulative: number;
  buffs: BuffState;
  turnsPassed: number;
  prevSkillName: string;
  usedTrained: boolean;
  usedQuickInno: boolean;
  usedHeartSoul: boolean;
  usedCosmic: boolean;
  timeSeconds: number;
  score: number;
}

const EMPTY_BUFFS: BuffState = {
  muscle: 0,
  veneration: 0,
  innovation: 0,
  greatStrides: 0,
  manipulation: 0,
  wasteNot: 0,
  trainedPerfection: false,
  heartAndSoul: false,
  finalAppraisal: 0,
  cosmicSteadyHand: 0,
  expedience: false,
};

function dec(n: number): number {
  return n > 0 ? n - 1 : 0;
}

interface Context {
  params: Required<Omit<MacroParams, "durabilityMax" | "requiredProgress" | "requiredQuality">> & {
    durabilityMax: number;
    requiredProgress: number;
    requiredQuality: number;
  };
  progressUnit: number;
  qualityUnit: number;
  neededQualityGain: number;
  byName: Map<string, SkillDef>;
  options: SearchOptions;
  /** Round 9 (2026-12-21): exact passes (DFS / WA* / certify) never
   *  read State.score, so their transitions skip computing it. */
  skipScore?: boolean;
  /** Round 9: candidateActions' static permission filter, cached. */
  allowedNames?: Set<string>;
  allowedNamesRelax?: Set<string>;
}

/** Execution-time estimate per action: the skill's fixed wait value. */
function waitSeconds(skill: SkillDef): number {
  return skill.waitSeconds;
}

/** Actions worth expanding from this state. */
function candidateActions(ctx: Context, s: State, dfsRelax = false): string[] {
  const { params, neededQualityGain } = ctx;
  // 品質の余裕最大 never switches to the endgame set: quality past the
  // target is exactly what it is maximizing.
  const qualityDone =
    ctx.options.objective !== "quality" && s.quality >= neededQualityGain;
  const progressRemaining = params.requiredProgress - s.progress;
  const durabilityRemaining = params.durabilityMax - s.cumulative;
  const out: string[] = [];
  // Round 9: the permission filter at the end of this function is
  // static per context (EXCLUDED / Meister / Cosmic sets), so it is
  // precomputed once into a Set and applied inside add() instead of
  // allocating a filtered copy of the list on every call.
  const cacheKey = dfsRelax ? "allowedNamesRelax" : "allowedNames";
  let allowedSet = ctx[cacheKey];
  if (!allowedSet) {
    allowedSet = new Set(
      [...ctx.byName.keys()].filter(
        (name) =>
          (!EXCLUDED.has(name) || (dfsRelax && name === "経過観察")) &&
          (ctx.options.allowMeister || !MEISTER.has(name)) &&
          (ctx.options.allowCosmicSteadyHand ||
            (name !== "コスモステディハンド" && !SUCCESS_RATE.has(name))),
      ),
    );
    ctx[cacheKey] = allowedSet;
  }
  const add = (name: string) => {
    if (allowedSet.has(name)) out.push(name);
  };
  // マスターズメンド threshold scales with the recipe's durability: a
  // surviving state's cumulative consumption stays below durabilityMax,
  // so an absolute 25 would never be reached on a durability-20 recipe
  // and the mend would never be a candidate there. パーフェクトメンド
  // keeps its absolute thresholds (35 / 30 in the endgame): at
  // cumulative <= 30 マスターズメンド restores at least as much for
  // less CP (88 vs 112), so the perfect mend is dominated there and
  // needs no relativizing.
  const mastersMendAt = dfsRelax ? 10 : Math.min(25, params.durabilityMax - 5);

  if (s.turnsPassed === 0) {
    add("確信");
    if (!qualityDone) add("真価");
  }

  if (qualityDone) {
    // Endgame: only finishing progress, its buff, and durability help.
    if (s.buffs.veneration === 0 && progressRemaining > ctx.progressUnit * 2) {
      add("ヴェネレーション");
    }
    if (!s.usedTrained && !s.buffs.trainedPerfection) add("匠の絶技");
    if (
      ctx.options.allowCosmicSteadyHand &&
      !s.usedCosmic &&
      s.buffs.cosmicSteadyHand === 0 &&
      progressRemaining > ctx.progressUnit * 2
    ) {
      add("コスモステディハンド");
    }
    if (s.cumulative >= 30) add("パーフェクトメンド");
    if (s.cumulative >= mastersMendAt && (dfsRelax || s.cumulative < 55)) {
      add("マスターズメンド");
    }
    add("作業");
    add("模範作業");
    if (s.buffs.wasteNot === 0) add("倹約作業");
    add("下地作業");
    add("精密作業");
    if (s.buffs.heartAndSoul) add("集中作業");
    if (s.buffs.cosmicSteadyHand > 0) add("突貫作業");
    return out;
  }

  // Buffs (not refreshed while active).
  if (s.buffs.veneration === 0 && progressRemaining > ctx.progressUnit * 2) {
    add("ヴェネレーション");
  }
  if (s.buffs.innovation === 0) add("イノベーション");
  // グレートストライド / ビエルゴの祝福 from Inner 5 (not 7): a
  // GS+イノベーション amplified Byregot at Inner 5-6 is already
  // efficiency 750-880, which is the right finisher when the remaining
  // quality is moderate; restricting to 7+ meant those patterns were
  // never even generated.
  if (s.buffs.greatStrides === 0 && s.inner >= 5) add("グレートストライド");
  if (s.buffs.manipulation === 0) add("マニピュレーション");
  if (s.buffs.wasteNot === 0) {
    add("倹約");
    add("長期倹約");
  }
  if (!s.usedTrained && !s.buffs.trainedPerfection) add("匠の絶技");
  // コスモステディハンド is only worth its turn when the next 3 turns can
  // exploit guaranteed success: a large progress remainder (突貫作業) or
  // a large quality remainder (ヘイスティ→デアリング chain). Offering it
  // everywhere would flood the beam with near-identical states.
  if (
    ctx.options.allowCosmicSteadyHand &&
    !s.usedCosmic &&
    s.buffs.cosmicSteadyHand === 0 &&
    !s.buffs.expedience &&
    (ctx.options.objective === "quality" ||
      progressRemaining > ctx.progressUnit * 2 ||
      neededQualityGain - s.quality > ctx.qualityUnit * 1.5)
  ) {
    add("コスモステディハンド");
  }

  // Durability restores, only once enough has been consumed to matter.
  // For 品質の余裕最大, マスターズメンド stays a candidate past 55
  // cumulative consumption too: when CP is the binding resource its
  // 88 CP / 30 durability can beat パーフェクトメンド's full reset.
  if (s.cumulative >= 35) add("パーフェクトメンド");
  if (
    s.cumulative >= mastersMendAt &&
    (dfsRelax || ctx.options.objective === "quality" || s.cumulative < 55)
  ) {
    add("マスターズメンド");
  }

  // Meister / condition actions.
  if (ctx.options.allowMeister) {
    if (!s.usedQuickInno && s.buffs.innovation === 0) add("クイックイノベーション");
    if (!s.usedHeartSoul && !s.buffs.heartAndSoul) add("一心不乱");
  }
  if (s.buffs.heartAndSoul) {
    if (s.cpTotal >= 20) add("秘訣");
    add("集中加工");
    add("集中作業");
  }

  // Progress actions. If any progress action would complete the item
  // (quality not yet done), 最終確認 becomes the way to keep working.
  const smallestProgressGain = Math.floor(
    (ctx.progressUnit * 120 * (1 + (s.buffs.muscle > 0 ? 1 : 0) + (s.buffs.veneration > 0 ? 0.5 : 0))) / 100,
  );
  if (progressRemaining <= smallestProgressGain && s.buffs.finalAppraisal === 0) {
    add("最終確認");
  }
  if (
    // 作業 is CP-free progress: worth expanding when CP is better spent
    // on quality (品質の余裕最大) or when little progress remains.
    ctx.options.objective === "quality" ||
    progressRemaining <= ctx.progressUnit * 1.6
  ) {
    add("作業");
  }
  add("模範作業");
  if (s.buffs.wasteNot === 0) add("倹約作業");
  // 下地作業 halved is rarely useful while quality work remains. The
  // halving threshold is the actual cost after 倹約系 / 匠の絶技.
  const groundworkActualCost = s.buffs.trainedPerfection
    ? 0
    : s.buffs.wasteNot > 0
      ? 10
      : 20;
  if (durabilityRemaining >= groundworkActualCost) add("下地作業");
  add("精密作業");
  if (s.buffs.cosmicSteadyHand > 0) add("突貫作業");

  // Quality actions.
  add("加工");
  if (s.prevSkillName === "加工") add("中級加工");
  if (s.prevSkillName === "中級加工" || s.prevSkillName === "経過観察") add("上級加工");
  if (s.buffs.wasteNot === 0) add("倹約加工");
  if (dfsRelax) {
    const prepCost = s.buffs.trainedPerfection
      ? 0
      : s.buffs.wasteNot > 0
        ? 10
        : 20;
    if (durabilityRemaining >= prepCost) add("下地加工");
  } else if (durabilityRemaining >= 20 || s.buffs.trainedPerfection) {
    add("下地加工");
  }
  if (dfsRelax && s.prevSkillName !== "中級加工") add("経過観察");
  if (s.prevSkillName === "加工") add("洗練加工"); // non-combo is dominated by 加工
  if (s.inner >= 10) add("匠の神業");
  if (s.inner >= 5) add("ビエルゴの祝福");
  if (s.buffs.cosmicSteadyHand > 0) {
    // Under 匠の好機, ヘイスティタッチ has become デアリングタッチ.
    if (s.buffs.expedience) add("デアリングタッチ");
    else add("ヘイスティタッチ");
  }

  return out;
}

/** One transition, mirroring calc.ts simulateCore. Null = dead end. */
function transition(ctx: Context, s: State, skillName: string): State | null {
  const skill = ctx.byName.get(skillName);
  if (!skill) return null;
  const { params } = ctx;
  const buffs = s.buffs;
  const noTurn = NO_TURN.has(skillName);
  const durabilityBefore = params.durabilityMax - s.cumulative;

  // CP (combo discount; 秘訣 recovers 20, capped at the maximum).
  let cpCost = skill.cp;
  if (
    (skillName === "中級加工" && s.prevSkillName === "加工") ||
    (skillName === "上級加工" &&
      (s.prevSkillName === "中級加工" || s.prevSkillName === "経過観察"))
  ) {
    cpCost = Math.min(cpCost, 18);
  }
  if (skillName === "秘訣") cpCost = -Math.min(20, s.cpTotal);
  const cpTotal = s.cpTotal + cpCost;
  if (cpTotal > params.cp) return null;

  // Progress (下地作業 halving, 最終確認 cap). Halving compares the
  // remaining durability with the actual cost after 倹約系 / 匠の絶技.
  const groundworkActualCost = buffs.trainedPerfection
    ? 0
    : buffs.wasteNot > 0
      ? skill.durability / 2
      : skill.durability;
  const groundworkHalved =
    skillName === "下地作業" &&
    skill.durability > 0 &&
    durabilityBefore < groundworkActualCost;
  const progBuff = (buffs.muscle > 0 ? 1 : 0) + (buffs.veneration > 0 ? 0.5 : 0);
  const progressEff = skill.progressEff * (groundworkHalved ? 0.5 : 1) * (1 + progBuff);
  let progressGain = Math.floor((ctx.progressUnit * progressEff) / 100);
  const consumesFinalAppraisal = buffs.finalAppraisal > 0 && skill.progressEff > 0;
  if (
    consumesFinalAppraisal &&
    s.progress + progressGain >= params.requiredProgress
  ) {
    progressGain = Math.max(0, params.requiredProgress - 1 - s.progress);
  }
  const progress = s.progress + progressGain;

  // Quality (ビエルゴの祝福 scales with Inner Quiet).
  const baseQualityEff =
    skillName === "ビエルゴの祝福" ? 100 + s.inner * 20 : skill.qualityEff;
  const qualBuff = (buffs.greatStrides > 0 ? 1 : 0) + (buffs.innovation > 0 ? 0.5 : 0);
  const qualityEff = baseQualityEff * (1 + qualBuff) * (1 + s.inner * 0.1);
  const qualityGain = Math.floor((ctx.qualityUnit * qualityEff) / 100);
  const quality = s.quality + qualityGain;

  const completedHere = progressGain > 0 && progress >= params.requiredProgress;
  // Completing below the quality target is a dead end, except for
  // 品質の余裕最大, where it is a valid (if weak) solution whose
  // required initial quality the result reports.
  if (
    completedHere &&
    quality < ctx.neededQualityGain &&
    ctx.options.objective !== "quality"
  ) {
    return null;
  }

  // Durability: cost/restore, failure check, then Manipulation tick.
  let durabilityCost = 0;
  let cumulativeAfterCost = s.cumulative;
  if (skill.fullRestore) {
    cumulativeAfterCost = 0;
    durabilityCost = -s.cumulative;
  } else if (skill.durability < 0) {
    cumulativeAfterCost = Math.max(0, s.cumulative + skill.durability);
    durabilityCost = cumulativeAfterCost - s.cumulative;
  } else {
    durabilityCost = buffs.trainedPerfection
      ? 0
      : buffs.wasteNot > 0
        ? skill.durability / 2
        : skill.durability;
    cumulativeAfterCost = s.cumulative + durabilityCost;
  }
  const failed =
    durabilityCost > 0 &&
    params.durabilityMax - cumulativeAfterCost <= 0 &&
    !completedHere;
  if (failed) return null;

  let cumulative = cumulativeAfterCost;
  if (!completedHere && !noTurn && buffs.manipulation > 0) {
    cumulative = Math.max(0, cumulativeAfterCost - 5);
  }

  const innerGain =
    skill.inner + (skillName === "洗練加工" && s.prevSkillName === "加工" ? 1 : 0);
  const inner =
    skillName === "ビエルゴの祝福" ? 0 : Math.min(10, s.inner + innerGain);

  let nextBuffs: BuffState;
  if (noTurn) {
    nextBuffs = {
      ...buffs,
      innovation:
        skillName === "クイックイノベーション"
          ? buffs.innovation > 0
            ? buffs.innovation
            : 1
          : buffs.innovation,
      heartAndSoul: skillName === "一心不乱" ? true : buffs.heartAndSoul,
      finalAppraisal: skillName === "最終確認" ? 5 : buffs.finalAppraisal,
    };
  } else {
    nextBuffs = {
      muscle:
        skillName === "確信" ? 5 : skill.progressEff > 0 ? 0 : dec(buffs.muscle),
      veneration: skillName === "ヴェネレーション" ? 4 : dec(buffs.veneration),
      innovation: skillName === "イノベーション" ? 4 : dec(buffs.innovation),
      greatStrides:
        skillName === "グレートストライド"
          ? 3
          : skill.qualityEff > 0
            ? 0
            : dec(buffs.greatStrides),
      manipulation: skillName === "マニピュレーション" ? 8 : dec(buffs.manipulation),
      wasteNot:
        skillName === "倹約" ? 4 : skillName === "長期倹約" ? 8 : dec(buffs.wasteNot),
      trainedPerfection:
        skillName === "匠の絶技"
          ? true
          : skill.durability > 0
            ? false
            : buffs.trainedPerfection,
      heartAndSoul: GOOD_ONLY.has(skillName) ? false : buffs.heartAndSoul,
      finalAppraisal: consumesFinalAppraisal ? 0 : dec(buffs.finalAppraisal),
      cosmicSteadyHand:
        skillName === "コスモステディハンド"
          ? 3
          : dec(buffs.cosmicSteadyHand),
      expedience:
        skillName === "ヘイスティタッチ" && buffs.cosmicSteadyHand > 0,
    };
  }

  const next: State = {
    parent: s,
    skillName,
    depth: s.depth + 1,
    cpTotal,
    progress,
    quality,
    inner,
    cumulative,
    buffs: nextBuffs,
    turnsPassed: s.turnsPassed + (noTurn ? 0 : 1),
    prevSkillName: skillName,
    usedTrained: s.usedTrained || skillName === "匠の絶技",
    usedQuickInno: s.usedQuickInno || skillName === "クイックイノベーション",
    usedHeartSoul: s.usedHeartSoul || skillName === "一心不乱",
    usedCosmic: s.usedCosmic || skillName === "コスモステディハンド",
    timeSeconds: s.timeSeconds + waitSeconds(skill),
    score: 0,
  };
  next.score = ctx.skipScore ? 0 : score(ctx, next);
  return next;
}


// --- Relaxed DP bound ---
// Resource currency R = CP + durability * 2.93 (mend exchange rate),
// bucketed by 10. qualUB[k][r][inner][innov][gs] = max quality
// efficiency reachable in k steps; progUB[k][r][ven][muscle] likewise
// for progress. Buffs are treated as permanent and combos repeatable,
// so these are optimistic upper bounds (relaxation).
const BOUND_MAXK = 40;
const BOUND_MAXR = 130;
let boundTables: { qual: Float32Array; prog: Float32Array } | null = null;
function buildBoundTables() {
  if (boundTables) return boundTables;
  const R1 = BOUND_MAXR + 1;
  const qual = new Float32Array((BOUND_MAXK + 1) * R1 * 11 * 2 * 2);
  const qi = (k: number, r: number, inner: number, innov: number, gs: number) =>
    (((k * R1 + r) * 11 + inner) * 2 + innov) * 2 + gs;
  const touches: [number, number][] = [[100, 40], [125, 47], [150, 47], [200, 99]];
  for (let k = 1; k <= BOUND_MAXK; k++) {
    for (let r = 0; r <= BOUND_MAXR; r++) {
      const R = r * 10;
      for (let inner = 0; inner <= 10; inner++) {
        const multI = 1 + 0.1 * inner;
        for (let innov = 0; innov <= 1; innov++) {
          for (let gs = 0; gs <= 1; gs++) {
            let best = qual[qi(k - 1, r, inner, innov, gs)] as number;
            const m = multI * (1 + 0.5 * innov);
            for (const [eff, cost] of touches) {
              if (R >= cost) {
                const v = eff * m + (qual[qi(k - 1, Math.floor((R - cost) / 10), Math.min(10, inner + 1), innov, gs)] as number);
                if (v > best) best = v;
              }
            }
            if (R >= 53 && inner > 0) {
              const mm = multI * (1 + 0.5 * innov + (gs ? 1 : 0));
              const v = (100 + 20 * inner) * mm + (qual[qi(k - 1, Math.floor((R - 53) / 10), 0, innov, 0)] as number);
              if (v > best) best = v;
            }
            if (!innov && R >= 18) {
              const v = qual[qi(k - 1, Math.floor((R - 18) / 10), inner, 1, gs)] as number;
              if (v > best) best = v;
            }
            if (!gs && R >= 32) {
              const v = qual[qi(k - 1, Math.floor((R - 32) / 10), inner, innov, 1)] as number;
              if (v > best) best = v;
            }
            qual[qi(k, r, inner, innov, gs)] = best;
          }
        }
      }
    }
  }
  const prog = new Float32Array((BOUND_MAXK + 1) * R1 * 2 * 2);
  const pi = (k: number, r: number, ven: number, mus: number) =>
    ((k * R1 + r) * 2 + ven) * 2 + mus;
  const progActions: [number, number][] = [[360, 77], [180, 36], [100, 47]];
  for (let k = 1; k <= BOUND_MAXK; k++) {
    for (let r = 0; r <= BOUND_MAXR; r++) {
      const R = r * 10;
      for (let ven = 0; ven <= 1; ven++) {
        for (let mus = 0; mus <= 1; mus++) {
          let best = prog[pi(k - 1, r, ven, mus)] as number;
          const m = 1 + 0.5 * ven + (mus ? 1 : 0);
          for (const [eff, cost] of progActions) {
            if (R >= cost) {
              const v = eff * m + (prog[pi(k - 1, Math.floor((R - cost) / 10), ven, 0)] as number);
              if (v > best) best = v;
            }
          }
          if (!ven && R >= 18) {
            const v = prog[pi(k - 1, Math.floor((R - 18) / 10), 1, mus)] as number;
            if (v > best) best = v;
          }
          prog[pi(k, r, ven, mus)] = best;
        }
      }
    }
  }
  boundTables = { qual, prog };
  return boundTables;
}
function boundResourceBucket(ctx: Context, s: State): number {
  const cpLeft = Math.max(0, ctx.params.cp - s.cpTotal);
  const durLeft = Math.max(0, ctx.params.durabilityMax - s.cumulative);
  const manipValue = s.buffs.manipulation * 5 * 2.93;
  const wasteValue = Math.min(s.buffs.wasteNot, 8) * 5 * 2.93;
  const R = cpLeft + durLeft * 2.93 + manipValue + wasteValue;
  return Math.min(BOUND_MAXR, Math.floor(R / 10));
}
function qualityUpperBoundEff(ctx: Context, s: State, steps: number): number {
  const { qual } = buildBoundTables();
  const R1 = BOUND_MAXR + 1;
  const k = Math.max(0, Math.min(BOUND_MAXK, steps));
  const r = boundResourceBucket(ctx, s);
  const idx = (((k * R1 + r) * 11 + Math.min(10, s.inner)) * 2 + (s.buffs.innovation > 0 ? 1 : 0)) * 2 + (s.buffs.greatStrides > 0 ? 1 : 0);
  return qual[idx] as number;
}
function progressUpperBoundEff(ctx: Context, s: State, steps: number): number {
  const { prog } = buildBoundTables();
  const R1 = BOUND_MAXR + 1;
  const k = Math.max(0, Math.min(BOUND_MAXK, steps));
  const r = boundResourceBucket(ctx, s);
  const idx = ((k * R1 + r) * 2 + (s.buffs.veneration > 0 ? 1 : 0)) * 2 + (s.buffs.muscle > 0 ? 1 : 0);
  return prog[idx] as number;
}
/** Optimistic remaining-steps lower bound from the DP tables:
 *  smallest k whose quality and progress upper bounds both cover
 *  the remaining work (resource double-counted, hence a bound).
 *  WARNING (Round 5b audit): do NOT use this as a lower bound for
 *  pruning or certification. The BOUND tables omit mend-type
 *  actions and 匠の神業, so the "bound" can overshoot the true
 *  optimum badly (returned the cap 40 against exact 8-9 in 5/108
 *  root cases). It is currently unused (export only); the live
 *  BOUND uses are the margin-guarded beam penalty/prune, which do
 *  not assume strictness. */
export function boundStepLowerBound(
  params: MacroParams,
  difficulty: DifficultyDef,
  initialQuality: number,
): number {
  const progressUnit = Math.floor((params.craftsmanship / difficulty.progDiv + 2) * difficulty.progFactor);
  const qualityUnit = Math.floor((35 + params.control / difficulty.qualDiv) * difficulty.qualFactor);
  const progEff = progressUnit > 0 ? ((params.requiredProgress ?? 0) / progressUnit) * 100 : 0;
  const qualEff = qualityUnit > 0 ? (Math.max(0, (params.requiredQuality ?? 0) - initialQuality) / qualityUnit) * 100 : 0;
  const { qual, prog } = buildBoundTables();
  const R1 = BOUND_MAXR + 1;
  const R = params.cp + (params.durabilityMax ?? 0) * 2.93;
  const r = Math.min(BOUND_MAXR, Math.floor(R / 10));
  for (let k = 0; k <= BOUND_MAXK; k++) {
    const q = qual[(((k * R1 + r) * 11 + 0) * 2 + 0) * 2 + 0] as number;
    const p = prog[((k * R1 + r) * 2 + 0) * 2 + 0] as number;
    if (q >= qualEff && p >= progEff) return k;
  }
  return BOUND_MAXK;
}


/** First-run warmup (Round 25): build the module-cached bound
 *  tables (BOUND + separated DP) in the calling thread ahead of
 *  the first search. Both builders are idempotent singletons, so
 *  calling this early only moves their one-time cost off the first
 *  search's critical path (measured cold in Node: BOUND ~0.2s,
 *  SEP ~1.5s on the shared VM; a real machine is faster but the
 *  first post-load search measurably paid ~0.7s extra). The
 *  certification-only exemption layers are NOT built here. */
export function prewarmSearchTables(): void {
  buildBoundTables();
  buildSepTables();
}

// --- DFS改善パス (cycle5 prototype port) ---
// Separated DP tables: quality table Q and progress table P over a
// unified resource R = CP + RATE * (remaining durability incl.
// Manipulation / 倹約 expected recovery and 匠の絶技 credit),
// bucketed by SEP_BUCKET. Same relaxation as the prototype
// (bound_table_prototype / dfs_improve.mjs): buffs treated by their
// remaining counters, combos repeatable, ビエルゴ base 100+20*inner.
export const DFS_IMPROVE_MAX_ITERATIONS = 3;
export const DFS_IMPROVE_NODE_BUDGET = 1_000_000;
/** Per-iteration budgets of the improvement pass escalate
 *  (1M, 3M, 9M): measured on X-tight-dur, whose -1 target needed
 *  ~1.6M expansions — a flat 1M budget aborted the second
 *  iteration even though the shorter sequence existed
 *  (v2-guarantee-analysis.md). Only iterations that actually run
 *  pay their budget, so cases exhausted at 1M cost nothing extra. */
export const DFS_IMPROVE_BUDGETS = [1_000_000, 3_000_000, 9_000_000];
/** Expansion budget per target for the opt-in certification mode. */
export const CERTIFY_NODE_BUDGET = 25_000_000;
/** Total certify budget within one searchMacro call, across all
 *  certification iterations (a found shorter sequence re-runs
 *  certification for the new target). Without a total cap the
 *  worst case was 10 iterations x 25M expansions for a single
 *  recipe. Certification that stops on this cap simply reports
 *  未認証 (certified = false), never a false 認証済み. */
export const CERTIFY_TOTAL_NODE_BUDGET = 50_000_000;
/** Run-level certify budget shared across every target recipe of
 *  one 個別構築 run (see SearchOptions.certifyBudget). 8 recipes at
 *  the per-call worst case would otherwise reach billions of
 *  expansions and freeze the browser (observed 2026-12-22). */
export const CERTIFY_RUN_NODE_BUDGET = 100_000_000;
const SEP_RATE = 1.4;
const SEP_BUCKET = 20;
const SEP_RMAX = 1240;
const SEP_NB = Math.floor(SEP_RMAX / SEP_BUCKET) + 1;
const SEP_KMAX = 40;
const SEP_TACT: { name: string; pe: number; qe: number; dc: number; cp: number; ig: number }[] = [
  ["確信", 300, 0, 10, 6, 0], ["作業", 120, 0, 10, 0, 0], ["模範作業", 180, 0, 10, 7, 0],
  ["倹約作業", 180, 0, 5, 18, 0], ["下地作業", 360, 0, 20, 18, 0], ["精密作業", 150, 100, 10, 32, 1],
  ["真価", 0, 300, 10, 6, 2], ["加工", 0, 100, 10, 18, 1], ["中級加工", 0, 125, 10, 18, 1],
  ["上級加工", 0, 150, 10, 18, 1], ["倹約加工", 0, 100, 5, 25, 1], ["下地加工", 0, 200, 20, 40, 2],
  ["洗練加工", 0, 100, 10, 24, 2], ["匠の神業", 0, 100, 0, 32, 1], ["ビエルゴの祝福", 0, 0, 10, 24, 0],
  ["ヴェネレーション", 0, 0, 0, 18, 0], ["イノベーション", 0, 0, 0, 18, 0],
  ["グレートストライド", 0, 0, 0, 32, 0], ["倹約", 0, 0, 0, 56, 0], ["長期倹約", 0, 0, 0, 98, 0],
  ["匠の絶技", 0, 0, 0, 0, 0], ["経過観察", 0, 0, 0, 7, 0],
].map((a) => ({ name: a[0] as string, pe: a[1] as number, qe: a[2] as number, dc: a[3] as number, cp: a[4] as number, ig: a[5] as number }));
const sepCreditOf = (n: string): number => (n === "倹約" ? 40 : n === "長期倹約" ? 80 : n === "匠の絶技" ? 20 : 0);
interface SepTables { Q: Float32Array; QS: number; qi: (b: number, i: number, inn: number, gs: number, tr: number, cb: number) => number; P: Float32Array; PS: number; pi: (b: number, ven: number, mus: number, tr: number) => number; /** Completion-exemption layers (Round 5b patch), built lazily by ensureSepExemptionTables() only for certification runs. */ QX?: Float32Array; PX?: Float32Array }
let sepTables: SepTables | null = null;
function buildSepTables(): SepTables {
  if (sepTables) return sepTables;
  const QS = SEP_NB * 11 * 5 * 4 * 2 * 3;
  const Q = new Float32Array((SEP_KMAX + 1) * QS);
  const qi = (b: number, i: number, inn: number, gs: number, tr: number, cb: number) => ((((b * 11 + i) * 5 + inn) * 4 + gs) * 2 + tr) * 3 + cb;
  for (let k = 1; k <= SEP_KMAX; k++) {
    const prev = Q.subarray((k - 1) * QS, k * QS), cur = Q.subarray(k * QS, (k + 1) * QS);
    for (let b = 0; b < SEP_NB; b++) { const R = b * SEP_BUCKET;
      for (let inner = 0; inner < 11; inner++) for (let inn = 0; inn < 5; inn++)
      for (let gs = 0; gs < 4; gs++) for (let tr = 0; tr < 2; tr++) for (let cb = 0; cb < 3; cb++) {
        let best = prev[qi(b, inner, inn, gs, tr, cb)] as number;
        for (const a of SEP_TACT) {
          if (a.pe > 0 && a.qe === 0) continue;
          if (a.name === "真価" || a.name === "ヴェネレーション") continue;
          if (a.name === "匠の神業" && inner < 10) continue;
          if (a.name === "ビエルゴの祝福" && inner === 0) continue;
          if (a.name === "匠の絶技" && tr) continue;
          if (a.name === "グレートストライド" && gs > 0) continue;
          if (a.name === "イノベーション" && inn > 1) continue;
          let acp = a.cp;
          if (a.name === "中級加工") acp = cb === 1 ? 18 : 32;
          if (a.name === "上級加工") acp = cb === 2 ? 18 : 46;
          const costR = acp + SEP_RATE * a.dc - SEP_RATE * sepCreditOf(a.name);
          if (R < acp) continue;
          const nb = Math.min(SEP_NB - 1, Math.ceil((R - costR) / SEP_BUCKET));
          if (nb < 0) continue;
          const baseQe = a.name === "ビエルゴの祝福" ? 100 + 20 * inner : a.qe;
          const gain = baseQe ? baseQe * (1 + (inn > 0 ? 0.5 : 0) + (gs > 0 ? 1 : 0)) * (1 + 0.1 * inner) : 0;
          const nInn = a.name === "イノベーション" ? 4 : Math.max(0, inn - 1);
          const nGs = a.name === "グレートストライド" ? 3 : (baseQe > 0 ? 0 : Math.max(0, gs - 1));
          const ig = a.name === "洗練加工" ? (cb === 1 ? 2 : 1) : a.ig;
          const nInner = a.name === "ビエルゴの祝福" ? 0 : Math.min(10, inner + ig);
          const nTr = (tr || a.name === "匠の絶技") ? 1 : 0;
          const nCb = a.name === "加工" ? 1 : a.name === "中級加工" ? 2 : a.name === "経過観察" ? 2 : 0;
          const v = gain + (prev[qi(nb, nInner, nInn, nGs, nTr, nCb)] as number);
          if (v > best) best = v;
        }
        cur[qi(b, inner, inn, gs, tr, cb)] = best;
      }
    }
    for (let b = 1; b < SEP_NB; b++) for (let j = 0; j < 11 * 5 * 4 * 2 * 3; j++) {
      const i1 = b * 11 * 5 * 4 * 2 * 3 + j, i0 = (b - 1) * 11 * 5 * 4 * 2 * 3 + j;
      if ((cur[i1] as number) < (cur[i0] as number)) cur[i1] = cur[i0] as number;
    }
  }
  const PS = SEP_NB * 5 * 6 * 2;
  const P = new Float32Array((SEP_KMAX + 1) * PS);
  const pi = (b: number, ven: number, mus: number, tr: number) => (((b * 5 + ven) * 6 + mus) * 2 + tr);
  for (let k = 1; k <= SEP_KMAX; k++) {
    const prev = P.subarray((k - 1) * PS, k * PS), cur = P.subarray(k * PS, (k + 1) * PS);
    for (let b = 0; b < SEP_NB; b++) { const R = b * SEP_BUCKET;
      for (let ven = 0; ven < 5; ven++) for (let mus = 0; mus < 6; mus++) for (let tr = 0; tr < 2; tr++) {
        let best = prev[pi(b, ven, mus, tr)] as number;
        for (const a of SEP_TACT) {
          if (a.pe === 0 && a.qe > 0) continue;
          if (["イノベーション", "グレートストライド", "経過観察", "確信"].includes(a.name)) continue;
          if (a.name === "匠の絶技" && tr) continue;
          if (a.name === "ヴェネレーション" && ven > 1) continue;
          const costR = a.cp + SEP_RATE * a.dc - SEP_RATE * sepCreditOf(a.name);
          if (R < a.cp) continue;
          const nb = Math.min(SEP_NB - 1, Math.ceil((R - costR) / SEP_BUCKET));
          if (nb < 0) continue;
          const gain = a.pe ? a.pe * (1 + (mus > 0 ? 1 : 0) + (ven > 0 ? 0.5 : 0)) : 0;
          const nVen = a.name === "ヴェネレーション" ? 4 : Math.max(0, ven - 1);
          const nMus = a.name === "確信" ? 5 : (a.pe > 0 ? 0 : Math.max(0, mus - 1));
          const nTr = (tr || a.name === "匠の絶技") ? 1 : 0;
          const v = gain + (prev[pi(nb, nVen, nMus, nTr)] as number);
          if (v > best) best = v;
        }
        cur[pi(b, ven, mus, tr)] = best;
      }
    }
    for (let b = 1; b < SEP_NB; b++) for (let j = 0; j < 5 * 6 * 2; j++) {
      const i1 = b * 5 * 6 * 2 + j, i0 = (b - 1) * 5 * 6 * 2 + j;
      if ((cur[i1] as number) < (cur[i0] as number)) cur[i1] = cur[i0] as number;
    }
  }
  sepTables = { Q, QS, qi, P, PS, pi };
  return sepTables;
}
// --- Completion-exemption layers QX/PX (Round 5b patch, 2026-12-22) --
// The separated tables above charge every action its durability
// cost, but in the real rules the progress-completing final action
// is exempt from durability failure (it still pays CP). QX[k] =
// max(Q[k], best gain of one final action whose durability charge
// is zeroed, on top of Q[k-1]); PX likewise. QX >= Q pointwise by
// construction (each layer starts as a copy of Q[k]).
// Verified in Round 5b (experiments, r5b_body_search_fixed.ts):
// no LB value changed in their populations (450 samples +
// adversarial 300 + probe + 8 benchmark representatives), and the
// Round 23 re-check confirmed all 40 benchmark ROOT LBs unchanged.
// On resource-tight mid-search states the exempt LB can be 1 lower
// (that is the correction working: the old LB charged durability
// on the completing action and could overestimate); it can never
// be higher, since QX >= Q / PX >= P pointwise by construction.
// A weaker bound only makes certification explore more, never
// certify falsely. Cost is real (table build
// +~3.1s once, +~14.2MB), so the layers are built LAZILY and read
// only when a caller passes exempt=true (certification runs only):
// normal improvement / WA* / shared searches pay nothing and keep
// the exact pre-patch bound values.
function ensureSepExemptionTables(T: SepTables): void {
  if (T.QX && T.PX) return;
  const { Q, QS, qi, P, PS, pi } = T;
  const QX = new Float32Array(Q.length);
  const PX = new Float32Array(P.length);
  for (let k = 1; k <= SEP_KMAX; k++) {
    const prevQ = Q.subarray((k - 1) * QS, k * QS), curX = QX.subarray(k * QS, (k + 1) * QS);
    curX.set(Q.subarray(k * QS, (k + 1) * QS));
    for (let b = 0; b < SEP_NB; b++) { const R = b * SEP_BUCKET;
      for (let inner = 0; inner < 11; inner++) for (let inn = 0; inn < 5; inn++)
      for (let gs = 0; gs < 4; gs++) for (let tr = 0; tr < 2; tr++) for (let cb = 0; cb < 3; cb++) {
        let best = curX[qi(b, inner, inn, gs, tr, cb)] as number;
        for (const a of SEP_TACT) {
          if (a.pe > 0 && a.qe === 0) continue;
          if (a.name === "真価" || a.name === "ヴェネレーション") continue;
          if (a.name === "匠の神業" && inner < 10) continue;
          if (a.name === "ビエルゴの祝福" && inner === 0) continue;
          if (a.name === "匠の絶技" && tr) continue;
          if (a.name === "グレートストライド" && gs > 0) continue;
          if (a.name === "イノベーション" && inn > 1) continue;
          let acp = a.cp;
          if (a.name === "中級加工") acp = cb === 1 ? 18 : 32;
          if (a.name === "上級加工") acp = cb === 2 ? 18 : 46;
          const costRx = acp - SEP_RATE * sepCreditOf(a.name);
          if (R < acp) continue;
          const nb = Math.min(SEP_NB - 1, Math.ceil((R - costRx) / SEP_BUCKET));
          if (nb < 0) continue;
          const baseQe = a.name === "ビエルゴの祝福" ? 100 + 20 * inner : a.qe;
          const gain = baseQe ? baseQe * (1 + (inn > 0 ? 0.5 : 0) + (gs > 0 ? 1 : 0)) * (1 + 0.1 * inner) : 0;
          const nInn = a.name === "イノベーション" ? 4 : Math.max(0, inn - 1);
          const nGs = a.name === "グレートストライド" ? 3 : (baseQe > 0 ? 0 : Math.max(0, gs - 1));
          const ig = a.name === "洗練加工" ? (cb === 1 ? 2 : 1) : a.ig;
          const nInner = a.name === "ビエルゴの祝福" ? 0 : Math.min(10, inner + ig);
          const nTr = (tr || a.name === "匠の絶技") ? 1 : 0;
          const nCb = a.name === "加工" ? 1 : a.name === "中級加工" ? 2 : a.name === "経過観察" ? 2 : 0;
          const v = gain + (prevQ[qi(nb, nInner, nInn, nGs, nTr, nCb)] as number);
          if (v > best) best = v;
        }
        curX[qi(b, inner, inn, gs, tr, cb)] = best;
      }
    }
    for (let b = 1; b < SEP_NB; b++) for (let j = 0; j < 11 * 5 * 4 * 2 * 3; j++) {
      const i1 = b * 11 * 5 * 4 * 2 * 3 + j, i0 = (b - 1) * 11 * 5 * 4 * 2 * 3 + j;
      if ((curX[i1] as number) < (curX[i0] as number)) curX[i1] = curX[i0] as number;
    }
    const prevP = P.subarray((k - 1) * PS, k * PS), curPX = PX.subarray(k * PS, (k + 1) * PS);
    curPX.set(P.subarray(k * PS, (k + 1) * PS));
    for (let b = 0; b < SEP_NB; b++) { const R = b * SEP_BUCKET;
      for (let ven = 0; ven < 5; ven++) for (let mus = 0; mus < 6; mus++) for (let tr = 0; tr < 2; tr++) {
        let best = curPX[pi(b, ven, mus, tr)] as number;
        for (const a of SEP_TACT) {
          if (a.pe === 0 && a.qe > 0) continue;
          if (["イノベーション", "グレートストライド", "経過観察", "確信"].includes(a.name)) continue;
          if (a.name === "匠の絶技" && tr) continue;
          if (a.name === "ヴェネレーション" && ven > 1) continue;
          const costRx = a.cp - SEP_RATE * sepCreditOf(a.name);
          if (R < a.cp) continue;
          const nb = Math.min(SEP_NB - 1, Math.ceil((R - costRx) / SEP_BUCKET));
          if (nb < 0) continue;
          const gain = a.pe ? a.pe * (1 + (mus > 0 ? 1 : 0) + (ven > 0 ? 0.5 : 0)) : 0;
          const nVen = a.name === "ヴェネレーション" ? 4 : Math.max(0, ven - 1);
          const nMus = a.name === "確信" ? 5 : (a.pe > 0 ? 0 : Math.max(0, mus - 1));
          const nTr = (tr || a.name === "匠の絶技") ? 1 : 0;
          const v = gain + (prevP[pi(nb, nVen, nMus, nTr)] as number);
          if (v > best) best = v;
        }
        curPX[pi(b, ven, mus, tr)] = best;
      }
    }
    for (let b = 1; b < SEP_NB; b++) for (let j = 0; j < 5 * 6 * 2; j++) {
      const i1 = b * 5 * 6 * 2 + j, i0 = (b - 1) * 5 * 6 * 2 + j;
      if ((curPX[i1] as number) < (curPX[i0] as number)) curPX[i1] = curPX[i0] as number;
    }
  }
  T.QX = QX;
  T.PX = PX;
}
function comboOf(s: State): number {
  return s.prevSkillName === "加工" ? 1 : s.prevSkillName === "中級加工" ? 2 : s.prevSkillName === "経過観察" ? 3 : 0;
}
/** Remaining-steps lower bound from the separated tables.
 *  exempt=true reads the completion-exemption layers QX/PX
 *  (certification runs only; see ensureSepExemptionTables). */
function sepLbRem(ctx: Context, T: SepTables, s: State, exempt = false): number {
  const R = Math.max(0, ctx.params.cp - s.cpTotal) + SEP_RATE * (Math.max(0, ctx.params.durabilityMax - s.cumulative) + s.buffs.manipulation * 5 + s.buffs.wasteNot * 10 + (s.buffs.trainedPerfection ? 20 : 0));
  const bIdx = Math.min(SEP_NB - 1, Math.ceil(R / SEP_BUCKET));
  const tr = s.usedTrained ? 1 : 0, cb = Math.min(2, comboOf(s));
  const qReq = ctx.qualityUnit > 0 ? (ctx.neededQualityGain / ctx.qualityUnit) * 100 - (s.quality / ctx.qualityUnit) * 100 : 0;
  const pReq = ctx.progressUnit > 0 ? (ctx.params.requiredProgress / ctx.progressUnit) * 100 - (s.progress / ctx.progressUnit) * 100 : 0;
  // Round 16: the table offsets do not depend on k; compute them once
  // instead of on every iteration of the scan below.
  const qOff = T.qi(bIdx, s.inner, s.buffs.innovation, s.buffs.greatStrides, tr, cb);
  const pOff = T.pi(bIdx, s.buffs.veneration, s.buffs.muscle, tr);
  const QT = exempt && T.QX ? T.QX : T.Q;
  const PT = exempt && T.PX ? T.PX : T.P;
  for (let k = 0; k <= SEP_KMAX; k++) {
    const q = QT[k * T.QS + qOff] as number;
    const pr = PT[k * T.PS + pOff] as number;
    if (q >= qReq - 1e-9 && pr >= pReq - 1e-9) return k;
  }
  return Infinity;
}
// Round 16: the dominance-cache key packs the same 18 fields as the
// old string key into one exact float64 integer (same approach as the
// Round 9 beam keys). Radices are sized with headroom over the field
// maxima (inner <= 10, innovation <= 4, greatStrides <= 3,
// veneration <= 4, muscle <= 5, manipulation <= 8, wasteNot <= 8,
// finalAppraisal <= 5, combo <= 3, cosmicSteadyHand <= 3), so the
// packing is injective and dominance decisions are unchanged.
function dfsDomKey(s: State): number {
  const b = s.buffs;
  let k = s.inner;
  k = k * 8 + b.innovation;
  k = k * 4 + b.greatStrides;
  k = k * 8 + b.veneration;
  k = k * 8 + b.muscle;
  k = k * 16 + b.manipulation;
  k = k * 16 + b.wasteNot;
  k = k * 2 + (b.trainedPerfection ? 1 : 0);
  k = k * 2 + (s.usedTrained ? 1 : 0);
  k = k * 8 + b.finalAppraisal;
  k = k * 4 + comboOf(s);
  k = k * 2 + (s.turnsPassed === 0 ? 1 : 0);
  k = k * 2 + (b.heartAndSoul ? 1 : 0);
  k = k * 4 + b.cosmicSteadyHand;
  k = k * 2 + (b.expedience ? 1 : 0);
  k = k * 2 + (s.usedQuickInno ? 1 : 0);
  k = k * 2 + (s.usedHeartSoul ? 1 : 0);
  k = k * 2 + (s.usedCosmic ? 1 : 0);
  return k;
}
// --- Flat SoA stack-arena state representation for the single-recipe
// DFS improvement / certification path (stage 1, adopted in Round 22).
//
// The DFS is strictly depth-first, so the only live states are the
// ones on the current path: slot index == depth in one preallocated
// Float64Array (stride 24). transitionFlat() mirrors transition()
// statement by statement and writes the child into slot depth+1
// instead of allocating a State + BuffState object pair.
// candidateActions / sepLbRem / dfsDomKey have slot-direct mirrors
// (candidateActionsFlat / sepLbRemFlat / dfsDomKeyFlat) that are
// statement-level transcriptions of the object versions (same branch
// order, same arithmetic), so the child-generation order, dominance
// decisions and bound values are bit-identical to the object path.
// Equivalence against the originals is verified on large random state
// samples by the test kept in the experiments workspace
// (r19-equiv.ts / runR19Equivalence in r19-src) — rerun it after
// touching either side. NOTE: candidate buffers are per-depth
// (candBufs[depth]); a buffer shared across recursion frames would be
// overwritten by child frames while the parent is still iterating
// (Round 19 bug).
// The flat layout does not carry State.score, so this path is only
// used with the DFS context (skipScore: true).
const FS_STRIDE = 24;
const O_SKILL = 0;
const O_CP = 1;
const O_PROG = 2;
const O_QUAL = 3;
const O_INNER = 4;
const O_CUM = 5;
const O_TURNS = 6;
const O_TIME = 7;
const O_BMUSCLE = 8;
const O_BVEN = 9;
const O_BINNOV = 10;
const O_BGS = 11;
const O_BMANIP = 12;
const O_BWASTE = 13;
const O_BTP = 14;
const O_BHS = 15;
const O_BFA = 16;
const O_BCSH = 17;
const O_BEXP = 18;
const O_UT = 19;
const O_UQI = 20;
const O_UHS = 21;
const O_UC = 22;

interface FlatSkills {
  names: string[];
  idOf: Map<string, number>;
  cp: Float64Array;
  progEff: Float64Array;
  qualEff: Float64Array;
  dur: Float64Array;
  inner: Float64Array;
  fullRestore: Uint8Array;
  wait: Float64Array;
  noTurn: Uint8Array;
  goodOnly: Uint8Array;
  idKakou: number;
  idChuukyuu: number;
  idJoukyuu: number;
  idKeika: number;
  idHiketsu: number;
  idGroundwork: number;
  idByregot: number;
  idSenshin: number;
  idMuscle: number;
  idVen: number;
  idInnov: number;
  idGS: number;
  idManip: number;
  idWaste: number;
  idWaste2: number;
  idTrained: number;
  idQuickInno: number;
  idHeartSoul: number;
  idFinalAppraisal: number;
  idCosmic: number;
  idHasty: number;
  // Round 19: extra IDs + per-ID permission tables for the
  // slot-direct candidateActions mirror.
  idShinka: number;
  idPerfectMend: number;
  idMastersMend: number;
  idSagyou: number;
  idMohan: number;
  idSetsuyakuSagyou: number;
  idSeimitsu: number;
  idShuuchuuKakou: number;
  idShuuchuuSagyou: number;
  idSetsuyakuKakou: number;
  idGroundworkKakou: number;
  idKamiwaza: number;
  idDaring: number;
  idTokkan: number;
  allowed: Uint8Array;
  allowedRelax: Uint8Array;
}

const flatSkillsCache = new WeakMap<Context, FlatSkills>();
function flatSkillsFor(ctx: Context): FlatSkills {
  const hit = flatSkillsCache.get(ctx);
  if (hit) return hit;
  const names = [...ctx.byName.keys()];
  const n = names.length;
  const F: FlatSkills = {
    names,
    idOf: new Map(names.map((name, i) => [name, i] as [string, number])),
    cp: new Float64Array(n),
    progEff: new Float64Array(n),
    qualEff: new Float64Array(n),
    dur: new Float64Array(n),
    inner: new Float64Array(n),
    fullRestore: new Uint8Array(n),
    wait: new Float64Array(n),
    noTurn: new Uint8Array(n),
    goodOnly: new Uint8Array(n),
    idKakou: -1, idChuukyuu: -1, idJoukyuu: -1, idKeika: -1,
    idHiketsu: -1, idGroundwork: -1, idByregot: -1, idSenshin: -1,
    idMuscle: -1, idVen: -1, idInnov: -1, idGS: -1, idManip: -1,
    idWaste: -1, idWaste2: -1, idTrained: -1, idQuickInno: -1,
    idHeartSoul: -1, idFinalAppraisal: -1, idCosmic: -1, idHasty: -1,
    idShinka: -1, idPerfectMend: -1, idMastersMend: -1, idSagyou: -1,
    idMohan: -1, idSetsuyakuSagyou: -1, idSeimitsu: -1,
    idShuuchuuKakou: -1, idShuuchuuSagyou: -1, idSetsuyakuKakou: -1,
    idGroundworkKakou: -1, idKamiwaza: -1, idDaring: -1, idTokkan: -1,
    allowed: new Uint8Array(n), allowedRelax: new Uint8Array(n),
  };
  const id = (name: string): number => F.idOf.get(name) ?? -1;
  names.forEach((name, i) => {
    const sk = ctx.byName.get(name) as SkillDef;
    F.cp[i] = sk.cp;
    F.progEff[i] = sk.progressEff;
    F.qualEff[i] = sk.qualityEff;
    F.dur[i] = sk.durability;
    F.inner[i] = sk.inner;
    F.fullRestore[i] = sk.fullRestore ? 1 : 0;
    F.wait[i] = sk.waitSeconds;
    F.noTurn[i] = NO_TURN.has(name) ? 1 : 0;
    F.goodOnly[i] = GOOD_ONLY.has(name) ? 1 : 0;
  });
  F.idKakou = id("加工");
  F.idChuukyuu = id("中級加工");
  F.idJoukyuu = id("上級加工");
  F.idKeika = id("経過観察");
  F.idHiketsu = id("秘訣");
  F.idGroundwork = id("下地作業");
  F.idByregot = id("ビエルゴの祝福");
  F.idSenshin = id("洗練加工");
  F.idMuscle = id("確信");
  F.idVen = id("ヴェネレーション");
  F.idInnov = id("イノベーション");
  F.idGS = id("グレートストライド");
  F.idManip = id("マニピュレーション");
  F.idWaste = id("倹約");
  F.idWaste2 = id("長期倹約");
  F.idTrained = id("匠の絶技");
  F.idQuickInno = id("クイックイノベーション");
  F.idHeartSoul = id("一心不乱");
  F.idFinalAppraisal = id("最終確認");
  F.idCosmic = id("コスモステディハンド");
  F.idHasty = id("ヘイスティタッチ");
  F.idShinka = id("真価");
  F.idPerfectMend = id("パーフェクトメンド");
  F.idMastersMend = id("マスターズメンド");
  F.idSagyou = id("作業");
  F.idMohan = id("模範作業");
  F.idSetsuyakuSagyou = id("倹約作業");
  F.idSeimitsu = id("精密作業");
  F.idShuuchuuKakou = id("集中加工");
  F.idShuuchuuSagyou = id("集中作業");
  F.idSetsuyakuKakou = id("倹約加工");
  F.idGroundworkKakou = id("下地加工");
  F.idKamiwaza = id("匠の神業");
  F.idDaring = id("デアリングタッチ");
  F.idTokkan = id("突貫作業");
  // Round 19: per-ID mirror of candidateActions' static permission
  // filter (the allowedNames / allowedNamesRelax sets), computed from
  // the same predicates over names.
  names.forEach((name, i) => {
    const base =
      (ctx.options.allowMeister || !MEISTER.has(name)) &&
      (ctx.options.allowCosmicSteadyHand ||
        (name !== "コスモステディハンド" && !SUCCESS_RATE.has(name)));
    F.allowedRelax[i] = base && (!EXCLUDED.has(name) || name === "経過観察") ? 1 : 0;
    F.allowed[i] = base && !EXCLUDED.has(name) ? 1 : 0;
  });
  flatSkillsCache.set(ctx, F);
  return F;
}

/** Generalized flat transition: reads (srcA, so), writes
 *  (dstA, dst). Returns false exactly where transition() returns null. */
function transitionFlatInto(
  ctx: Context,
  F: FlatSkills,
  srcA: Float64Array,
  so: number,
  dstA: Float64Array,
  dst: number,
  skillId: number,
): boolean {
  const { params } = ctx;
  const prevId = srcA[so + O_SKILL] as number;
  const cpTotal0 = srcA[so + O_CP] as number;
  const progress0 = srcA[so + O_PROG] as number;
  const quality0 = srcA[so + O_QUAL] as number;
  const inner0 = srcA[so + O_INNER] as number;
  const cum0 = srcA[so + O_CUM] as number;
  const bMuscle = srcA[so + O_BMUSCLE] as number;
  const bVen = srcA[so + O_BVEN] as number;
  const bInnov = srcA[so + O_BINNOV] as number;
  const bGS = srcA[so + O_BGS] as number;
  const bManip = srcA[so + O_BMANIP] as number;
  const bWaste = srcA[so + O_BWASTE] as number;
  const bTP = srcA[so + O_BTP] as number;
  const bHS = srcA[so + O_BHS] as number;
  const bFA = srcA[so + O_BFA] as number;
  const bCSH = srcA[so + O_BCSH] as number;
  const noTurn = F.noTurn[skillId] === 1;
  const durabilityBefore = params.durabilityMax - cum0;

  let cpCost = F.cp[skillId] as number;
  if (
    (skillId === F.idChuukyuu && prevId === F.idKakou) ||
    (skillId === F.idJoukyuu &&
      (prevId === F.idChuukyuu || prevId === F.idKeika))
  ) {
    cpCost = Math.min(cpCost, 18);
  }
  if (skillId === F.idHiketsu) cpCost = -Math.min(20, cpTotal0);
  const cpTotal = cpTotal0 + cpCost;
  if (cpTotal > params.cp) return false;

  const skillDur = F.dur[skillId] as number;
  const groundworkActualCost = bTP ? 0 : bWaste > 0 ? skillDur / 2 : skillDur;
  const groundworkHalved =
    skillId === F.idGroundwork && skillDur > 0 && durabilityBefore < groundworkActualCost;
  const progBuff = (bMuscle > 0 ? 1 : 0) + (bVen > 0 ? 0.5 : 0);
  const progressEff = (F.progEff[skillId] as number) * (groundworkHalved ? 0.5 : 1) * (1 + progBuff);
  let progressGain = Math.floor((ctx.progressUnit * progressEff) / 100);
  const consumesFinalAppraisal = bFA > 0 && (F.progEff[skillId] as number) > 0;
  if (consumesFinalAppraisal && progress0 + progressGain >= params.requiredProgress) {
    progressGain = Math.max(0, params.requiredProgress - 1 - progress0);
  }
  const progress = progress0 + progressGain;

  const baseQualityEff =
    skillId === F.idByregot ? 100 + inner0 * 20 : (F.qualEff[skillId] as number);
  const qualBuff = (bGS > 0 ? 1 : 0) + (bInnov > 0 ? 0.5 : 0);
  const qualityEff = baseQualityEff * (1 + qualBuff) * (1 + inner0 * 0.1);
  const qualityGain = Math.floor((ctx.qualityUnit * qualityEff) / 100);
  const quality = quality0 + qualityGain;

  const completedHere = progressGain > 0 && progress >= params.requiredProgress;
  if (
    completedHere &&
    quality < ctx.neededQualityGain &&
    ctx.options.objective !== "quality"
  ) {
    return false;
  }

  let durabilityCost = 0;
  let cumulativeAfterCost = cum0;
  if (F.fullRestore[skillId] === 1) {
    cumulativeAfterCost = 0;
    durabilityCost = -cum0;
  } else if (skillDur < 0) {
    cumulativeAfterCost = Math.max(0, cum0 + skillDur);
    durabilityCost = cumulativeAfterCost - cum0;
  } else {
    durabilityCost = bTP ? 0 : bWaste > 0 ? skillDur / 2 : skillDur;
    cumulativeAfterCost = cum0 + durabilityCost;
  }
  const failed =
    durabilityCost > 0 &&
    params.durabilityMax - cumulativeAfterCost <= 0 &&
    !completedHere;
  if (failed) return false;

  let cumulative = cumulativeAfterCost;
  if (!completedHere && !noTurn && bManip > 0) {
    cumulative = Math.max(0, cumulativeAfterCost - 5);
  }

  const innerGain =
    (F.inner[skillId] as number) +
    (skillId === F.idSenshin && prevId === F.idKakou ? 1 : 0);
  const inner = skillId === F.idByregot ? 0 : Math.min(10, inner0 + innerGain);

  let nMuscle = bMuscle, nVen = bVen, nInnov = bInnov, nGS = bGS,
    nManip = bManip, nWaste = bWaste, nTP = bTP, nHS = bHS, nFA = bFA,
    nCSH = bCSH;
  let nExp = srcA[so + O_BEXP] as number;
  if (noTurn) {
    nInnov =
      skillId === F.idQuickInno ? (bInnov > 0 ? bInnov : 1) : bInnov;
    nHS = skillId === F.idHeartSoul ? 1 : bHS;
    nFA = skillId === F.idFinalAppraisal ? 5 : bFA;
  } else {
    nMuscle =
      skillId === F.idMuscle
        ? 5
        : (F.progEff[skillId] as number) > 0
          ? 0
          : dec(bMuscle);
    nVen = skillId === F.idVen ? 4 : dec(bVen);
    nInnov = skillId === F.idInnov ? 4 : dec(bInnov);
    nGS =
      skillId === F.idGS
        ? 3
        : (F.qualEff[skillId] as number) > 0
          ? 0
          : dec(bGS);
    nManip = skillId === F.idManip ? 8 : dec(bManip);
    nWaste =
      skillId === F.idWaste ? 4 : skillId === F.idWaste2 ? 8 : dec(bWaste);
    nTP = skillId === F.idTrained ? 1 : skillDur > 0 ? 0 : bTP;
    nHS = F.goodOnly[skillId] === 1 ? 0 : bHS;
    nFA = consumesFinalAppraisal ? 0 : dec(bFA);
    nCSH = skillId === F.idCosmic ? 3 : dec(bCSH);
    nExp = skillId === F.idHasty && bCSH > 0 ? 1 : 0;
  }

  dstA[dst + O_SKILL] = skillId;
  dstA[dst + O_CP] = cpTotal;
  dstA[dst + O_PROG] = progress;
  dstA[dst + O_QUAL] = quality;
  dstA[dst + O_INNER] = inner;
  dstA[dst + O_CUM] = cumulative;
  dstA[dst + O_TURNS] = (srcA[so + O_TURNS] as number) + (noTurn ? 0 : 1);
  dstA[dst + O_TIME] = (srcA[so + O_TIME] as number) + (F.wait[skillId] as number);
  dstA[dst + O_BMUSCLE] = nMuscle;
  dstA[dst + O_BVEN] = nVen;
  dstA[dst + O_BINNOV] = nInnov;
  dstA[dst + O_BGS] = nGS;
  dstA[dst + O_BMANIP] = nManip;
  dstA[dst + O_BWASTE] = nWaste;
  dstA[dst + O_BTP] = nTP;
  dstA[dst + O_BHS] = nHS;
  dstA[dst + O_BFA] = nFA;
  dstA[dst + O_BCSH] = nCSH;
  dstA[dst + O_BEXP] = nExp;
  dstA[dst + O_UT] = (srcA[so + O_UT] as number) || skillId === F.idTrained ? 1 : 0;
  dstA[dst + O_UQI] = (srcA[so + O_UQI] as number) || skillId === F.idQuickInno ? 1 : 0;
  dstA[dst + O_UHS] = (srcA[so + O_UHS] as number) || skillId === F.idHeartSoul ? 1 : 0;
  dstA[dst + O_UC] = (srcA[so + O_UC] as number) || skillId === F.idCosmic ? 1 : 0;
  return true;
}
/** Flat mirror of transition(): reads slot `depth`, writes slot
 *  `depth + 1`. Returns false exactly where transition() returns null. */
function transitionFlat(
  ctx: Context,
  F: FlatSkills,
  A: Float64Array,
  depth: number,
  skillId: number,
): boolean {
  return transitionFlatInto(ctx, F, A, depth * FS_STRIDE, A, (depth + 1) * FS_STRIDE, skillId);
}


/** Reusable State view over one arena slot, for the readers that
 *  still take a State (candidateActions / sepLbRem / dfsDomKey). */
function makeFlatView(): { view: State; buffs: BuffState } {
  const buffs: BuffState = { ...EMPTY_BUFFS };
  const view: State = {
    parent: null, skillName: "", depth: 0, cpTotal: 0, progress: 0,
    quality: 0, inner: 0, cumulative: 0, buffs, turnsPassed: 0,
    prevSkillName: "", usedTrained: false, usedQuickInno: false,
    usedHeartSoul: false, usedCosmic: false, timeSeconds: 0, score: 0,
  };
  return { view, buffs };
}

function loadFlatView(
  A: Float64Array,
  F: FlatSkills,
  depth: number,
  view: State,
  buffs: BuffState,
): void {
  const o = depth * FS_STRIDE;
  const skillId = A[o + O_SKILL] as number;
  const name = skillId < 0 ? "" : (F.names[skillId] as string);
  view.skillName = name;
  view.prevSkillName = name;
  view.depth = depth;
  view.cpTotal = A[o + O_CP] as number;
  view.progress = A[o + O_PROG] as number;
  view.quality = A[o + O_QUAL] as number;
  view.inner = A[o + O_INNER] as number;
  view.cumulative = A[o + O_CUM] as number;
  view.turnsPassed = A[o + O_TURNS] as number;
  view.timeSeconds = A[o + O_TIME] as number;
  view.usedTrained = (A[o + O_UT] as number) === 1;
  view.usedQuickInno = (A[o + O_UQI] as number) === 1;
  view.usedHeartSoul = (A[o + O_UHS] as number) === 1;
  view.usedCosmic = (A[o + O_UC] as number) === 1;
  buffs.muscle = A[o + O_BMUSCLE] as number;
  buffs.veneration = A[o + O_BVEN] as number;
  buffs.innovation = A[o + O_BINNOV] as number;
  buffs.greatStrides = A[o + O_BGS] as number;
  buffs.manipulation = A[o + O_BMANIP] as number;
  buffs.wasteNot = A[o + O_BWASTE] as number;
  buffs.trainedPerfection = (A[o + O_BTP] as number) === 1;
  buffs.heartAndSoul = (A[o + O_BHS] as number) === 1;
  buffs.finalAppraisal = A[o + O_BFA] as number;
  buffs.cosmicSteadyHand = A[o + O_BCSH] as number;
  buffs.expedience = (A[o + O_BEXP] as number) === 1;
}

/** Materialise the found path (slots 0..depth) as a State chain.
 *  Runs once per found solution, so object allocation is fine here. */
function buildStateChainFromArena(A: Float64Array, F: FlatSkills, depth: number): State {
  const { view, buffs } = makeFlatView();
  let parent: State | null = null;
  for (let d = 0; d <= depth; d++) {
    loadFlatView(A, F, d, view, buffs);
    const st: State = {
      parent,
      skillName: view.skillName,
      depth: d,
      cpTotal: view.cpTotal,
      progress: view.progress,
      quality: view.quality,
      inner: view.inner,
      cumulative: view.cumulative,
      buffs: { ...buffs },
      turnsPassed: view.turnsPassed,
      prevSkillName: view.prevSkillName,
      usedTrained: view.usedTrained,
      usedQuickInno: view.usedQuickInno,
      usedHeartSoul: view.usedHeartSoul,
      usedCosmic: view.usedCosmic,
      timeSeconds: view.timeSeconds,
      score: 0,
    };
    parent = st;
  }
  return parent as State;
}

function comboFlat(F: FlatSkills, prevId: number): number {
  return prevId === F.idKakou ? 1 : prevId === F.idChuukyuu ? 2 : prevId === F.idKeika ? 3 : 0;
}

/** Slot-direct mirror of dfsDomKey(). */
function dfsDomKeyFlat(F: FlatSkills, A: Float64Array, depth: number): number {
  const o = depth * FS_STRIDE;
  let k = A[o + O_INNER] as number;
  k = k * 8 + (A[o + O_BINNOV] as number);
  k = k * 4 + (A[o + O_BGS] as number);
  k = k * 8 + (A[o + O_BVEN] as number);
  k = k * 8 + (A[o + O_BMUSCLE] as number);
  k = k * 16 + (A[o + O_BMANIP] as number);
  k = k * 16 + (A[o + O_BWASTE] as number);
  k = k * 2 + (A[o + O_BTP] as number);
  k = k * 2 + (A[o + O_UT] as number);
  k = k * 8 + (A[o + O_BFA] as number);
  k = k * 4 + comboFlat(F, A[o + O_SKILL] as number);
  k = k * 2 + ((A[o + O_TURNS] as number) === 0 ? 1 : 0);
  k = k * 2 + (A[o + O_BHS] as number);
  k = k * 4 + (A[o + O_BCSH] as number);
  k = k * 2 + (A[o + O_BEXP] as number);
  k = k * 2 + (A[o + O_UQI] as number);
  k = k * 2 + (A[o + O_UHS] as number);
  k = k * 2 + (A[o + O_UC] as number);
  return k;
}

/** Slot-direct mirror of sepLbRem(). */
function sepLbRemFlat(ctx: Context, T: SepTables, F: FlatSkills, A: Float64Array, depth: number, exempt = false): number {
  const o = depth * FS_STRIDE;
  const cpTotal = A[o + O_CP] as number;
  const cumulative = A[o + O_CUM] as number;
  const bManip = A[o + O_BMANIP] as number;
  const bWaste = A[o + O_BWASTE] as number;
  const bTP = A[o + O_BTP] as number;
  const R = Math.max(0, ctx.params.cp - cpTotal) + SEP_RATE * (Math.max(0, ctx.params.durabilityMax - cumulative) + bManip * 5 + bWaste * 10 + (bTP ? 20 : 0));
  const bIdx = Math.min(SEP_NB - 1, Math.ceil(R / SEP_BUCKET));
  const tr = A[o + O_UT] as number, cb = Math.min(2, comboFlat(F, A[o + O_SKILL] as number));
  const qReq = ctx.qualityUnit > 0 ? (ctx.neededQualityGain / ctx.qualityUnit) * 100 - ((A[o + O_QUAL] as number) / ctx.qualityUnit) * 100 : 0;
  const pReq = ctx.progressUnit > 0 ? (ctx.params.requiredProgress / ctx.progressUnit) * 100 - ((A[o + O_PROG] as number) / ctx.progressUnit) * 100 : 0;
  const qOff = T.qi(bIdx, A[o + O_INNER] as number, A[o + O_BINNOV] as number, A[o + O_BGS] as number, tr, cb);
  const pOff = T.pi(bIdx, A[o + O_BVEN] as number, A[o + O_BMUSCLE] as number, tr);
  const QT = exempt && T.QX ? T.QX : T.Q;
  const PT = exempt && T.PX ? T.PX : T.P;
  for (let k = 0; k <= SEP_KMAX; k++) {
    const q = QT[k * T.QS + qOff] as number;
    const pr = PT[k * T.PS + pOff] as number;
    if (q >= qReq - 1e-9 && pr >= pReq - 1e-9) return k;
  }
  return Infinity;
}

/** Slot-direct mirror of candidateActions(): writes candidate skill
 *  IDs into `buf` in the original generation order and returns the
 *  count. Transcribed branch by branch from candidateActions(). */
function candidateActionsFlat(
  ctx: Context,
  F: FlatSkills,
  A: Float64Array,
  depth: number,
  dfsRelax: boolean,
  buf: Int32Array,
): number {
  const { params, neededQualityGain } = ctx;
  const o = depth * FS_STRIDE;
  const quality = A[o + O_QUAL] as number;
  const progress = A[o + O_PROG] as number;
  const cumulative = A[o + O_CUM] as number;
  const turnsPassed = A[o + O_TURNS] as number;
  const cpTotal = A[o + O_CP] as number;
  const inner = A[o + O_INNER] as number;
  const prevId = A[o + O_SKILL] as number;
  const bVen = A[o + O_BVEN] as number;
  const bInnov = A[o + O_BINNOV] as number;
  const bGS = A[o + O_BGS] as number;
  const bManip = A[o + O_BMANIP] as number;
  const bWaste = A[o + O_BWASTE] as number;
  const bTP = A[o + O_BTP] as number;
  const bHS = A[o + O_BHS] as number;
  const bFA = A[o + O_BFA] as number;
  const bCSH = A[o + O_BCSH] as number;
  const bExp = A[o + O_BEXP] as number;
  const usedTrained = (A[o + O_UT] as number) === 1;
  const usedQuickInno = (A[o + O_UQI] as number) === 1;
  const usedHeartSoul = (A[o + O_UHS] as number) === 1;
  const usedCosmic = (A[o + O_UC] as number) === 1;

  const qualityDone =
    ctx.options.objective !== "quality" && quality >= neededQualityGain;
  const progressRemaining = params.requiredProgress - progress;
  const durabilityRemaining = params.durabilityMax - cumulative;
  const allowed = dfsRelax ? F.allowedRelax : F.allowed;
  let n = 0;
  const add = (id: number) => {
    if (id >= 0 && allowed[id] === 1) buf[n++] = id;
  };
  const mastersMendAt = dfsRelax ? 10 : Math.min(25, params.durabilityMax - 5);

  if (turnsPassed === 0) {
    add(F.idMuscle);
    if (!qualityDone) add(F.idShinka);
  }

  if (qualityDone) {
    if (bVen === 0 && progressRemaining > ctx.progressUnit * 2) {
      add(F.idVen);
    }
    if (!usedTrained && !bTP) add(F.idTrained);
    if (
      ctx.options.allowCosmicSteadyHand &&
      !usedCosmic &&
      bCSH === 0 &&
      progressRemaining > ctx.progressUnit * 2
    ) {
      add(F.idCosmic);
    }
    if (cumulative >= 30) add(F.idPerfectMend);
    if (cumulative >= mastersMendAt && (dfsRelax || cumulative < 55)) {
      add(F.idMastersMend);
    }
    add(F.idSagyou);
    add(F.idMohan);
    if (bWaste === 0) add(F.idSetsuyakuSagyou);
    add(F.idGroundwork);
    add(F.idSeimitsu);
    if (bHS) add(F.idShuuchuuSagyou);
    if (bCSH > 0) add(F.idTokkan);
    return n;
  }

  if (bVen === 0 && progressRemaining > ctx.progressUnit * 2) {
    add(F.idVen);
  }
  if (bInnov === 0) add(F.idInnov);
  if (bGS === 0 && inner >= 5) add(F.idGS);
  if (bManip === 0) add(F.idManip);
  if (bWaste === 0) {
    add(F.idWaste);
    add(F.idWaste2);
  }
  if (!usedTrained && !bTP) add(F.idTrained);
  if (
    ctx.options.allowCosmicSteadyHand &&
    !usedCosmic &&
    bCSH === 0 &&
    !bExp &&
    (ctx.options.objective === "quality" ||
      progressRemaining > ctx.progressUnit * 2 ||
      neededQualityGain - quality > ctx.qualityUnit * 1.5)
  ) {
    add(F.idCosmic);
  }

  if (cumulative >= 35) add(F.idPerfectMend);
  if (
    cumulative >= mastersMendAt &&
    (dfsRelax || ctx.options.objective === "quality" || cumulative < 55)
  ) {
    add(F.idMastersMend);
  }

  if (ctx.options.allowMeister) {
    if (!usedQuickInno && bInnov === 0) add(F.idQuickInno);
    if (!usedHeartSoul && !bHS) add(F.idHeartSoul);
  }
  if (bHS) {
    if (cpTotal >= 20) add(F.idHiketsu);
    add(F.idShuuchuuKakou);
    add(F.idShuuchuuSagyou);
  }

  const smallestProgressGain = Math.floor(
    (ctx.progressUnit * 120 * (1 + ((A[o + O_BMUSCLE] as number) > 0 ? 1 : 0) + (bVen > 0 ? 0.5 : 0))) / 100,
  );
  if (progressRemaining <= smallestProgressGain && bFA === 0) {
    add(F.idFinalAppraisal);
  }
  if (
    ctx.options.objective === "quality" ||
    progressRemaining <= ctx.progressUnit * 1.6
  ) {
    add(F.idSagyou);
  }
  add(F.idMohan);
  if (bWaste === 0) add(F.idSetsuyakuSagyou);
  const groundworkActualCost = bTP ? 0 : bWaste > 0 ? 10 : 20;
  if (durabilityRemaining >= groundworkActualCost) add(F.idGroundwork);
  add(F.idSeimitsu);
  if (bCSH > 0) add(F.idTokkan);

  add(F.idKakou);
  if (prevId === F.idKakou) add(F.idChuukyuu);
  if (prevId === F.idChuukyuu || prevId === F.idKeika) add(F.idJoukyuu);
  if (bWaste === 0) add(F.idSetsuyakuKakou);
  if (dfsRelax) {
    const prepCost = bTP ? 0 : bWaste > 0 ? 10 : 20;
    if (durabilityRemaining >= prepCost) add(F.idGroundworkKakou);
  } else if (durabilityRemaining >= 20 || bTP) {
    add(F.idGroundworkKakou);
  }
  if (dfsRelax && prevId !== F.idChuukyuu) add(F.idKeika);
  if (prevId === F.idKakou) add(F.idSenshin);
  if (inner >= 10) add(F.idKamiwaza);
  if (inner >= 5) add(F.idByregot);
  if (bCSH > 0) {
    if (bExp) add(F.idDaring);
    else add(F.idHasty);
  }

  return n;
}

/** Full-flat twin of dfsImproveTarget: identical traversal order,
 *  dominance cache, bound pre-checks and budget accounting to the
 *  object version, but every reader (candidateActions / sepLbRem /
 *  dfsDomKey / dominance scalars) reads the arena slot directly.
 *  The only remaining view use is buildStateChainFromArena, which
 *  runs once per found solution. */
function dfsImproveTargetFull(
  ctx: Context,
  target: number,
  nodeBudget: number,
  cancelled?: () => boolean,
  onProgress?: (expanded: number) => void,
  useExemption = false,
): DfsImproveOutcome {
  const T = buildSepTables();
  if (useExemption) ensureSepExemptionTables(T);
  const F = flatSkillsFor(ctx);
  const A = new Float64Array((target + 2) * FS_STRIDE);
  A[O_SKILL] = -1;
  const cache = new Map<number, [number, number, number, number, number][]>();
  // One candidate buffer per depth: the recursion descends while the
  // parent frame is still iterating its own candidate list, so a
  // single shared buffer would be overwritten by child frames (this
  // exact bug corrupted traversal order in the first r19 build).
  const candBufs: Int32Array[] = [];
  for (let d = 0; d <= target + 1; d++) candBufs.push(new Int32Array(64));
  let expanded = 0, aborted = false;
  let foundDepth = -1;
  const search = (depth: number, lbIn?: number): boolean => {
    if (aborted || foundDepth >= 0) return true;
    expanded++;
    if ((expanded & 0x3fff) === 0) {
      onProgress?.(expanded);
      if (expanded > nodeBudget || cancelled?.()) { aborted = true; return true; }
    }
    if (depth + (lbIn !== undefined ? lbIn : sepLbRemFlat(ctx, T, F, A, depth, useExemption)) > target) return false;
    const o = depth * FS_STRIDE;
    const prog = A[o + O_PROG] as number;
    const qual = A[o + O_QUAL] as number;
    const cpT = A[o + O_CP] as number;
    const cum = A[o + O_CUM] as number;
    const key = dfsDomKeyFlat(F, A, depth);
    const arr = cache.get(key);
    if (arr) {
      for (const e of arr) {
        if (e[4] <= depth && e[0] >= prog && e[1] >= qual && e[2] <= cpT && e[3] <= cum) return false;
      }
      for (let j = arr.length - 1; j >= 0; j--) {
        const e = arr[j] as [number, number, number, number, number];
        if (e[4] >= depth && prog >= e[0] && qual >= e[1] && cpT <= e[2] && cum <= e[3]) arr.splice(j, 1);
      }
      arr.push([prog, qual, cpT, cum, depth]);
    } else {
      cache.set(key, [[prog, qual, cpT, cum, depth]]);
    }
    if (depth >= target) return false;
    const candBuf = candBufs[depth] as Int32Array;
    const nCand = candidateActionsFlat(ctx, F, A, depth, true, candBuf);
    for (let ci = 0; ci < nCand; ci++) {
      const id = candBuf[ci] as number;
      if (!transitionFlat(ctx, F, A, depth, id)) continue;
      const co = (depth + 1) * FS_STRIDE;
      if ((A[co + O_PROG] as number) >= ctx.params.requiredProgress && (A[co + O_QUAL] as number) >= ctx.neededQualityGain) {
        foundDepth = depth + 1;
        return true;
      }
      const clb = sepLbRemFlat(ctx, T, F, A, depth + 1, useExemption);
      if (depth + 1 + clb > target) continue;
      if (search(depth + 1, clb)) return true;
      if (aborted) return true;
    }
    return false;
  };
  search(0);
  if (expanded > nodeBudget) aborted = true;
  const found = foundDepth >= 0 ? buildStateChainFromArena(A, F, foundDepth) : null;
  return { found, expanded, exhausted: !found && !aborted, aborted };
}

interface DfsImproveOutcome { found: State | null; expanded: number; exhausted: boolean; aborted: boolean }
/** One target-limited DFS (prototype dfsTarget port): children in
 *  candidate-generation order, separated-DP bound pruning (at node
 *  entry and pre-checked at child generation), signature dominance
 *  cache. Budget counts expanded (visited) nodes. */
function dfsImproveTarget(ctx: Context, target: number, nodeBudget: number, cancelled?: () => boolean, onProgress?: (expanded: number) => void, useExemption = false): DfsImproveOutcome {
  // Stage-1 flat path (see the flat-arena section above). The flat
  // layout does not carry State.score; the DFS context always sets
  // skipScore: true, and any other caller keeps the object path.
  if (ctx.skipScore) {
    return dfsImproveTargetFull(ctx, target, nodeBudget, cancelled, onProgress, useExemption);
  }
  const T = buildSepTables();
  if (useExemption) ensureSepExemptionTables(T);
  const root: State = {
    parent: null, skillName: "", depth: 0, cpTotal: 0, progress: 0, quality: 0, inner: 0, cumulative: 0,
    buffs: { ...EMPTY_BUFFS }, turnsPassed: 0, prevSkillName: "", usedTrained: false, usedQuickInno: false,
    usedHeartSoul: false, usedCosmic: false, timeSeconds: 0, score: 0,
  };
  const cache = new Map<number, [number, number, number, number, number][]>();
  let expanded = 0, aborted = false;
  let found: State | null = null;
  // Round 9: the child's sepLbRem is computed once at generation
  // (for the pre-check) and passed down, instead of being recomputed
  // at node entry.
  const search = (s: State, depth: number, lbIn?: number): boolean => {
    if (aborted || found) return true;
    expanded++;
    if ((expanded & 0x3fff) === 0) {
      onProgress?.(expanded);
      if (expanded > nodeBudget || cancelled?.()) { aborted = true; return true; }
    }
    if (depth + (lbIn !== undefined ? lbIn : sepLbRem(ctx, T, s, useExemption)) > target) return false;
    const key = dfsDomKey(s);
    const arr = cache.get(key);
    if (arr) {
      for (const e of arr) {
        if (e[4] <= depth && e[0] >= s.progress && e[1] >= s.quality && e[2] <= s.cpTotal && e[3] <= s.cumulative) return false;
      }
      for (let j = arr.length - 1; j >= 0; j--) {
        const e = arr[j] as [number, number, number, number, number];
        if (e[4] >= depth && s.progress >= e[0] && s.quality >= e[1] && s.cpTotal <= e[2] && s.cumulative <= e[3]) arr.splice(j, 1);
      }
      arr.push([s.progress, s.quality, s.cpTotal, s.cumulative, depth]);
    } else {
      cache.set(key, [[s.progress, s.quality, s.cpTotal, s.cumulative, depth]]);
    }
    if (depth >= target) return false;
    for (const name of candidateActions(ctx, s, true)) {
      const ns = transition(ctx, s, name);
      if (!ns) continue;
      if (ns.progress >= ctx.params.requiredProgress && ns.quality >= ctx.neededQualityGain) { found = ns; return true; }
      const clb = sepLbRem(ctx, T, ns, useExemption);
      if (depth + 1 + clb > target) continue;
      if (search(ns, depth + 1, clb)) return true;
      if (aborted) return true;
    }
    return false;
  };
  search(root, 0);
  if (expanded > nodeBudget) aborted = true;
  return { found, expanded, exhausted: !found && !aborted, aborted };
}

// --- 最良優先 (Weighted A*) 改善パス (2026-12-21, ラウンド3) ---
// DFS改善パスが予算打ち切りで終わった場合にのみ続けて走る、
// 重み付き最良優先探索 (f = g + W * sepLbRem, W=3)。分離DP下限を
// ヒューリスティクスとし、署名支配キャッシュを併用する。重み付きの
// ため枯渇しても認証にはならない (認証は DFS / 保証モードの担当) が、
// 「現行解より1手短い解の発見」では DFS が到達できなかったケースに
// 秒級・DFSの数十分の一の展開数で到達した実測がある
// (round3-cycles.md: チェンソー2件)。ヒープ肥大によるメモリ爆発を
// 防ぐためヒープ長にも上限を設ける。
export const WASTAR_WEIGHT = 3;
export const WASTAR_NODE_BUDGET = 1_000_000;
export const WASTAR_HEAP_CAP = 2_000_000;
interface WaNode { s: State; g: number; f: number; lb: number }
function wastarImproveTarget(ctx: Context, target: number, nodeBudget: number, cancelled?: () => boolean, onProgress?: (expanded: number) => void): DfsImproveOutcome {
  const T = buildSepTables();
  const root: State = {
    parent: null, skillName: "", depth: 0, cpTotal: 0, progress: 0, quality: 0, inner: 0, cumulative: 0,
    buffs: { ...EMPTY_BUFFS }, turnsPassed: 0, prevSkillName: "", usedTrained: false, usedQuickInno: false,
    usedHeartSoul: false, usedCosmic: false, timeSeconds: 0, score: 0,
  };
  const heap: WaNode[] = [];
  const less = (a: WaNode, b: WaNode) => a.f < b.f || (a.f === b.f && a.g > b.g);
  const push = (n: WaNode) => {
    heap.push(n);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (!less(heap[i] as WaNode, heap[p] as WaNode)) break; const t = heap[i] as WaNode; heap[i] = heap[p] as WaNode; heap[p] = t; i = p; }
  };
  const pop = (): WaNode => {
    const top = heap[0] as WaNode;
    const last = heap.pop() as WaNode;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && less(heap[l] as WaNode, heap[m] as WaNode)) m = l; if (r < heap.length && less(heap[r] as WaNode, heap[m] as WaNode)) m = r; if (m === i) break; const t = heap[i] as WaNode; heap[i] = heap[m] as WaNode; heap[m] = t; i = m; }
    }
    return top;
  };
  const cache = new Map<number, [number, number, number, number, number][]>();
  let expanded = 0, aborted = false;
  let found: State | null = null;
  const rootLb = sepLbRem(ctx, T, root);
  if (rootLb <= target) push({ s: root, g: 0, f: WASTAR_WEIGHT * rootLb, lb: rootLb });
  while (heap.length && !found) {
    const node = pop();
    expanded++;
    if ((expanded & 0x3fff) === 0) {
      onProgress?.(expanded);
      if (expanded > nodeBudget || heap.length > WASTAR_HEAP_CAP || cancelled?.()) { aborted = true; break; }
    }
    const s = node.s, depth = node.g;
    if (depth + node.lb > target) continue;
    const key = dfsDomKey(s);
    const arr = cache.get(key);
    if (arr) {
      let dominated = false;
      for (const e of arr) {
        if (e[4] <= depth && e[0] >= s.progress && e[1] >= s.quality && e[2] <= s.cpTotal && e[3] <= s.cumulative) { dominated = true; break; }
      }
      if (dominated) continue;
      for (let j = arr.length - 1; j >= 0; j--) {
        const e = arr[j] as [number, number, number, number, number];
        if (e[4] >= depth && s.progress >= e[0] && s.quality >= e[1] && s.cpTotal <= e[2] && s.cumulative <= e[3]) arr.splice(j, 1);
      }
      arr.push([s.progress, s.quality, s.cpTotal, s.cumulative, depth]);
    } else {
      cache.set(key, [[s.progress, s.quality, s.cpTotal, s.cumulative, depth]]);
    }
    if (depth >= target) continue;
    for (const name of candidateActions(ctx, s, true)) {
      const ns = transition(ctx, s, name);
      if (!ns) continue;
      if (ns.progress >= ctx.params.requiredProgress && ns.quality >= ctx.neededQualityGain) { found = ns; break; }
      const clb = sepLbRem(ctx, T, ns);
      if (depth + 1 + clb > target) continue;
      push({ s: ns, g: depth + 1, f: depth + 1 + WASTAR_WEIGHT * clb, lb: clb });
    }
  }
  if (expanded > nodeBudget) aborted = true;
  return { found, expanded, exhausted: !found && !aborted, aborted };
}

// 共用DFS改善パス (v2.0): joint DFS improvement over the shared state space.
// Lower bound for a shared state: the separated-DP remaining-steps LB
// computed per uncompleted recipe (with that recipe's own durability /
// progress / quality units but the shared CP pool and shared cumulative
// durability consumption), maximised over recipes. A shared sequence
// must satisfy every recipe, so its remaining length is at least each
// per-recipe LB; the max is admissible for the joint problem.
function buildSharedLbCtx(ctx: SharedContext, r: SharedRecipeCtx): Context {
  return {
    params: {
      cp: ctx.stats.cp, craftsmanship: ctx.stats.craftsmanship,
      control: ctx.stats.control, durabilityMax: r.input.durabilityMax,
      requiredProgress: r.input.requiredProgress,
      requiredQuality: r.input.requiredQuality,
      cosmicSteadyHandAllowed: ctx.options.allowCosmicSteadyHand,
    },
    progressUnit: r.progressUnit, qualityUnit: r.qualityUnit,
    neededQualityGain: r.neededQualityGain, byName: ctx.byName,
    options: {
      objective: "steps", allowMeister: ctx.options.allowMeister,
      allowCosmicSteadyHand: ctx.options.allowCosmicSteadyHand,
      maxSteps: ctx.options.maxSteps, initialQuality: r.input.initialQuality,
    },
  };
}
function sharedSepLb(ctx: SharedContext, T: SepTables, s: SharedState, lbCtxs?: Context[]): number {
  let lb = 0;
  // Round 10: with per-recipe contexts precomputed by the caller, one
  // shim object is reused across recipes (sepLbRem reads it
  // synchronously and retains nothing).
  const shim: State | null = lbCtxs
    ? {
        parent: null, skillName: "", depth: s.depth, cpTotal: s.cpTotal,
        progress: 0, quality: 0,
        inner: s.inner, cumulative: s.cumulative, buffs: s.buffs,
        turnsPassed: s.turnsPassed, prevSkillName: s.prevSkillName,
        usedTrained: s.usedTrained, usedQuickInno: s.usedQuickInno,
        usedHeartSoul: s.usedHeartSoul, usedCosmic: s.usedCosmic,
        timeSeconds: s.timeSeconds, score: 0,
      }
    : null;
  ctx.recipes.forEach((r, i) => {
    if ((s.completedAt[i] ?? 0) > 0) return;
    if (lbCtxs && shim) {
      shim.progress = s.progress[i] ?? 0;
      shim.quality = s.quality[i] ?? 0;
      const v = sepLbRem(lbCtxs[i] as Context, T, shim);
      if (v > lb) lb = v;
      return;
    }
    const shim1: State = {
      parent: null, skillName: "", depth: s.depth, cpTotal: s.cpTotal,
      progress: s.progress[i] ?? 0, quality: s.quality[i] ?? 0,
      inner: s.inner, cumulative: s.cumulative, buffs: s.buffs,
      turnsPassed: s.turnsPassed, prevSkillName: s.prevSkillName,
      usedTrained: s.usedTrained, usedQuickInno: s.usedQuickInno,
      usedHeartSoul: s.usedHeartSoul, usedCosmic: s.usedCosmic,
      timeSeconds: s.timeSeconds, score: 0,
    };
    const v = sepLbRem(buildSharedLbCtx(ctx, r), T, shim1);
    if (v > lb) lb = v;
  });
  return lb;
}
function sharedDfsDomKey(s: SharedState): string {
  return `${dfsDomKey(s as unknown as State)}|${s.completedAt.join(",")}`;
}
interface SharedDfsOutcome { found: SharedState | null; expanded: number; exhausted: boolean; aborted: boolean }
/** Target-limited DFS over the joint (shared) state space: find any
 *  sequence of exactly <= target steps completing every recipe.
 *  Candidates are sharedCandidateActions plus 経過観察 (mirroring the
 *  single-recipe DFS relaxations; the shared candidate filter excludes
 *  it). Dominance cache keyed by buff/combo signature + completion
 *  pattern, comparing progress/quality vectors componentwise. */
function sharedDfsImproveTarget(
  ctx: SharedContext, target: number, nodeBudget: number, cancelled?: () => boolean,
  onProgress?: (expanded: number) => void,
): SharedDfsOutcome {
  const T = buildSepTables();
  const root: SharedState = {
    parent: null, skillName: "", depth: 0, cpTotal: 0,
    progress: ctx.recipes.map(() => 0), quality: ctx.recipes.map(() => 0),
    completedAt: ctx.recipes.map(() => 0),
    inner: 0, cumulative: 0, buffs: { ...EMPTY_BUFFS }, turnsPassed: 0,
    prevSkillName: "", usedTrained: false, usedQuickInno: false,
    usedHeartSoul: false, usedCosmic: false, timeSeconds: 0, score: 0,
  };
  const cache = new Map<string, { p: number[]; q: number[]; cp: number; cum: number; depth: number }[]>();
  let expanded = 0, aborted = false;
  let found: SharedState | null = null;
  // Round 10: the per-recipe LB contexts are state-independent, so
  // they are built once here instead of on every sharedSepLb call;
  // the child's LB (computed for the pre-check below) is passed down
  // so the node entry does not compute it a second time.
  const lbCtxs = ctx.recipes.map((r) => buildSharedLbCtx(ctx, r));
  const lbOf = (st: SharedState) => sharedSepLb(ctx, T, st, lbCtxs);
  const search = (s: SharedState, depth: number, lbIn?: number): boolean => {
    if (aborted || found) return true;
    expanded++;
    if ((expanded & 0x3fff) === 0) {
      onProgress?.(expanded);
      if (expanded > nodeBudget || cancelled?.()) { aborted = true; return true; }
    }
    if (depth + (lbIn !== undefined ? lbIn : lbOf(s)) > target) return false;
    const key = sharedDfsDomKey(s);
    const arr = cache.get(key);
    if (arr) {
      for (const e of arr) {
        if (e.depth <= depth && e.cp <= s.cpTotal && e.cum <= s.cumulative &&
          e.p.every((v, i) => v >= (s.progress[i] ?? 0)) &&
          e.q.every((v, i) => v >= (s.quality[i] ?? 0))) return false;
      }
      for (let j = arr.length - 1; j >= 0; j--) {
        const e = arr[j] as { p: number[]; q: number[]; cp: number; cum: number; depth: number };
        if (e.depth >= depth && s.cpTotal <= e.cp && s.cumulative <= e.cum &&
          s.progress.every((v, i) => v >= (e.p[i] ?? 0)) &&
          s.quality.every((v, i) => v >= (e.q[i] ?? 0))) arr.splice(j, 1);
      }
      arr.push({ p: [...s.progress], q: [...s.quality], cp: s.cpTotal, cum: s.cumulative, depth });
    } else {
      cache.set(key, [{ p: [...s.progress], q: [...s.quality], cp: s.cpTotal, cum: s.cumulative, depth }]);
    }
    if (depth >= target) return false;
    const acts = sharedCandidateActions(ctx, s);
    if (s.prevSkillName !== "中級加工" && ctx.byName.has("経過観察") && !acts.includes("経過観察")) {
      acts.push("経過観察");
    }
    for (const name of acts) {
      const ns = sharedTransition(ctx, s, name);
      if (!ns) continue;
      if (sharedIsSolution(ctx, ns)) { found = ns; return true; }
      const clb = lbOf(ns);
      if (depth + 1 + clb > target) continue;
      if (search(ns, depth + 1, clb)) return true;
      if (aborted) return true;
    }
    return false;
  };
  search(root, 0);
  if (expanded > nodeBudget) aborted = true;
  return { found, expanded, exhausted: !found && !aborted, aborted };
}

function score(ctx: Context, s: State): number {
  // Estimated total cost to finish from this state (lower is better,
  // negated). Ranking by progress/quality ratios alone prunes the
  // パーフェクトメンド reset path and rewards CP-inefficient gains;
  // instead estimate the CP still needed for the remaining progress and
  // quality (rates include buff/restore costs amortized, calibrated
  // against typical rotations), credit remaining durability / Inner
  // Quiet / active buffs at their CP-equivalent value, and add the
  // objective's step/time penalty. A mend therefore scores about the
  // same before and after (CP spent ~= durability value regained), and
  // an inefficient action scores worse than an efficient one.
  const { params, neededQualityGain, options } = ctx;
  const qualityObjective = options.objective === "quality";
  const progressRemaining = Math.max(0, params.requiredProgress - s.progress);
  const qualityRemaining = Math.max(0, neededQualityGain - s.quality);

  // For 品質の余裕最大 the quality term is signed: surplus quality past
  // the target is credited at the same rate, so the score estimates
  // (CP spent - quality bought) and paths that convert CP / durability
  // into extra quality stay in the beam instead of looking like waste.
  const qualityCp =
    ctx.qualityUnit > 0
      ? (qualityObjective
          ? neededQualityGain - s.quality
          : qualityRemaining) /
        (ctx.qualityUnit * 0.09)
      : 0;
  const progressCp =
ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 0.15) : 0;

  // Remaining durability is worth roughly what buying it back costs
  // (パーフェクトメンド / マスターズメンド), capped at the durability
  // the remaining work can actually use.
  // For 品質の余裕最大 there is no fixed quality remainder: durability
  // is usable as long as CP remains to spend on touches (roughly 0.35
  // durability per CP across the touch / buff / mend mix), so cap the
  // durability value by that instead of by the target remainder.
  const durabilityNeeded = qualityObjective
    ? Math.max(0, params.cp - s.cpTotal) * 0.35 +
      (ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 0.5) : 0)
    : (ctx.qualityUnit > 0 ? qualityRemaining / (ctx.qualityUnit * 0.45) : 0) +
      (ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 0.5) : 0);
  const durabilityValue =
Math.min(params.durabilityMax - s.cumulative, durabilityNeeded) * 1.4;

  // Inner Quiet's future value, priced as the Byregot finisher it
  // enables rather than a flat per-stack credit (the old inner*5, max
  // 60, systematically undervalued stacking paths: their quality is
  // still low precisely because the payoff is concentrated in the
  // final ビエルゴの祝福, so they were pruned before firing it).
  // A Byregot at Inner I has base efficiency (100 + 20I), scaled by
  // the Inner multiplier (1 + 0.1I) and, in the usual finisher setup,
  // by グレートストライド + イノベーション amplification (x2.5).
  // Priced at the same rate as qualityCp (efficiency 100 of quality
  // ~= 100/9 CP), minus an amplified plain touch (efficiency 250)
  // as the no-Inner baseline, and discounted by 0.75 because the
  // qualityCp rate already assumes some Inner accumulation in a
  // typical rotation and the amplification buffs still have to be
  // paid for. Capped at the value of the quality actually remaining,
  // so surplus Inner near the target is not over-credited. This is
  // convex in I (Inner 5 ~= 42, 7 ~= 64, 10 ~= 104, vs 25/35/60
  // before), matching the quadratic growth of Byregot efficiency.
  const byregotEff = (100 + s.inner * 20) * (1 + s.inner * 0.1);
  // The finisher valuation is not capped by the remaining quality for
  // 品質の余裕最大: Inner still converts into surplus quality past the
  // target, so capping it there would prune stacking paths exactly
  // where this objective wants them kept.
  const innerValue =
    options.linearInner === true && !qualityObjective
      ? linearInnerValue(s.inner, qualityRemaining > 0)
      : s.inner <= 0 || (qualityRemaining <= 0 && !qualityObjective)
        ? 0
        : qualityObjective
          ? ((byregotEff * 2.5 - 250) / 9) * 0.75
          : Math.min(qualityCp, ((byregotEff * 2.5 - 250) / 9) * 0.75);

  const b = s.buffs;
  let buffValue = 0;
  if (b.muscle > 0) buffValue += 20;
  if (b.veneration > 0) buffValue += 12 + 2 * b.veneration;
  // Quality buffs are worth more the more Inner is stacked (they
  // amplify efficiency that is already scaled by (1 + 0.1 * Inner),
  // and グレートストライド in front of a high-Inner Byregot doubles
  // the finisher), and worth nothing once the quality target is met.
  // The innerValue above already assumes the amplification will be
  // set up, so these credits stay modest: they mainly reward having
  // the setup already paid for and in place.
  if (b.innovation > 0 && (qualityRemaining > 0 || qualityObjective)) {
    buffValue += (10 + 3 * b.innovation) * (1 + 0.05 * s.inner);
  }
  if (b.greatStrides > 0 && (qualityRemaining > 0 || qualityObjective)) {
    buffValue += 18 + 2 * s.inner;
  }
  if (b.manipulation > 0) buffValue += 6 + 4 * b.manipulation;
  if (b.wasteNot > 0) buffValue += 8 + 3 * Math.min(b.wasteNot, 8);
  if (b.trainedPerfection) buffValue += 15;
  if (b.heartAndSoul) buffValue += 10;
  if (b.finalAppraisal > 0) buffValue += 5;
  // Guaranteed-success turns are worth roughly the CP 突貫作業 /
  // ヘイスティ chain saves over ordinary actions; without this credit the
  // コスモステディハンド turn itself (no progress/quality) is pruned
  // before it can be exploited.
  if (b.cosmicSteadyHand > 0) buffValue += 10 + 6 * b.cosmicSteadyHand;
  if (b.expedience) buffValue += 8;

  const estimatedRemainingSteps =
    (ctx.qualityUnit > 0 ? qualityRemaining / (ctx.qualityUnit * 3.2) : 0) +
    (ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 3.5) : 0) +
    (qualityRemaining > 0 && progressRemaining > 0 ? 4 : 1);
  // 品質の余裕最大: steps only break ties, so the weight stays small;
  // a larger one would trade real quality for fewer steps.
  const aggressive = options.aggressiveSteps === true && !qualityObjective;
  const stepWeight = qualityObjective ? 1 : aggressive ? 12 : 4;
  const creditScale = aggressive ? 3 : 1;
  const timePenalty = options.objective === "time" ? s.timeSeconds * 2 : 0;

  let estimatedTotal =
    s.cpTotal +
    qualityCp +
    progressCp -
    creditScale * (durabilityValue + innerValue + buffValue) +
    stepWeight * (s.depth + estimatedRemainingSteps) +
    timePenalty;
  // Bound penalty: if even the optimistic DP upper
  // bound cannot cover the remaining quality/progress within the
  // estimated remaining steps, penalize the shortfall.
  if ((options.boundWeight ?? 0) > 0 && !qualityObjective) {
    const h = Math.max(1, Math.min(40, options.targetDepth ? options.targetDepth - s.depth : Math.round(estimatedRemainingSteps)));
    const qualRemEff = ctx.qualityUnit > 0 ? (qualityRemaining / ctx.qualityUnit) * 100 : 0;
    const progRemEff = ctx.progressUnit > 0 ? (progressRemaining / ctx.progressUnit) * 100 : 0;
    const qualShort = Math.max(0, qualRemEff - qualityUpperBoundEff(ctx, s, h));
    const progShort = Math.max(0, progRemEff - progressUpperBoundEff(ctx, s, h));
    estimatedTotal += (options.boundWeight as number) * (qualShort / 9 + progShort / 15);
  }
  return -estimatedTotal;
}

function signature(s: State): string {
  const b = s.buffs;
  const prev =
    s.prevSkillName === "加工" ||
    s.prevSkillName === "中級加工" ||
    s.prevSkillName === "経過観察"
      ? s.prevSkillName
      : "";
  return [
    s.progress,
    s.quality,
    s.inner,
    s.cumulative,
    b.muscle,
    b.veneration,
    b.innovation,
    b.greatStrides,
    b.manipulation,
    b.wasteNot,
    b.trainedPerfection ? 1 : 0,
    b.heartAndSoul ? 1 : 0,
    b.finalAppraisal,
    s.turnsPassed > 0 ? 1 : 0,
    prev,
    s.usedTrained ? 1 : 0,
    s.usedQuickInno ? 1 : 0,
    s.usedHeartSoul ? 1 : 0,
    b.cosmicSteadyHand,
    b.expedience ? 1 : 0,
    s.usedCosmic ? 1 : 0,
  ].join(",");
}

function bucketKey(ctx: Context, s: State): string {
  // Coarse buckets on purpose: with fine buckets the number of buckets
  // exceeds the beam width and selection degenerates to top-by-score,
  // losing the progress/quality trade-off frontier. Coarse buckets
  // (10x10 progress/quality, Inner band, cumulative band) keep a few
  // states from every region of the trade-off.
  const pBucket = Math.min(
    9,
    Math.floor(Math.min(1, s.progress / ctx.params.requiredProgress) * 10),
  );
  const qBucket =
    ctx.neededQualityGain <= 0
      ? 9
      : Math.min(
          9,
          Math.floor(Math.min(1, s.quality / ctx.neededQualityGain) * 10),
        );
  const innerBand = s.inner >= 10 ? 4 : s.inner >= 8 ? 3 : s.inner >= 5 ? 2 : s.inner >= 1 ? 1 : 0;
  const cumBucket = Math.min(3, Math.floor(s.cumulative / 20));
  return `${pBucket}|${qBucket}|${innerBand}|${cumBucket}`;
}

function reconstruct(s: State): string[] {
  const steps: string[] = [];
  let cur: State | null = s;
  while (cur && cur.skillName !== "") {
    steps.push(cur.skillName);
    cur = cur.parent;
  }
  return steps.reverse();
}

function betterSolution(
  objective: SearchObjective,
  a: State,
  b: State | null,
): boolean {
  if (!b) return true;
  // Lexicographic objective with deterministic final tie-breaks:
  // quality -> steps -> CP -> time; steps -> CP -> time;
  // time -> steps -> CP.
  if (objective === "quality") {
    return (
      a.quality > b.quality ||
      (a.quality === b.quality &&
        (a.depth < b.depth ||
          (a.depth === b.depth &&
            (a.cpTotal < b.cpTotal ||
              (a.cpTotal === b.cpTotal &&
                a.timeSeconds < b.timeSeconds)))))
    );
  }
  if (objective === "steps") {
    return (
      a.depth < b.depth ||
      (a.depth === b.depth &&
        (a.cpTotal < b.cpTotal ||
          (a.cpTotal === b.cpTotal && a.timeSeconds < b.timeSeconds)))
    );
  }
  return (
    a.timeSeconds < b.timeSeconds ||
    (a.timeSeconds === b.timeSeconds &&
      (a.depth < b.depth ||
        (a.depth === b.depth && a.cpTotal < b.cpTotal)))
  );
}

export async function searchMacro(
  params: MacroParams,
  difficulty: DifficultyDef,
  skills: SkillDef[],
  options: SearchOptions,
  onProgress?: (info: SearchRunProgress) => void,
  cancelled?: () => boolean,
  onInterimResult?: (result: SearchResult) => void,
): Promise<SearchResult> {
  const started = performance.now();
  // The passes are independent core searches, so they run in
  // parallel through the worker pool (sequentially when no worker is
  // available): normal + deep （深掘りモード keeps the better of the
  // two, since the wider beam alone is not a superset of the normal
  // beam and could return a worse solution), plus, for 手数最小,
  // the aggressive pass (CP priced cheap relative to steps and
  // setup credits), the linear pass (flat Inner Quiet credit), and
  // passes; the best of all of them wins, so this
  // never returns a worse macro than the standard scoring alone.
  // The aggressive pass used to be capped at the standard pass's
  // step count; uncapped it explores the same depths up to any
  // solution it finds (手数最小 stops at the first solution depth),
  // so an adopted aggressive result is identical, and a longer one
  // is discarded by the merge either way.
  const labelPrefix = options.progressLabel
    ? `${options.progressLabel}：`
    : "";
  const pass = (
    label: string,
    passOptions: SearchOptions,
  ): SearchTask => ({
    kind: "macroCore",
    label: `${labelPrefix}${label}`,
    params,
    difficulty,
    skills,
    options: {
      boundWeight: options.objective === "steps" ? 1 : undefined,
      ...passOptions,
    },
  });
  // Extra evaluation passes exist for 手数最小 only, and only at the
  // top level (a core pass never spawns its own passes).
  const extraPasses =
    options.objective === "steps" &&
    !options.aggressiveSteps &&
    !options.linearInner;
  const tasks: SearchTask[] = [
    pass("通常評価", {
      ...options,
      deepSearch: false,
      linearInner: false,
    }),
  ];
  // For 手数最小 the deep pass is replaced by the target-depth
  // passes below (benchmarked 2026-12-20: mean gap 0.65 at ~1/3 the
  // explored count of deep). Deep remains for 品質の余裕最大 /
  // 実行時間最小 and the shared search.
  const deepIndex =
    options.deepSearch && options.objective !== "steps" ? tasks.length : -1;
  if (deepIndex >= 0) {
    tasks.push(
      pass("深掘りモード", {
        ...options,
        linearInner: false,
      }),
    );
  }
  const aggressiveIndex =
    extraPasses && options.aggressiveSearch !== false ? tasks.length : -1;
  if (aggressiveIndex >= 0) {
    tasks.push(
      pass("積極評価", {
        ...options,
        deepSearch: false,
        aggressiveSteps: true,
        linearInner: false,
      }),
    );
  }
  // Linear pass: follows the 積極評価 toggle (turning it off is the
  // lightening switch for extra evaluation passes).
  const linearIndex = aggressiveIndex >= 0 ? tasks.length : -1;
  if (linearIndex >= 0) {
    tasks.push(
      pass("線形評価", {
        ...options,
        deepSearch: false,
        linearInner: true,
      }),
    );
  }
  let workers = 1;
  let detail: string | undefined;
  // Last completion counts reported by a worker-pool phase, reused
  // by the local improvement-phase progress below so the summary
  // line does not reset when the phase changes.
  let lastCompleted = 0;
  let lastTotal = tasks.length;
  // Anytime provisional result: report the best finished pass so far
  // while slower passes are still running. The final
  // adoption below is unchanged, so this never worsens the result.
  let interimBest: SearchResult | null = null;
  const isBetterInterim = (candidate: SearchResult): boolean => {
    if (!candidate.found) return false;
    if (!interimBest || !interimBest.found) return true;
    if (options.objective === "quality") {
      return (
        candidate.totalQuality > interimBest.totalQuality ||
        (candidate.totalQuality === interimBest.totalQuality &&
          (candidate.steps.length < interimBest.steps.length ||
            (candidate.steps.length === interimBest.steps.length &&
              candidate.totalCp < interimBest.totalCp)))
      );
    }
    if (options.objective === "time") {
      return (
        candidate.timeSeconds < interimBest.timeSeconds ||
        (candidate.timeSeconds === interimBest.timeSeconds &&
          candidate.totalCp < interimBest.totalCp)
      );
    }
    return (
      candidate.steps.length < interimBest.steps.length ||
      (candidate.steps.length === interimBest.steps.length &&
        candidate.totalCp < interimBest.totalCp)
    );
  };
  const results = await runSearchTasks<SearchResult>(tasks, {
    maxWorkers: options.maxParallelWorkers,
    workerCap: options.parallelBoost ? BOOSTED_WORKER_CAP : undefined,
    cancelled,
    onTaskResult: (_i, result) => {
      const candidate = result as SearchResult;
      if (isBetterInterim(candidate)) {
        interimBest = candidate;
        onInterimResult?.(candidate);
      }
    },
    onProgress: (_i, prog) => {
      detail = `${prog.depth}手目まで／候補${prog.beamSize.toLocaleString()}件`;
    },
    onAggregate: (a) => {
      workers = a.workers;
      lastCompleted = a.completed;
      lastTotal = a.total;
      onProgress?.({
        label: options.progressLabel
          ? `「${options.progressLabel}」を探索中`
          : "自動構築中",
        detail: a.workers > 1 ? undefined : detail,
        completed: a.completed,
        total: a.total,
        workers: a.workers,
        explored: a.explored,
        activeTasks: a.activeTasks,
      });
    },
  });
  const normal = results[0] as SearchResult;
  const deep = deepIndex >= 0 ? (results[deepIndex] as SearchResult) : null;
  let standard = normal;
  if (deep && normal) {
    if (!deep.found) {
      standard = normal;
    } else if (!normal.found) {
      standard = deep;
    } else {
      const deepBetter =
        options.objective === "quality"
          ? deep.totalQuality > normal.totalQuality ||
            (deep.totalQuality === normal.totalQuality &&
              deep.steps.length <= normal.steps.length)
          : options.objective === "time"
            ? deep.timeSeconds < normal.timeSeconds ||
              (deep.timeSeconds === normal.timeSeconds &&
                deep.totalCp <= normal.totalCp)
            : deep.steps.length < normal.steps.length ||
              (deep.steps.length === normal.steps.length &&
                deep.totalCp <= normal.totalCp);
      standard = deepBetter ? deep : normal;
    }
  }
  let adopted: SearchResult | null = standard;
  const consider = (candidate: SearchResult): boolean => {
    if (
      candidate.found &&
      (!adopted ||
        !adopted.found ||
        candidate.steps.length < adopted.steps.length ||
        (candidate.steps.length === adopted.steps.length &&
          candidate.totalCp < adopted.totalCp))
    ) {
      adopted = candidate;
      return true;
    }
    return false;
  };
  if (aggressiveIndex >= 0) {
    consider(results[aggressiveIndex] as SearchResult);
  }
  if (linearIndex >= 0) {
    consider(results[linearIndex] as SearchResult);
  }
  if (!adopted) {
    adopted = results[0] as SearchResult;
  }
  // Progress for the phases after the beam passes (target passes,
  // DFS / WA* improvement, certification). These run outside the
  // worker pool, so without their own reports the display kept the
  // beam phase's final frame — every worker card idle — while they
  // ran, which reads as a hang on heavy recipes. Reports name the
  // phase, its target and the explored count so far; emission is
  // throttled to twice a second (forced at phase boundaries), and
  // the caller yields at those boundaries so the browser can paint
  // the phase card before the next synchronous block starts.
  let exploredBase = results.reduce((sum, r) => sum + r.explored, 0);
  let lastPhaseEmitAt = 0;
  const emitPhaseProgress = (
    phaseName: string,
    phaseDetail: string,
    phaseExplored: number,
    force = false,
  ): void => {
    if (!onProgress) return;
    const now = performance.now();
    if (!force && now - lastPhaseEmitAt < 500) return;
    lastPhaseEmitAt = now;
    onProgress({
      label: options.progressLabel
        ? `「${options.progressLabel}」を探索中`
        : "自動構築中",
      detail: phaseDetail,
      completed: lastCompleted,
      total: lastTotal,
      workers,
      explored: exploredBase + phaseExplored,
      activeTasks: [
        {
          label: `${labelPrefix}${phaseName}`,
          depth: 0,
          beamSize: 0,
          explored: phaseExplored,
          detail: phaseDetail,
        },
      ],
    });
  };
  const yieldForPaint = (): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, 0));
  // Anytime target passes: try to beat the incumbent
  // by one step with bound-horizon scoring and a wider bucket cap.
  let targetExplored = 0;
  if (
    options.objective === "steps" &&
    (options.aggressiveSearch !== false || options.deepSearch) &&
    adopted.found &&
    !options.aggressiveSteps &&
    !options.linearInner
  ) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const targetDepth = adopted.steps.length - 1;
      if (targetDepth < 1) break;
      const variant = (label: string, vo: Partial<SearchOptions>): SearchTask =>
        pass(label, {
          ...options,
          deepSearch: false,
          maxSteps: targetDepth,
          targetDepth,
          boundWeight: 2,
          bucketCapOverride: 10,
          beamWidth: 15000,
          ...vo,
        });
      const allVariants = [
        variant("目標手数・通常", { aggressiveSteps: false, linearInner: false }),
        variant("目標手数・積極", { aggressiveSteps: true, linearInner: false }),
        variant("目標手数・線形", { aggressiveSteps: false, linearInner: true }),
      ];
      const targetTasks = allVariants;
      const targetResults = await runSearchTasks<SearchResult>(targetTasks, {
        maxWorkers: options.maxParallelWorkers,
        workerCap: options.parallelBoost ? BOOSTED_WORKER_CAP : undefined,
        cancelled,
        onProgress: (_i, prog) => {
          detail = `${prog.depth}手目まで／候補${prog.beamSize.toLocaleString()}件`;
        },
        onAggregate: (a) => {
          workers = a.workers;
          lastCompleted = a.completed;
          lastTotal = a.total;
          onProgress?.({
            label: options.progressLabel
              ? `「${options.progressLabel}」を探索中`
              : "自動構築中",
            detail: a.workers > 1 ? undefined : detail,
            completed: a.completed,
            total: a.total,
            workers: a.workers,
            explored: exploredBase + targetExplored + a.explored,
            activeTasks: a.activeTasks,
          });
        },
      });
      targetExplored += targetResults.reduce((sum, r) => sum + r.explored, 0);
      let improved = false;
      for (const r of targetResults) {
        if (consider(r as SearchResult)) improved = true;
      }
      if (!improved) break;
    }
  }
  // DFS改善パス: sequential, in this orchestrator (never in a
  // worker), after the target passes. Iterates target = best-1 up
  // to DFS_IMPROVE_MAX_ITERATIONS times, each with
  // DFS_IMPROVE_NODE_BUDGET expansions; a found sequence is only
  // adopted after simulate() verification (completion at the final
  // step, no failure, CP within limit, quality target met, no
  // usage-condition warnings), and is then passed through the same
  // local improveSolution trim as core results. Budget exhaustion
  // or exhaustion of the space simply keeps the incumbent.
  exploredBase += targetExplored;
  let dfsExplored = 0;
  let certified: boolean | undefined;
  let certifyExplored = 0;
  let certifyBudgetExhausted = false;
  if (
    options.objective === "steps" &&
    options.dfsImprove !== false &&
    (options.aggressiveSearch !== false || options.deepSearch) &&
    adopted.found &&
    !options.aggressiveSteps &&
    !options.linearInner
  ) {
    const dfsCtx: Context = {
      params: {
        cp: params.cp,
        craftsmanship: params.craftsmanship,
        control: params.control,
        durabilityMax: params.durabilityMax ?? 0,
        requiredProgress: params.requiredProgress ?? 0,
        requiredQuality: params.requiredQuality ?? 0,
        cosmicSteadyHandAllowed: options.allowCosmicSteadyHand,
      },
      progressUnit: Math.floor(
        (params.craftsmanship / difficulty.progDiv + 2) * difficulty.progFactor,
      ),
      qualityUnit: Math.floor(
        (35 + params.control / difficulty.qualDiv) * difficulty.qualFactor,
      ),
      neededQualityGain: Math.max(
        0,
        (params.requiredQuality ?? 0) - options.initialQuality,
      ),
      byName: new Map(skills.map((s) => [s.name, s])),
      options: { ...options, boundWeight: undefined },
      skipScore: true,
    };
    const tryAdoptDfs = (found: State): boolean => {
      const seq = reconstruct(found);
      const sim = simulate(
        { ...params, cosmicSteadyHandAllowed: options.allowCosmicSteadyHand },
        difficulty,
        skills,
        seq,
        { skipRequiredDurability: true },
      );
      const valid =
        sim.completeStep === seq.length &&
        sim.failStep === null &&
        sim.totalCp <= params.cp &&
        sim.totalQuality + options.initialQuality >=
          (params.requiredQuality ?? 0) &&
        sim.steps.every((st) => st.warnings.length === 0);
      if (!valid) return false;
      const improved = improveSolution(
        { ...params, cosmicSteadyHandAllowed: options.allowCosmicSteadyHand },
        difficulty,
        skills,
        seq,
        options,
      );
      const cur = adopted as SearchResult;
      if (improved.steps.length >= cur.steps.length) return false;
      adopted = {
        ...cur,
        found: true,
        steps: improved.steps,
        totalCp: improved.totalCp,
        totalProgress: improved.totalProgress,
        totalQuality: improved.totalQuality,
        timeSeconds: improved.timeSeconds,
        closest: null,
      };
      onInterimResult?.(adopted);
      return true;
    };
    for (let iter = 0; iter < DFS_IMPROVE_MAX_ITERATIONS; iter++) {
      if (cancelled?.()) break;
      const target = adopted.steps.length - 1;
      if (target < 1) break;
      const budget = DFS_IMPROVE_BUDGETS[iter] ?? DFS_IMPROVE_NODE_BUDGET;
      const dfsBase = dfsExplored;
      const dfsDetail = (expanded: number): string =>
        `目標${target}手／${(dfsBase + expanded).toLocaleString()}通りを評価（上限${budget.toLocaleString()}通り）`;
      emitPhaseProgress("改善パス", dfsDetail(0), dfsBase, true);
      await yieldForPaint();
      const outcome = dfsImproveTarget(
        dfsCtx,
        target,
        budget,
        cancelled,
        (expanded) =>
          emitPhaseProgress("改善パス", dfsDetail(expanded), dfsBase + expanded),
      );
      dfsExplored += outcome.expanded;
      if (!outcome.found) {
        // ラウンド3: DFS が予算打ち切り (未認証) で終わった場合のみ、
        // 重み付き最良優先 (Weighted A*) で同じ target を試す。
        // 枯渇 (認証済み) の場合は shorter 解が存在しないので試さない。
        if (!outcome.aborted || cancelled?.()) break;
        const waBase = dfsExplored;
        const waDetail = (expanded: number): string =>
          `目標${target}手／${(waBase + expanded).toLocaleString()}通りを評価（上限${WASTAR_NODE_BUDGET.toLocaleString()}通り）`;
        emitPhaseProgress("改善パス（最良優先）", waDetail(0), waBase, true);
        await yieldForPaint();
        const wa = wastarImproveTarget(
          dfsCtx,
          target,
          WASTAR_NODE_BUDGET,
          cancelled,
          (expanded) =>
            emitPhaseProgress(
              "改善パス（最良優先）",
              waDetail(expanded),
              waBase + expanded,
            ),
        );
        dfsExplored += wa.expanded;
        if (!wa.found) break;
        if (!tryAdoptDfs(wa.found)) break;
        continue;
      }
      if (!tryAdoptDfs(outcome.found)) break;
    }
    // 最小手数保証 (opt-in): continue with a much larger budget
    // until a target is exhausted (no shorter sequence exists in
    // this candidate space) or the budget runs out.
    // Total-budget guard (2026-12-22): three nested caps bound the
    // total certification work — per target (CERTIFY_NODE_BUDGET),
    // per searchMacro call across iterations
    // (CERTIFY_TOTAL_NODE_BUDGET), and per 個別構築 run across
    // recipes (options.certifyBudget, set by the caller). Hitting
    // any cap ends certification as 未認証 (never 認証済み), and the
    // run-level cap additionally flags certifyBudgetExhausted so
    // the UI can explain why this recipe was not certified.
    // Certification reads the completion-exemption SEP layers
    // (useExemption), built lazily on first use.
    if (options.certify === true && adopted.found) {
      certified = false;
      let certifyTotal = 0;
      const shared = options.certifyBudget;
      for (let iter = 0; iter < 10; iter++) {
        if (cancelled?.()) break;
        const target = adopted.steps.length - 1;
        if (target < 1) {
          certified = true;
          break;
        }
        const callRemaining = CERTIFY_TOTAL_NODE_BUDGET - certifyTotal;
        const sharedRemaining = shared
          ? shared.limit - shared.used
          : Infinity;
        const iterBudget = Math.min(
          CERTIFY_NODE_BUDGET,
          callRemaining,
          sharedRemaining,
        );
        if (iterBudget <= 0) {
          if (shared && sharedRemaining <= 0) certifyBudgetExhausted = true;
          break;
        }
        const certBase = dfsExplored;
        const certDetail = (expanded: number): string =>
          `目標${target}手／${(certBase + expanded).toLocaleString()}通りを評価（上限${iterBudget.toLocaleString()}通り）`;
        emitPhaseProgress("最小手数保証", certDetail(0), certBase, true);
        await yieldForPaint();
        const outcome = dfsImproveTarget(
          dfsCtx,
          target,
          iterBudget,
          cancelled,
          (expanded) =>
            emitPhaseProgress(
              "最小手数保証",
              certDetail(expanded),
              certBase + expanded,
            ),
          true,
        );
        dfsExplored += outcome.expanded;
        certifyTotal += outcome.expanded;
        certifyExplored += outcome.expanded;
        if (shared) shared.used += outcome.expanded;
        if (outcome.found) {
          if (!tryAdoptDfs(outcome.found)) break;
          continue;
        }
        certified = outcome.exhausted;
        if (
          !certified &&
          shared &&
          shared.limit - shared.used <= 0 &&
          outcome.aborted
        ) {
          certifyBudgetExhausted = true;
        }
        break;
      }
    }
  }
  return {
    ...adopted,
    certified,
    certifyExplored: certifyExplored > 0 ? certifyExplored : undefined,
    certifyBudgetExhausted: certifyBudgetExhausted || undefined,
    explored: results.reduce((sum, r) => sum + r.explored, 0) + targetExplored + dfsExplored,
    elapsedMs: performance.now() - started,
    parallelWorkers: workers,
  };
}



// --- Round 9 (2026-12-21): numeric beam dedup keys ---
// signature() builds a 21-field string per generated candidate; the
// beam dedup only needs an injective key, so the same fields are
// packed into two exact float64 integers (ranges checked per field;
// states outside the packed ranges fall back to the string map).
// Field ranges: progress < 2^15, quality < 2^17, inner < 2^4,
// cumulative < 2^9 (dedup states never completed, so progress stays
// below requiredProgress and quality below the needed gain plus one
// action's overshoot; the fallback covers outliers such as the
// quality objective's large surplus).
function sigKeyA(s: State): number {
  return ((s.progress * 131072 + s.quality) * 16 + s.inner) * 512 + s.cumulative;
}
function sigKeyB(s: State): number {
  const b = s.buffs;
  let k = b.muscle;
  k = k * 8 + b.veneration;
  k = k * 8 + b.innovation;
  k = k * 4 + b.greatStrides;
  k = k * 16 + b.manipulation;
  k = k * 16 + b.wasteNot;
  k = k * 8 + b.finalAppraisal;
  k = k * 4 + b.cosmicSteadyHand;
  k = k * 2 + (b.trainedPerfection ? 1 : 0);
  k = k * 2 + (b.heartAndSoul ? 1 : 0);
  k = k * 2 + (b.expedience ? 1 : 0);
  k = k * 2 + (s.usedTrained ? 1 : 0);
  k = k * 2 + (s.usedQuickInno ? 1 : 0);
  k = k * 2 + (s.usedHeartSoul ? 1 : 0);
  k = k * 2 + (s.usedCosmic ? 1 : 0);
  k = k * 2 + (s.turnsPassed > 0 ? 1 : 0);
  k = k * 4 + (s.prevSkillName === "加工" ? 1 : s.prevSkillName === "中級加工" ? 2 : s.prevSkillName === "経過観察" ? 3 : 0);
  return k;
}
function sigInRange(s: State): boolean {
  return s.progress < 32768 && s.quality < 131072 && s.cumulative < 512;
}

// --- Round 27 (stage 3): flat beam core -------------------------------
// searchMacroCoreFlat is a slot-for-slot mirror of searchMacroCore:
// same generation order, same dedup maps and replacement rules, same
// pool order and stable score sort, same selectBeam inputs. States
// live in three arenas:
//   K  — append-only "kept" arena (FS_STRIDE rows + parallel
//        score/parent/depth arrays). Beam members, best, closest and
//        near-miss states are copied here; parent indices make
//        reconstruct() a chain walk. Never overwritten, so indices
//        stay valid for the whole call.
//   G  — per-generation scratch for main-beam children (row = dedup
//        identity; losing children never consume a row).
//   G2 — same for the CP-headroom side beam.
// Generation sizes are bounded by the beam width (pool <= ~130k rows
// measured on the heavy benchmark cases), so the arenas plateau
// quickly instead of growing without bound like the WA* heap did in
// Round 24.

function boundResourceBucketFlat(ctx: Context, A: Float64Array, o: number): number {
  const cpLeft = Math.max(0, ctx.params.cp - (A[o + O_CP] as number));
  const durLeft = Math.max(0, ctx.params.durabilityMax - (A[o + O_CUM] as number));
  const manipValue = (A[o + O_BMANIP] as number) * 5 * 2.93;
  const wasteValue = Math.min(A[o + O_BWASTE] as number, 8) * 5 * 2.93;
  const R = cpLeft + durLeft * 2.93 + manipValue + wasteValue;
  return Math.min(BOUND_MAXR, Math.floor(R / 10));
}

function qualityUpperBoundEffFlat(ctx: Context, A: Float64Array, o: number, steps: number): number {
  const { qual } = buildBoundTables();
  const R1 = BOUND_MAXR + 1;
  const k = Math.max(0, Math.min(BOUND_MAXK, steps));
  const r = boundResourceBucketFlat(ctx, A, o);
  const idx = (((k * R1 + r) * 11 + Math.min(10, A[o + O_INNER] as number)) * 2 + ((A[o + O_BINNOV] as number) > 0 ? 1 : 0)) * 2 + ((A[o + O_BGS] as number) > 0 ? 1 : 0);
  return qual[idx] as number;
}

function progressUpperBoundEffFlat(ctx: Context, A: Float64Array, o: number, steps: number): number {
  const { prog } = buildBoundTables();
  const R1 = BOUND_MAXR + 1;
  const k = Math.max(0, Math.min(BOUND_MAXK, steps));
  const r = boundResourceBucketFlat(ctx, A, o);
  const idx = ((k * R1 + r) * 2 + ((A[o + O_BVEN] as number) > 0 ? 1 : 0)) * 2 + ((A[o + O_BMUSCLE] as number) > 0 ? 1 : 0);
  return prog[idx] as number;
}

/** Slot-reading twin of score(): identical arithmetic and order. */
function scoreFlat(ctx: Context, A: Float64Array, o: number, depth: number): number {
  const { params, neededQualityGain, options } = ctx;
  const qualityObjective = options.objective === "quality";
  const cpTotal = A[o + O_CP] as number;
  const progress = A[o + O_PROG] as number;
  const quality = A[o + O_QUAL] as number;
  const inner = A[o + O_INNER] as number;
  const cumulative = A[o + O_CUM] as number;
  const timeSeconds = A[o + O_TIME] as number;
  const progressRemaining = Math.max(0, params.requiredProgress - progress);
  const qualityRemaining = Math.max(0, neededQualityGain - quality);

  const qualityCp =
    ctx.qualityUnit > 0
      ? (qualityObjective
          ? neededQualityGain - quality
          : qualityRemaining) /
        (ctx.qualityUnit * 0.09)
      : 0;
  const progressCp =
    ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 0.15) : 0;

  const durabilityNeeded = qualityObjective
    ? Math.max(0, params.cp - cpTotal) * 0.35 +
      (ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 0.5) : 0)
    : (ctx.qualityUnit > 0 ? qualityRemaining / (ctx.qualityUnit * 0.45) : 0) +
      (ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 0.5) : 0);
  const durabilityValue =
    Math.min(params.durabilityMax - cumulative, durabilityNeeded) * 1.4;

  const byregotEff = (100 + inner * 20) * (1 + inner * 0.1);
  const innerValue =
    options.linearInner === true && !qualityObjective
      ? linearInnerValue(inner, qualityRemaining > 0)
      : inner <= 0 || (qualityRemaining <= 0 && !qualityObjective)
        ? 0
        : qualityObjective
          ? ((byregotEff * 2.5 - 250) / 9) * 0.75
          : Math.min(qualityCp, ((byregotEff * 2.5 - 250) / 9) * 0.75);

  let buffValue = 0;
  const bMuscle = A[o + O_BMUSCLE] as number;
  const bVen = A[o + O_BVEN] as number;
  const bInnov = A[o + O_BINNOV] as number;
  const bGS = A[o + O_BGS] as number;
  const bManip = A[o + O_BMANIP] as number;
  const bWaste = A[o + O_BWASTE] as number;
  const bFA = A[o + O_BFA] as number;
  const bCSH = A[o + O_BCSH] as number;
  if (bMuscle > 0) buffValue += 20;
  if (bVen > 0) buffValue += 12 + 2 * bVen;
  if (bInnov > 0 && (qualityRemaining > 0 || qualityObjective)) {
    buffValue += (10 + 3 * bInnov) * (1 + 0.05 * inner);
  }
  if (bGS > 0 && (qualityRemaining > 0 || qualityObjective)) {
    buffValue += 18 + 2 * inner;
  }
  if (bManip > 0) buffValue += 6 + 4 * bManip;
  if (bWaste > 0) buffValue += 8 + 3 * Math.min(bWaste, 8);
  if ((A[o + O_BTP] as number) === 1) buffValue += 15;
  if ((A[o + O_BHS] as number) === 1) buffValue += 10;
  if (bFA > 0) buffValue += 5;
  if (bCSH > 0) buffValue += 10 + 6 * bCSH;
  if ((A[o + O_BEXP] as number) === 1) buffValue += 8;

  const estimatedRemainingSteps =
    (ctx.qualityUnit > 0 ? qualityRemaining / (ctx.qualityUnit * 3.2) : 0) +
    (ctx.progressUnit > 0 ? progressRemaining / (ctx.progressUnit * 3.5) : 0) +
    (qualityRemaining > 0 && progressRemaining > 0 ? 4 : 1);
  const aggressive = options.aggressiveSteps === true && !qualityObjective;
  const stepWeight = qualityObjective ? 1 : aggressive ? 12 : 4;
  const creditScale = aggressive ? 3 : 1;
  const timePenalty = options.objective === "time" ? timeSeconds * 2 : 0;

  let estimatedTotal =
    cpTotal +
    qualityCp +
    progressCp -
    creditScale * (durabilityValue + innerValue + buffValue) +
    stepWeight * (depth + estimatedRemainingSteps) +
    timePenalty;
  if ((options.boundWeight ?? 0) > 0 && !qualityObjective) {
    const h = Math.max(1, Math.min(40, options.targetDepth ? options.targetDepth - depth : Math.round(estimatedRemainingSteps)));
    const qualRemEff = ctx.qualityUnit > 0 ? (qualityRemaining / ctx.qualityUnit) * 100 : 0;
    const progRemEff = ctx.progressUnit > 0 ? (progressRemaining / ctx.progressUnit) * 100 : 0;
    const qualShort = Math.max(0, qualRemEff - qualityUpperBoundEffFlat(ctx, A, o, h));
    const progShort = Math.max(0, progRemEff - progressUpperBoundEffFlat(ctx, A, o, h));
    estimatedTotal += (options.boundWeight as number) * (qualShort / 9 + progShort / 15);
  }
  return -estimatedTotal;
}

function sigKeyAFlat(A: Float64Array, o: number): number {
  return (((A[o + O_PROG] as number) * 131072 + (A[o + O_QUAL] as number)) * 16 + (A[o + O_INNER] as number)) * 512 + (A[o + O_CUM] as number);
}

function sigKeyBFlat(F: FlatSkills, A: Float64Array, o: number): number {
  let k = A[o + O_BMUSCLE] as number;
  k = k * 8 + (A[o + O_BVEN] as number);
  k = k * 8 + (A[o + O_BINNOV] as number);
  k = k * 4 + (A[o + O_BGS] as number);
  k = k * 16 + (A[o + O_BMANIP] as number);
  k = k * 16 + (A[o + O_BWASTE] as number);
  k = k * 8 + (A[o + O_BFA] as number);
  k = k * 4 + (A[o + O_BCSH] as number);
  k = k * 2 + (A[o + O_BTP] as number);
  k = k * 2 + (A[o + O_BHS] as number);
  k = k * 2 + (A[o + O_BEXP] as number);
  k = k * 2 + (A[o + O_UT] as number);
  k = k * 2 + (A[o + O_UQI] as number);
  k = k * 2 + (A[o + O_UHS] as number);
  k = k * 2 + (A[o + O_UC] as number);
  k = k * 2 + ((A[o + O_TURNS] as number) > 0 ? 1 : 0);
  const prevId = A[o + O_SKILL] as number;
  const prevName = prevId >= 0 ? (F.names[prevId] as string) : "";
  k = k * 4 + (prevName === "加工" ? 1 : prevName === "中級加工" ? 2 : prevName === "経過観察" ? 3 : 0);
  return k;
}

function sigInRangeFlat(A: Float64Array, o: number): boolean {
  return (A[o + O_PROG] as number) < 32768 && (A[o + O_QUAL] as number) < 131072 && (A[o + O_CUM] as number) < 512;
}

/** Slot-reading twin of signature(): identical string. */
function signatureFlat(F: FlatSkills, A: Float64Array, o: number): string {
  const prevId = A[o + O_SKILL] as number;
  const prevName = prevId >= 0 ? (F.names[prevId] as string) : "";
  const prev =
    prevName === "加工" || prevName === "中級加工" || prevName === "経過観察"
      ? prevName
      : "";
  return [
    A[o + O_PROG] as number,
    A[o + O_QUAL] as number,
    A[o + O_INNER] as number,
    A[o + O_CUM] as number,
    A[o + O_BMUSCLE] as number,
    A[o + O_BVEN] as number,
    A[o + O_BINNOV] as number,
    A[o + O_BGS] as number,
    A[o + O_BMANIP] as number,
    A[o + O_BWASTE] as number,
    A[o + O_BTP] as number,
    A[o + O_BHS] as number,
    A[o + O_BFA] as number,
    (A[o + O_TURNS] as number) > 0 ? 1 : 0,
    prev,
    A[o + O_UT] as number,
    A[o + O_UQI] as number,
    A[o + O_UHS] as number,
    A[o + O_BCSH] as number,
    A[o + O_BEXP] as number,
    A[o + O_UC] as number,
  ].join(",");
}

/** Slot-reading twin of bucketKey(): identical string. */
function bucketKeyFlat(ctx: Context, A: Float64Array, o: number): string {
  const pBucket = Math.min(
    9,
    Math.floor(Math.min(1, (A[o + O_PROG] as number) / ctx.params.requiredProgress) * 10),
  );
  const qBucket =
    ctx.neededQualityGain <= 0
      ? 9
      : Math.min(
          9,
          Math.floor(Math.min(1, (A[o + O_QUAL] as number) / ctx.neededQualityGain) * 10),
        );
  const inner = A[o + O_INNER] as number;
  const innerBand = inner >= 10 ? 4 : inner >= 8 ? 3 : inner >= 5 ? 2 : inner >= 1 ? 1 : 0;
  const cumBucket = Math.min(3, Math.floor((A[o + O_CUM] as number) / 20));
  return `${pBucket}|${qBucket}|${innerBand}|${cumBucket}`;
}

/** Slot-reading twin of betterSolution(): a is (aA, ao, aDepth),
 *  b is (bA, bo, bDepth). */
function betterSolutionFlat(
  objective: SearchObjective,
  aA: Float64Array, ao: number, aDepth: number,
  bA: Float64Array, bo: number, bDepth: number,
): boolean {
  const aQual = aA[ao + O_QUAL] as number;
  const bQual = bA[bo + O_QUAL] as number;
  const aCp = aA[ao + O_CP] as number;
  const bCp = bA[bo + O_CP] as number;
  const aTime = aA[ao + O_TIME] as number;
  const bTime = bA[bo + O_TIME] as number;
  if (objective === "quality") {
    return (
      aQual > bQual ||
      (aQual === bQual &&
        (aDepth < bDepth ||
          (aDepth === bDepth &&
            (aCp < bCp || (aCp === bCp && aTime < bTime)))))
    );
  }
  if (objective === "steps") {
    return (
      aDepth < bDepth ||
      (aDepth === bDepth &&
        (aCp < bCp || (aCp === bCp && aTime < bTime)))
    );
  }
  return (
    aTime < bTime ||
    (aTime === bTime &&
      (aDepth < bDepth || (aDepth === bDepth && aCp < bCp)))
  );
}

async function searchMacroCoreFlat(
  params: MacroParams,
  difficulty: DifficultyDef,
  skills: SkillDef[],
  options: SearchOptions,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SearchResult> {
  const started = performance.now();
  const durabilityMax = params.durabilityMax ?? 0;
  const requiredProgress = params.requiredProgress ?? 0;
  const requiredQuality = params.requiredQuality ?? 0;
  const ctx: Context = {
    params: {
      cp: params.cp,
      craftsmanship: params.craftsmanship,
      control: params.control,
      durabilityMax,
      requiredProgress,
      requiredQuality,
      cosmicSteadyHandAllowed: options.allowCosmicSteadyHand,
    },
    progressUnit: Math.floor(
      (params.craftsmanship / difficulty.progDiv + 2) * difficulty.progFactor,
    ),
    qualityUnit: Math.floor(
      (35 + params.control / difficulty.qualDiv) * difficulty.qualFactor,
    ),
    neededQualityGain: Math.max(0, requiredQuality - options.initialQuality),
    byName: new Map(skills.map((s) => [s.name, s])),
    options,
  };
  const F = flatSkillsFor(ctx);
  const beamWidth = options.beamWidth ?? 10000;

  // --- arenas ---
  let kCap = 1 << 16;
  let K = new Float64Array(kCap * FS_STRIDE);
  let kScore = new Float64Array(kCap);
  let kParent = new Int32Array(kCap);
  let kDepth = new Int32Array(kCap);
  let kCount = 0;
  const kAppend = (
    srcA: Float64Array, srcOff: number,
    score: number, parent: number, depth: number,
  ): number => {
    if (kCount === kCap) {
      const nCap = kCap * 2;
      const nK = new Float64Array(nCap * FS_STRIDE);
      nK.set(K);
      K = nK;
      const nScore = new Float64Array(nCap);
      nScore.set(kScore);
      kScore = nScore;
      const nParent = new Int32Array(nCap);
      nParent.set(kParent);
      kParent = nParent;
      const nDepth = new Int32Array(nCap);
      nDepth.set(kDepth);
      kDepth = nDepth;
      kCap = nCap;
    }
    const dst = kCount * FS_STRIDE;
    for (let i = 0; i < FS_STRIDE; i++) K[dst + i] = srcA[srcOff + i] as number;
    kScore[kCount] = score;
    kParent[kCount] = parent;
    kDepth[kCount] = depth;
    return kCount++;
  };
  let gCap = 1 << 16;
  let G = new Float64Array(gCap * FS_STRIDE);
  let gScore = new Float64Array(gCap);
  let gParent = new Int32Array(gCap);
  const ensureG = (n: number): void => {
    if (n < gCap) return;
    let nCap = gCap;
    while (n >= nCap) nCap *= 2;
    const nG = new Float64Array(nCap * FS_STRIDE);
    nG.set(G);
    G = nG;
    const nScore = new Float64Array(nCap);
    nScore.set(gScore);
    gScore = nScore;
    const nParent = new Int32Array(nCap);
    nParent.set(gParent);
    gParent = nParent;
    gCap = nCap;
  };
  let g2Cap = 1 << 15;
  let G2 = new Float64Array(g2Cap * FS_STRIDE);
  let g2Score = new Float64Array(g2Cap);
  let g2Parent = new Int32Array(g2Cap);
  const ensureG2 = (n: number): void => {
    if (n < g2Cap) return;
    let nCap = g2Cap;
    while (n >= nCap) nCap *= 2;
    const nG = new Float64Array(nCap * FS_STRIDE);
    nG.set(G2);
    G2 = nG;
    const nScore = new Float64Array(nCap);
    nScore.set(g2Score);
    g2Score = nScore;
    const nParent = new Int32Array(nCap);
    nParent.set(g2Parent);
    g2Parent = nParent;
    g2Cap = nCap;
  };

  // Root row: all zeros, skill -1, parent -1.
  K[O_SKILL] = -1;
  kScore[0] = 0;
  kParent[0] = -1;
  kDepth[0] = 0;
  kCount = 1;

  const reconstructK = (k: number): string[] => {
    const steps: string[] = [];
    let cur = k;
    while (cur >= 0) {
      const sid = K[cur * FS_STRIDE + O_SKILL] as number;
      if (sid < 0) break;
      steps.push(F.names[sid] as string);
      cur = kParent[cur] as number;
    }
    return steps.reverse();
  };

  let beam: number[] = [0];
  let explored = 0;
  let bestK = -1;
  let closestK = -1;
  let closestScore = -Infinity;
  const nearMisses: { score: number; k: number }[] = [];
  const sideCtx: Context = {
    ...ctx,
    params: {
      ...ctx.params,
      cp: params.cp + (options.candidateCpHeadroom ?? 127),
    },
  };
  const sideF = flatSkillsFor(sideCtx);
  let sideBeam: number[] = [0];
  const candBuf = new Int32Array(64);
  const collectNearMiss = (
    srcA: Float64Array, srcOff: number,
    score: number, parent: number, depth: number,
  ) => {
    const progress = srcA[srcOff + O_PROG] as number;
    const quality = srcA[srcOff + O_QUAL] as number;
    if (progress <= 0 || quality <= 0) return;
    const sc = Math.max(
      requiredProgress / progress,
      ctx.neededQualityGain > 0 ? ctx.neededQualityGain / quality : 1,
      params.cp > 0 ? (srcA[srcOff + O_CP] as number) / params.cp : 1,
    );
    if (sc < 1.6) {
      nearMisses.push({ score: sc, k: kAppend(srcA, srcOff, score, parent, depth) });
    }
  };

  for (let depth = 1; depth <= options.maxSteps; depth++) {
    if (cancelled?.()) break;
    const numCands = new Map<number, Map<number, number>>();
    const strCands = new Map<string, number>();
    let gCount = 0;
    for (const parentK of beam) {
      const po = parentK * FS_STRIDE;
      const n = candidateActionsFlat(ctx, F, K, parentK, false, candBuf);
      for (let i = 0; i < n; i++) {
        explored++;
        ensureG(gCount);
        const go = gCount * FS_STRIDE;
        if (!transitionFlatInto(ctx, F, K, po, G, go, candBuf[i] as number)) continue;
        gScore[gCount] = scoreFlat(ctx, G, go, depth);
        gParent[gCount] = parentK;
        if ((options.boundWeight ?? 0) > 0 && options.objective === "steps") {
          const stepsLeft = options.maxSteps - depth;
          const qualRemEff = ctx.qualityUnit > 0 ? (Math.max(0, ctx.neededQualityGain - (G[go + O_QUAL] as number)) / ctx.qualityUnit) * 100 : 0;
          const progRemEff = ctx.progressUnit > 0 ? (Math.max(0, requiredProgress - (G[go + O_PROG] as number)) / ctx.progressUnit) * 100 : 0;
          if (
            qualRemEff > qualityUpperBoundEffFlat(ctx, G, go, stepsLeft) * 1.25 + 300 ||
            progRemEff > progressUpperBoundEffFlat(ctx, G, go, stepsLeft) * 1.25 + 300
          ) {
            continue;
          }
        }
        if (
          (G[go + O_PROG] as number) >= requiredProgress &&
          (options.objective === "quality" ||
            (G[go + O_QUAL] as number) >= ctx.neededQualityGain)
        ) {
          if (
            bestK < 0 ||
            betterSolutionFlat(options.objective, G, go, depth, K, bestK * FS_STRIDE, kDepth[bestK] as number)
          ) {
            bestK = kAppend(G, go, gScore[gCount] as number, parentK, depth);
          }
          continue;
        }
        if (sigInRangeFlat(G, go)) {
          const ka = sigKeyAFlat(G, go);
          let innerMap = numCands.get(ka);
          if (!innerMap) { innerMap = new Map<number, number>(); numCands.set(ka, innerMap); }
          const kb = sigKeyBFlat(F, G, go);
          const ex2 = innerMap.get(kb);
          if (
            ex2 === undefined ||
            (G[go + O_CP] as number) < (G[ex2 * FS_STRIDE + O_CP] as number) ||
            ((G[go + O_CP] as number) === (G[ex2 * FS_STRIDE + O_CP] as number) &&
              (G[go + O_TIME] as number) < (G[ex2 * FS_STRIDE + O_TIME] as number))
          ) {
            innerMap.set(kb, gCount);
            gCount++;
          }
        } else {
          const key = signatureFlat(F, G, go);
          const ex = strCands.get(key);
          if (
            ex === undefined ||
            (G[go + O_CP] as number) < (G[ex * FS_STRIDE + O_CP] as number) ||
            ((G[go + O_CP] as number) === (G[ex * FS_STRIDE + O_CP] as number) &&
              (G[go + O_TIME] as number) < (G[ex * FS_STRIDE + O_TIME] as number))
          ) {
            strCands.set(key, gCount);
            gCount++;
          }
        }
      }
    }

    const pool: number[] = [];
    for (const m of numCands.values()) for (const v of m.values()) pool.push(v);
    for (const v of strCands.values()) pool.push(v);
    pool.sort((a, b) => (gScore[b] as number) - (gScore[a] as number));
    for (const gi of pool.slice(0, 50)) {
      const go = gi * FS_STRIDE;
      const closeness =
        Math.min(1, (G[go + O_PROG] as number) / requiredProgress) +
        (ctx.neededQualityGain <= 0
          ? 1
          : Math.min(1, (G[go + O_QUAL] as number) / ctx.neededQualityGain));
      if (closeness > closestScore) {
        closestScore = closeness;
        closestK = kAppend(G, go, gScore[gi] as number, gParent[gi] as number, depth);
      }
      collectNearMiss(G, go, gScore[gi] as number, gParent[gi] as number, depth);
    }
    if (bestK < 0 && sideBeam.length > 0 && (options.candidateCpHeadroom ?? 127) > 0) {
      const sideCands = new Map<string, number>();
      let g2Count = 0;
      for (const parentK of sideBeam) {
        const po = parentK * FS_STRIDE;
        const n = candidateActionsFlat(sideCtx, sideF, K, parentK, false, candBuf);
        for (let i = 0; i < n; i++) {
          ensureG2(g2Count);
          const go = g2Count * FS_STRIDE;
          if (!transitionFlatInto(sideCtx, sideF, K, po, G2, go, candBuf[i] as number)) continue;
          g2Score[g2Count] = scoreFlat(sideCtx, G2, go, depth);
          g2Parent[g2Count] = parentK;
          if (
            (G2[go + O_PROG] as number) >= requiredProgress &&
            (options.objective === "quality" ||
              (G2[go + O_QUAL] as number) >= ctx.neededQualityGain)
          ) {
            collectNearMiss(G2, go, g2Score[g2Count] as number, parentK, depth);
            continue;
          }
          const key = signatureFlat(sideF, G2, go);
          const ex = sideCands.get(key);
          if (
            ex === undefined ||
            (G2[go + O_CP] as number) < (G2[ex * FS_STRIDE + O_CP] as number) ||
            ((G2[go + O_CP] as number) === (G2[ex * FS_STRIDE + O_CP] as number) &&
              (G2[go + O_TIME] as number) < (G2[ex * FS_STRIDE + O_TIME] as number))
          ) {
            sideCands.set(key, g2Count);
            g2Count++;
          }
        }
      }
      const sidePool: number[] = [...sideCands.values()];
      sidePool.sort((a, b) => (g2Score[b] as number) - (g2Score[a] as number));
      for (const gi of sidePool.slice(0, 50)) {
        collectNearMiss(G2, gi * FS_STRIDE, g2Score[gi] as number, g2Parent[gi] as number, depth);
      }
      const sideSel = selectBeam(
        sidePool,
        (gi) => bucketKeyFlat(sideCtx, G2, gi * FS_STRIDE),
        Math.min(2000, beamWidth),
        false,
      );
      sideBeam = sideSel.map((gi) =>
        kAppend(G2, gi * FS_STRIDE, g2Score[gi] as number, g2Parent[gi] as number, depth),
      );
    }
    nearMisses.sort((a, b) => a.score - b.score);
    if (nearMisses.length > 60) nearMisses.length = 60;

    const sel = selectBeam(
      pool,
      (gi) => bucketKeyFlat(ctx, G, gi * FS_STRIDE),
      beamWidth,
      options.deepSearch,
      options.bucketCapOverride ?? NORMAL_BUCKET_CAP,
    );
    beam = sel.map((gi) =>
      kAppend(G, gi * FS_STRIDE, gScore[gi] as number, gParent[gi] as number, depth),
    );

    let maxQual = 0;
    let maxProg = 0;
    for (const k of beam.slice(0, 200)) {
      const q = K[k * FS_STRIDE + O_QUAL] as number;
      if (q > maxQual) maxQual = q;
      const p = K[k * FS_STRIDE + O_PROG] as number;
      if (p > maxProg) maxProg = p;
    }
    onProgress?.({
      depth,
      beamSize: beam.length,
      explored,
      bestQualityRatio:
        ctx.neededQualityGain <= 0
          ? 1
          : Math.max(0, maxQual) / ctx.neededQualityGain,
      bestProgressRatio: Math.max(0, maxProg) / requiredProgress,
    });

    if (bestK >= 0 && options.objective === "steps") break;
    if (bestK >= 0 && options.objective === "time" && depth >= (kDepth[bestK] as number) + 8) {
      break;
    }
    if (beam.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const elapsedMs = performance.now() - started;
  if (bestK < 0) {
    return {
      objective: options.objective,
      found: false,
      steps: [],
      totalCp: 0,
      totalProgress: 0,
      totalQuality: 0,
      timeSeconds: 0,
      explored,
      elapsedMs,
      closest: closestK >= 0
        ? {
            progress: K[closestK * FS_STRIDE + O_PROG] as number,
            quality: K[closestK * FS_STRIDE + O_QUAL] as number,
            steps: kDepth[closestK] as number,
            sequence: reconstructK(closestK),
            candidateSequences: [
              ...new Map(
                nearMisses.map((n) => {
                  const seq = reconstructK(n.k);
                  return [seq.join("\n"), seq] as const;
                }),
              ).values(),
            ].slice(0, 30),
          }
        : null,
    };
  }
  const improved = improveSolution(
    { ...params, cosmicSteadyHandAllowed: options.allowCosmicSteadyHand },
    difficulty,
    skills,
    reconstructK(bestK),
    options,
  );
  return {
    objective: options.objective,
    found: true,
    steps: improved.steps,
    totalCp: improved.totalCp,
    totalProgress: improved.totalProgress,
    totalQuality: improved.totalQuality,
    timeSeconds: improved.timeSeconds,
    explored,
    elapsedMs,
    closest: null,
  };
}

// --- WASM beam core (Round 36 production integration) ------------------
// searchMacroCoreWasm is a drop-in replacement for
// searchMacroCoreFlat backed by a clang-compiled WebAssembly port of
// the same code (experiments r36-wasm/r36-beam.c: a statement-level
// transcription, verified to return bit-identical results to the TS
// core on the 40-case benchmark in Node, including the per-depth
// progress sequence and early-cancel results). The executor tries
// it first for macroCore tasks and falls back to the TS flat core
// on any failure (no WebAssembly, compile error, trap).
//
// The module is driven through its resumable begin/step/finish API
// (one depth per step), so onProgress / cancelled are honored at
// exactly the TS core's per-depth granularity and the event loop
// gets the same per-depth yield. A fresh instance is created per
// run from the cached compiled module: the C bump allocator leaks
// arena growth by design, so an instance is single-run (keeping
// one instance per context, as the Round 34/35 experimental build
// did, could trap after many heavy runs in that context and fall
// back permanently). Shared search has its own WASM port below.

let wasmBeamModulePromise: Promise<WebAssembly.Module> | null = null;
function loadWasmBeamModule(): Promise<WebAssembly.Module> {
  if (!wasmBeamModulePromise) {
    wasmBeamModulePromise = (async () => {
      const bin = atob(WASM_BEAM_B64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const mod = await WebAssembly.compile(bytes);
      (globalThis as any).__wasmBeam = { version: "r36", runs: 0, fallbacks: 0 };
      return mod;
    })();
  }
  return wasmBeamModulePromise;
}

function freshWasmBeamExports(mod: WebAssembly.Module): any {
  return new WebAssembly.Instance(mod, {
    env: { floor: Math.floor, round: Math.round },
  }).exports as any;
}

const WASM_SKILL_ID_ORDER = [
  "idKakou", "idChuukyuu", "idJoukyuu", "idKeika", "idHiketsu",
  "idGroundwork", "idByregot", "idSenshin", "idMuscle", "idVen",
  "idInnov", "idGS", "idManip", "idWaste", "idWaste2", "idTrained",
  "idQuickInno", "idHeartSoul", "idFinalAppraisal", "idCosmic",
  "idHasty", "idShinka", "idPerfectMend", "idMastersMend", "idSagyou",
  "idMohan", "idSetsuyakuSagyou", "idSeimitsu", "idShuuchuuKakou",
  "idShuuchuuSagyou", "idSetsuyakuKakou", "idGroundworkKakou",
  "idKamiwaza", "idDaring", "idTokkan",
] as const;
const WASM_MAXSK = 128;

async function searchMacroCoreWasm(
  w: any,
  params: MacroParams,
  difficulty: DifficultyDef,
  skills: SkillDef[],
  options: SearchOptions,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SearchResult> {
  const started = performance.now();
  const durabilityMax = params.durabilityMax ?? 0;
  const requiredProgress = params.requiredProgress ?? 0;
  const requiredQuality = params.requiredQuality ?? 0;
  const ctx: Context = {
    params: {
      cp: params.cp,
      craftsmanship: params.craftsmanship,
      control: params.control,
      durabilityMax,
      requiredProgress,
      requiredQuality,
      cosmicSteadyHandAllowed: options.allowCosmicSteadyHand,
    },
    progressUnit: Math.floor(
      (params.craftsmanship / difficulty.progDiv + 2) * difficulty.progFactor,
    ),
    qualityUnit: Math.floor(
      (35 + params.control / difficulty.qualDiv) * difficulty.qualFactor,
    ),
    neededQualityGain: Math.max(0, requiredQuality - options.initialQuality),
    byName: new Map(skills.map((s) => [s.name, s])),
    options,
  };
  const F = flatSkillsFor(ctx);
  const mem = w.memory as WebAssembly.Memory;
  {
    const arr = new Float64Array(mem.buffer, w.get_cfgF(), 16);
    const headroom = options.candidateCpHeadroom ?? 127;
    arr[0] = params.cp;
    arr[1] = params.cp + headroom;
    arr[2] = durabilityMax;
    arr[3] = requiredProgress;
    arr[4] = ctx.neededQualityGain;
    arr[5] = ctx.progressUnit;
    arr[6] = ctx.qualityUnit;
    arr[7] = options.boundWeight ?? 0;
  }
  {
    const arr = new Int32Array(mem.buffer, w.get_cfgI(), 16);
    arr[0] = F.names.length;
    arr[1] = options.maxSteps;
    arr[2] = options.beamWidth ?? 10000;
    arr[3] = options.objective === "quality" ? 1 : options.objective === "time" ? 2 : 0;
    arr[4] = options.deepSearch ? 1 : 0;
    arr[5] = options.bucketCapOverride ?? NORMAL_BUCKET_CAP;
    arr[6] = options.aggressiveSteps ? 1 : 0;
    arr[7] = options.linearInner ? 1 : 0;
    arr[8] = options.allowCosmicSteadyHand ? 1 : 0;
    arr[9] = options.allowMeister ? 1 : 0;
    arr[10] = options.candidateCpHeadroom ?? 127;
    arr[11] = options.targetDepth ?? 0;
  }
  {
    const arr = new Float64Array(mem.buffer, w.get_skF(), 6 * WASM_MAXSK);
    const planes = [F.cp, F.progEff, F.qualEff, F.dur, F.inner, F.wait];
    for (let p = 0; p < 6; p++) {
      const plane = planes[p] as Float64Array;
      for (let i = 0; i < F.names.length; i++) arr[p * WASM_MAXSK + i] = plane[i] as number;
    }
  }
  {
    const arr = new Uint8Array(mem.buffer, w.get_skU8(), 5 * WASM_MAXSK);
    const planes = [F.fullRestore, F.noTurn, F.goodOnly, F.allowed, F.allowedRelax];
    for (let p = 0; p < 5; p++) {
      const plane = planes[p] as Uint8Array;
      for (let i = 0; i < F.names.length; i++) arr[p * WASM_MAXSK + i] = plane[i] as number;
    }
  }
  {
    const arr = new Int32Array(mem.buffer, w.get_skIds(), 40);
    WASM_SKILL_ID_ORDER.forEach((key, i) => {
      arr[i] = (F as any)[key] as number;
    });
  }

  // Resumable drive: one depth per step, mirroring the TS core's
  // loop rhythm (cancel check -> depth -> progress -> yield).
  w.beam_begin();
  for (;;) {
    if (cancelled?.()) break;
    const stepResult = w.beam_step() as number;
    if (stepResult === 2) break;
    const prog = new Float64Array(w.memory.buffer, w.get_progF(), 5);
    onProgress?.({
      depth: prog[0] as number,
      beamSize: prog[1] as number,
      explored: prog[2] as number,
      bestQualityRatio: prog[3] as number,
      bestProgressRatio: prog[4] as number,
    });
    if (stepResult === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  w.beam_finish();
  const g = (globalThis as any).__wasmBeam;
  if (g) g.runs = (g.runs ?? 0) + 1;

  // Memory may have grown during the run: re-read the buffer.
  const outF = new Float64Array(mem.buffer, w.get_outF(), 32);
  const outI = new Int32Array(mem.buffer, w.get_outI(), 32);
  const explored = outF[0] as number;
  const elapsedMs = performance.now() - started;
  if (outI[0] === 1) {
    const len = outI[1] as number;
    const ids = new Int32Array(mem.buffer, w.get_outBest(), len);
    const names = [...ids].map((id) => F.names[id] as string);
    const improved = improveSolution(
      { ...params, cosmicSteadyHandAllowed: options.allowCosmicSteadyHand },
      difficulty,
      skills,
      names,
      options,
    );
    return {
      objective: options.objective,
      found: true,
      steps: improved.steps,
      totalCp: improved.totalCp,
      totalProgress: improved.totalProgress,
      totalQuality: improved.totalQuality,
      timeSeconds: improved.timeSeconds,
      explored,
      elapsedMs,
      closest: null,
    };
  }
  if ((outI[2] as number) < 0) {
    return {
      objective: options.objective,
      found: false,
      steps: [],
      totalCp: 0,
      totalProgress: 0,
      totalQuality: 0,
      timeSeconds: 0,
      explored,
      elapsedMs,
      closest: null,
    };
  }
  const clen = outI[2] as number;
  const cids = new Int32Array(mem.buffer, w.get_outClosest(), clen);
  const sequence = [...cids].map((id) => F.names[id] as string);
  const nmCount = outI[4] as number;
  const offs = new Int32Array(mem.buffer, w.get_outNMOff(), nmCount + 1);
  const nmIds = new Int32Array(mem.buffer, w.get_outNM(), offs[nmCount] as number);
  const seqs: string[][] = [];
  for (let m = 0; m < nmCount; m++) {
    const s: string[] = [];
    for (let j = offs[m] as number; j < (offs[m + 1] as number); j++) {
      s.push(F.names[nmIds[j] as number] as string);
    }
    seqs.push(s);
  }
  return {
    objective: options.objective,
    found: false,
    steps: [],
    totalCp: 0,
    totalProgress: 0,
    totalQuality: 0,
    timeSeconds: 0,
    explored,
    elapsedMs,
    closest: {
      progress: outF[1] as number,
      quality: outF[2] as number,
      steps: outI[3] as number,
      sequence,
      candidateSequences: [
        ...new Map(seqs.map((s) => [s.join("\n"), s] as const)).values(),
      ].slice(0, 30),
    },
  };
}

// Runs within one JS context are serialized (each run still gets
// its own fresh module instance, so no state carries over); distinct
// workers have distinct contexts and run in parallel.
let wasmBeamChain: Promise<unknown> = Promise.resolve();
async function runMacroCoreWithWasm(
  task: Extract<SearchTask, { kind: "macroCore" }>,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SearchResult> {
  try {
    const mod = await loadWasmBeamModule();
    const run = wasmBeamChain.then(() =>
      searchMacroCoreWasm(
        freshWasmBeamExports(mod),
        task.params, task.difficulty, task.skills, task.options,
        onProgress, cancelled,
      ),
    );
    wasmBeamChain = run.catch(() => undefined);
    return await run;
  } catch {
    const g = (globalThis as any).__wasmBeam;
    if (g) g.fallbacks = (g.fallbacks ?? 0) + 1;
    return searchMacroCoreFlat(
      task.params,
      task.difficulty,
      task.skills,
      task.options,
      onProgress,
      cancelled,
    );
  }
}


async function searchMacroCore(
  params: MacroParams,
  difficulty: DifficultyDef,
  skills: SkillDef[],
  options: SearchOptions,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SearchResult> {
  const started = performance.now();
  const durabilityMax = params.durabilityMax ?? 0;
  const requiredProgress = params.requiredProgress ?? 0;
  const requiredQuality = params.requiredQuality ?? 0;
  const ctx: Context = {
    params: {
      cp: params.cp,
      craftsmanship: params.craftsmanship,
      control: params.control,
      durabilityMax,
      requiredProgress,
      requiredQuality,
      cosmicSteadyHandAllowed: options.allowCosmicSteadyHand,
    },
    progressUnit: Math.floor(
      (params.craftsmanship / difficulty.progDiv + 2) * difficulty.progFactor,
    ),
    qualityUnit: Math.floor(
      (35 + params.control / difficulty.qualDiv) * difficulty.qualFactor,
    ),
    neededQualityGain: Math.max(0, requiredQuality - options.initialQuality),
    byName: new Map(skills.map((s) => [s.name, s])),
    options,
  };
  const beamWidth = options.beamWidth ?? 10000;

  const root: State = {
    parent: null,
    skillName: "",
    depth: 0,
    cpTotal: 0,
    progress: 0,
    quality: 0,
    inner: 0,
    cumulative: 0,
    buffs: { ...EMPTY_BUFFS },
    turnsPassed: 0,
    prevSkillName: "",
    usedTrained: false,
    usedQuickInno: false,
    usedHeartSoul: false,
    usedCosmic: false,
    timeSeconds: 0,
    score: 0,
  };

  let beam: State[] = [root];
  let explored = 0;
  let best: State | null = null;
  let closest: State | null = null;
  let closestScore = -Infinity;
  // Near-miss candidates for the food/medicine proposal: ranked by
  // the estimated stat multiplier that would make the sequence pass
  // (progress and quality both scale with stats), not by closeness
  // alone — a quality-heavy closest state can need absurd
  // craftsmanship while a balanced one passes with food.
  const nearMisses: { score: number; state: State }[] = [];
  // Side beam with CP headroom (+127 = max food+medicine CP gain):
  // sequences that only pass once food/medicine raises CP are cut
  // by the normal CP cap, so candidates are also collected from a
  // narrow beam that may overspend CP. Never affects best/closest.
  const sideCtx: Context = {
    ...ctx,
    params: {
      ...ctx.params,
      cp: params.cp + (options.candidateCpHeadroom ?? 127),
    },
  };
  let sideBeam: State[] = [root];
  const collectNearMiss = (s: State) => {
    if (s.progress <= 0 || s.quality <= 0) return;
    const score = Math.max(
      requiredProgress / s.progress,
      ctx.neededQualityGain > 0 ? ctx.neededQualityGain / s.quality : 1,
      params.cp > 0 ? s.cpTotal / params.cp : 1,
    );
    if (score < 1.6) nearMisses.push({ score, state: s });
  };

  for (let depth = 1; depth <= options.maxSteps; depth++) {
    if (cancelled?.()) break;
    const candidates = new Map<string, State>();
    const numCands = new Map<number, Map<number, State>>();
    for (const state of beam) {
      for (const action of candidateActions(ctx, state)) {
        explored++;
        const next = transition(ctx, state, action);
        if (!next) continue;
        if ((options.boundWeight ?? 0) > 0 && options.objective === "steps") {
          const stepsLeft = options.maxSteps - next.depth;
          const qualRemEff = ctx.qualityUnit > 0 ? (Math.max(0, ctx.neededQualityGain - next.quality) / ctx.qualityUnit) * 100 : 0;
          const progRemEff = ctx.progressUnit > 0 ? (Math.max(0, requiredProgress - next.progress) / ctx.progressUnit) * 100 : 0;
          if (
            // Safety margin: the bound omits some actions
            // （真価・匠の絶技・精密作業の同時稼ぎ等）, so it is not a
            // strict upper bound; prune only clear shortfalls.
            // Without the margin the hardest benchmark case
            // (Lv100 finished, CP-120) lost its only solution.
            qualRemEff > qualityUpperBoundEff(ctx, next, stepsLeft) * 1.25 + 300 ||
            progRemEff > progressUpperBoundEff(ctx, next, stepsLeft) * 1.25 + 300
          ) {
            continue;
          }
        }
        if (
          next.progress >= requiredProgress &&
          (options.objective === "quality" ||
            next.quality >= ctx.neededQualityGain)
        ) {
          if (betterSolution(options.objective, next, best)) best = next;
          continue;
        }
        if (sigInRange(next)) {
          const ka = sigKeyA(next);
          let innerMap = numCands.get(ka);
          if (!innerMap) { innerMap = new Map<number, State>(); numCands.set(ka, innerMap); }
          const kb = sigKeyB(next);
          const ex2 = innerMap.get(kb);
          if (
            !ex2 ||
            next.cpTotal < ex2.cpTotal ||
            (next.cpTotal === ex2.cpTotal && next.timeSeconds < ex2.timeSeconds)
          ) {
            innerMap.set(kb, next);
          }
        } else {
          const key = signature(next);
          const existing = candidates.get(key);
          if (
            !existing ||
            next.cpTotal < existing.cpTotal ||
            (next.cpTotal === existing.cpTotal && next.timeSeconds < existing.timeSeconds)
          ) {
            candidates.set(key, next);
          }
        }
      }
    }

    const pool = [
      ...[...numCands.values()].flatMap((m) => [...m.values()]),
      ...candidates.values(),
    ].sort((a, b) => b.score - a.score);
    for (const s of pool.slice(0, 50)) {
      const closeness =
        Math.min(1, s.progress / requiredProgress) +
        (ctx.neededQualityGain <= 0
          ? 1
          : Math.min(1, s.quality / ctx.neededQualityGain));
      if (closeness > closestScore) {
        closestScore = closeness;
        closest = s;
      }
      collectNearMiss(s);
    }
    if (!best && sideBeam.length > 0 && (options.candidateCpHeadroom ?? 127) > 0) {
      const sideCandidates = new Map<string, State>();
      for (const state of sideBeam) {
        for (const action of candidateActions(sideCtx, state)) {
          const next = transition(sideCtx, state, action);
          if (!next) continue;
          if (
            next.progress >= requiredProgress &&
            (options.objective === "quality" ||
              next.quality >= ctx.neededQualityGain)
          ) {
            collectNearMiss(next);
            continue;
          }
          const key = signature(next);
          const existing = sideCandidates.get(key);
          if (
            !existing ||
            next.cpTotal < existing.cpTotal ||
            (next.cpTotal === existing.cpTotal &&
              next.timeSeconds < existing.timeSeconds)
          ) {
            sideCandidates.set(key, next);
          }
        }
      }
      const sidePool = [...sideCandidates.values()].sort(
        (a, b) => b.score - a.score,
      );
      for (const s of sidePool.slice(0, 50)) collectNearMiss(s);
      sideBeam = selectBeam(
        sidePool,
        (s) => bucketKey(sideCtx, s),
        Math.min(2000, beamWidth),
        false,
      );
    }
    nearMisses.sort((a, b) => a.score - b.score);
    if (nearMisses.length > 60) nearMisses.length = 60;

beam = selectBeam(pool, (s) => bucketKey(ctx, s), beamWidth, options.deepSearch, options.bucketCapOverride ?? NORMAL_BUCKET_CAP);

    onProgress?.({
      depth,
      beamSize: beam.length,
      explored,
      bestQualityRatio:
        ctx.neededQualityGain <= 0
          ? 1
          : Math.max(0, ...beam.slice(0, 200).map((s) => s.quality)) /
            ctx.neededQualityGain,
      bestProgressRatio:
        Math.max(0, ...beam.slice(0, 200).map((s) => s.progress)) /
        requiredProgress,
    });

    // For 手数最小, the first depth with a solution is the fewest steps
    // this search can reach, so stop there.
    if (best && options.objective === "steps") break;
    // For 実行時間最小, extra depths can still find a better objective
    // value, but exploring to the depth cap costs seconds for marginal
    // gains; this search is heuristic and does not guarantee optimality.
    // The margin is +8, not +4: with the stronger Inner/Byregot
    // valuation a short finisher pattern is found earlier, and a +4
    // margin then cut the search off before longer patterns could
    // surface.
    if (best && options.objective === "time" && depth >= best.depth + 8) {
      break;
    }
    // 品質の余裕最大 has no early exit: quality keeps growing with
    // depth until CP / durability run out, and the best-so-far depth
    // keeps moving, so a fixed margin would cut off the very tail
    // where the surplus is earned. It runs to maxSteps (or an empty
    // beam); the caller sets maxSteps (UI default 30).
    if (beam.length === 0) break;
    // Yield so the UI can paint progress / accept cancellation.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const elapsedMs = performance.now() - started;
  if (!best) {
    return {
      objective: options.objective,
      found: false,
      steps: [],
      totalCp: 0,
      totalProgress: 0,
      totalQuality: 0,
      timeSeconds: 0,
      explored,
      elapsedMs,
      closest: closest
        ? {
            progress: closest.progress,
            quality: closest.quality,
            steps: closest.depth,
            sequence: reconstruct(closest),
            candidateSequences: [
              ...new Map(
                nearMisses.map((n) => {
                  const seq = reconstruct(n.state);
                  return [seq.join("\n"), seq] as const;
                }),
              ).values(),
            ].slice(0, 30),
          }
        : null,
    };
  }
  const improved = improveSolution(
    { ...params, cosmicSteadyHandAllowed: options.allowCosmicSteadyHand },
    difficulty,
    skills,
    reconstruct(best),
    options,
  );
  return {
    objective: options.objective,
    found: true,
    steps: improved.steps,
    totalCp: improved.totalCp,
    totalProgress: improved.totalProgress,
    totalQuality: improved.totalQuality,
    timeSeconds: improved.timeSeconds,
    explored,
    elapsedMs,
    closest: null,
  };
}


/**
 * Local improvement of a found sequence: greedily remove steps and try
 * single-step replacements, accepting only changes that keep the macro
 * valid under simulate() (completes, quality target met, CP within the
 * limit, no durability failure, no usage-condition warnings) and improve
 * the objective. Cheap (a few hundred simulations) and often trims a
 * step or some CP the beam search left in.
 */
function improveSolution(
  params: MacroParams,
  difficulty: DifficultyDef,
  skills: SkillDef[],
  initialSteps: string[],
  options: SearchOptions,
): { steps: string[]; totalCp: number; totalProgress: number; totalQuality: number; timeSeconds: number } {
  const byName = new Map(skills.map((sk) => [sk.name, sk]));
  const evaluate = (steps: string[]) => {
    const sim = simulate(params, difficulty, skills, steps, {
      skipRequiredDurability: true,
    });
    const timeSeconds = steps.reduce((sum, name) => {
      const sk = byName.get(name);
      return sum + (sk ? waitSeconds(sk) : 2);
    }, 0);
    const valid =
      // Completion must be the final step: simulate() keeps counting
      // quality after an early completion, which 品質の余裕最大 would
      // otherwise exploit with post-completion touches that cannot
      // happen in game.
      sim.completeStep === steps.length &&
      sim.failStep === null &&
      sim.totalCp <= params.cp &&
      // 品質の余裕最大 accepts completing below the quality target
      // (its objective value below still only accepts changes that
      // raise quality, or keep it in fewer steps).
      (options.objective === "quality" ||
        sim.totalQuality + options.initialQuality >=
          (params.requiredQuality ?? 0)) &&
      sim.steps.every((st) => st.warnings.length === 0);
    const objectiveValue =
      options.objective === "quality"
        ? -sim.totalQuality * 100 + steps.length
        : options.objective === "steps"
          ? steps.length * 10000 + sim.totalCp
          : timeSeconds * 10000 + sim.totalCp;
    return { sim, timeSeconds, valid, objectiveValue };
  };

  let steps = [...initialSteps];
  let current = evaluate(steps);
  const replacements = skills
    .map((sk) => sk.name)
    .filter(
      (name) =>
        !EXCLUDED.has(name) &&
        (options.allowMeister || !MEISTER.has(name)) &&
        (options.allowCosmicSteadyHand ||
          (name !== "コスモステディハンド" && !SUCCESS_RATE.has(name))),
    );

  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    // Removal.
    for (let i = 0; i < steps.length; i++) {
      const trial = steps.filter((_, j) => j !== i);
      const ev = evaluate(trial);
      if (ev.valid && ev.objectiveValue < current.objectiveValue) {
        steps = trial;
        current = ev;
        improved = true;
        i--;
      }
    }
    // Replacement.
    for (let i = 0; i < steps.length; i++) {
      for (const name of replacements) {
        if (name === steps[i]) continue;
        const trial = [...steps];
        trial[i] = name;
        const ev = evaluate(trial);
        if (ev.valid && ev.objectiveValue < current.objectiveValue) {
          steps = trial;
          current = ev;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  return {
    steps,
    totalCp: current.sim.totalCp,
    totalProgress: current.sim.totalProgress,
    totalQuality: current.sim.totalQuality,
    timeSeconds: current.timeSeconds,
  };
}

// ---------------------------------------------------------------------------
// 複数レシピ共用マクロの自動構築 (shared macro for multiple recipes).
//
// One macro that completes every recipe in a set, by default at the same
// final step. The state carries per-recipe progress and quality, because
// each recipe has its own difficulty (progress/quality units), required
// progress / quality, initial quality and durability maximum. The
// constraints that make this different from the single-recipe search:
// - Quality may overshoot freely; the binding recipe is the one needing
//   the most quality efficiency (needed gain / quality unit). No recipe
//   may complete before every recipe's quality target is met: completion
//   during the quality phase is always a dead end.
// - Progress is a window: by default no recipe may complete before the
//   final step, and the final step must complete every recipe at once.
//   A large progress spread is bridged with 最終確認, whose cap
//   (required progress - 1) applies per recipe, so repeated 最終確認 +
//   progress cycles advance only the recipes that are still far from
//   completion.
// - Tail overrun (末尾はみ出し, opt-in via tailOverrunAllowed): once the
//   quality phase is done, recipes may complete at different points of
//   the final progress-action run. The lines after a recipe completes
//   are wasted attempts for it (「現在の状態では使用できません」), allowed
//   up to the configured count per recipe; after the first completion
//   only progress actions may follow, and the final step must still
//   complete at least one recipe. This widens the progress window by
//   roughly one big progress action per allowed wasted line.
// - Durability is bounded by the smallest durability maximum among the
//   recipes still crafting (cumulative consumption is common to all of
//   them); a recipe's completing step is exempt, and lines after its
//   completion cost it nothing. 下地作業's halving is judged per recipe,
//   since remaining durability differs.
// - コスモステディハンド is all-or-nothing for the whole set: when the set
//   allows it, every recipe is assumed to allow it; to mix recipes that
//   do and do not allow it, the caller turns it off.
// Objective is fewest steps (ties broken by CP), like the single-recipe
// "steps" objective. Grouping (searchSharedMacro) first runs the
// single-recipe search for every recipe: recipes that cannot be crafted
// alone are excluded from subset attempts and reported as impossible.
// The rest are covered greedily by one of two strategies (the caller
// picks; the UI default is "mid", and "both" runs both and keeps the
// better cover, sharing the subset cache so no combination is
// searched twice):
// - "legacy" （大規模優先； the saved-value name predates the label):
//   full set, then largest subsets first
//   (removing the most outlying recipes first), with the attempt budget
//   split between large subsets and pairs, so pair attempts are always
//   reached instead of the budget being spent on large subsets alone.
//   On a 20-recipe set this still spends its large-subset budget on
//   15-20 recipe combinations that essentially never share, and falls
//   through to pairs without trying mid-size combinations (measured
//   2026-12-13: 14 groups where a hand-built consolidation uses 6).
// - "mid" （中規模優先， the UI default): subset size is capped at
//   about half the registered recipes — min(10, ceil(n / 2) + 1), so
//   5 of 7 recipes, 10 of 20 (the 10 cap keeps a single attempt's
//   cost bounded on very large sets) — and combinations are ordered
//   by compatibility — individual-macro step range, progress/quality
//   efficiency spread, minimum durability — with the attempt budget
//   allocated per size band (a few attempts each at the largest sizes
//   down to 3, pairs separate), so combinations covering roughly
//   half the set are actually tried before pairs instead of the
//   budget going to near-full combinations that essentially never
//   share. Extreme recipes (huge progress, tiny durability, ...)
//   naturally end up alone or in small groups because every
//   combination containing them scores badly. Neither strategy
//   dominates: legacy wins when one macro can cover almost
//   everything, mid wins on heterogeneous sets and is far cheaper
//   than running both, so mid is the default and "both" remains an
//   opt-in that runs legacy first, then mid reusing the cache, and
//   adopts fewer groups (ties: smaller total step difference versus
//   the individual macros). With at most 2 craftable recipes both
//   strategies would only try the same pair, so "both" runs legacy
//   alone there (its uncapped search also reports a rejected pair's
//   breakdown under a step-difference limit); mid is likewise
//   skipped when legacy already covers everything with one macro.
//   The strategy choice is a saved UI preference.
// With a step-difference limit (maxStepDiff), a found group is rejected
// when any recipe's step difference versus its individual macro exceeds
// the limit (maximum, not average: one recipe sticking out is enough),
// and grouping falls through to smaller combinations — prioritising
// combinations that drop the sticking-out recipe, since the remainder
// often becomes a practical shared macro. Rejected groups are reported
// with their per-recipe breakdown so the limit can be reconsidered.

export interface SharedRecipeInput {
  name: string;
  difficulty: DifficultyDef;
  durabilityMax: number;
  requiredProgress: number;
  requiredQuality: number;
  initialQuality: number;
}

export interface SharedStats {
  cp: number;
  craftsmanship: number;
  control: number;
}

export interface SharedSearchOptions {
  allowMeister: boolean;
  /** All-or-nothing for the whole set (see above). */
  allowCosmicSteadyHand: boolean;
  maxSteps: number;
  beamWidth?: number;
  /** See SearchOptions.candidateCpHeadroom. */
  candidateCpHeadroom?: number;
  /** 末尾はみ出し許容: how many wasted lines after its own completion a
   *  recipe may have (0 = off, every recipe completes at the final
   *  step). The UI offers 1, 2 or 3. */
  tailOverrunAllowed?: number;
  /** 深掘りモード: raise the per-bucket beam cap from 7 to 200 and
   *  quadruple beam widths in the shared search and in the
   *  single-recipe searches grouping runs first. Much slower when many
   *  subset attempts are tried. */
  deepSearch?: boolean;
  /** 手数差の許容上限: maximum allowed step difference between a shared
   *  macro and each recipe's individual macro （手数最小, same settings).
   *  A found group is rejected when any recipe's difference exceeds
   *  this (maximum criterion, not average), and grouping tries smaller
   *  combinations instead. Null/undefined = no limit (previous
   *  behaviour). 0 means sharing must not cost any recipe extra steps. */
  maxStepDiff?: number | null;
  /** 積極評価 toggle （軽量化オプション, UI default on): run the
   *  aggressive second pass in every shared-set attempt and in the
   *  single-recipe searches grouping runs first. False runs the
   *  standard scoring only. Undefined = on. */
  aggressiveSearch?: boolean;
  /** Grouping strategy for searchSharedMacro: "mid" = 中規模優先
   *  (size capped at about half the registered recipes, see
   *  midGroupingSizeCap; compatibility-ordered combinations,
   *  per-size-band attempt budgets), "legacy" = 大規模優先 (full set,
   *  then largest subsets first), "both" = run both (sharing the
   *  subset cache) and adopt fewer groups, ties broken by total step
   *  difference; with at most 2 craftable recipes "both" runs legacy
   *  alone, since both would only try the same pair. Undefined =
   *  "mid". Ignored by the single-set search. */
  groupingStrategy?: GroupingStrategy;
  /** Internal: aggressive steps scoring for the second pass of a
   *  shared-set search (see the header comment). Not a UI option;
   *  searchSharedSet sets it for its own second pass. */
  aggressiveSteps?: boolean;
  /** Internal: linear Inner Quiet valuation for the linear pass of
   *  a shared-set search. Not a UI option; searchSharedSet sets it
   *  for its own pass. */
  linearInner?: boolean;
  /** 並列実行数引き上げ (see SearchOptions.parallelBoost). */
  parallelBoost?: boolean;
  /** Parallel worker cap (see SearchOptions.maxParallelWorkers). */
  maxParallelWorkers?: number;
  /** Internal: label prefix for progress display (combination). */
  progressLabel?: string;
  /** Internal: aggregate progress sink for subset trials, set by
   *  searchSharedMacro so the UI gets calm trial counts instead of
   *  per-pass depth flicker. */
  onAggregateProgress?: (a: {
    explored: number;
    activeTasks: SearchRunProgress["activeTasks"];
    workers: number;
  }) => void;
}

/** Grouping strategy for the shared-macro split proposal. The
 *  "legacy" id is the saved value for 大規模優先. */
export type GroupingStrategy = "mid" | "legacy" | "both";

/** Largest combination the 中規模優先 cover tries first, for a set of
 *  `recipeCount` registered recipes: about half the set, plus one so
 *  small sets still try a meaningful group (3 recipes try all 3,
 *  7 try up to 5), capped at 10 so one attempt stays bounded on very
 *  large sets (20 recipes try up to 10, as before this cap became
 *  proportional). A remainder at or below the cap is tried whole. */
export function midGroupingSizeCap(recipeCount: number): number {
  if (recipeCount <= 2) return Math.max(0, recipeCount);
  return Math.min(10, Math.ceil(recipeCount / 2) + 1);
}

/** Per-recipe outcome of a step sequence, from simulate(). */
export interface SharedRecipeAnalysis {
  name: string;
  progressUnit: number;
  qualityUnit: number;
  reachedProgress: number;
  requiredProgress: number;
  progressOver: number;
  /** requiredProgress minus progress just before this recipe's
   *  completing step: how much room the progress window had on the
   *  tight side. */
  headroomBeforeFinal: number;
  /** Quality reached, initial quality included. */
  reachedQuality: number;
  requiredQuality: number;
  qualityOver: number;
  durabilityMax: number;
  requiredDurability: number | null;
  /** durabilityMax - requiredDurability (durability slack / waste). */
  durabilitySlack: number | null;
  completeStep: number | null;
  /** Lines after this recipe's completion (空振り回数); 0 when it
   *  completes at the final step, null when it never completes. */
  wastedSteps: number | null;
  failStep: number | null;
  /** Usage-condition warnings up to and including the completing step.
   *  Lines after completion are wasted attempts in game, so their
   *  usage conditions do not count for this recipe. */
  warnings: string[];
}

export interface SharedGroupResult {
  /** Indices into the original recipe array. */
  recipeIndices: number[];
  found: boolean;
  steps: string[];
  totalCp: number;
  timeSeconds: number;
  /** Aligned with recipeIndices; empty when not found. */
  analysis: SharedRecipeAnalysis[];
  /** Closest state seen when not found, per recipe. */
  closest: {
    perRecipe: { progress: number; quality: number }[];
    steps: number;
    /** The closest shared sequence itself (see SearchResult). */
    sequence: string[];
    candidateSequences: string[][];
  } | null;
}

/** A shared macro that was found but rejected by the step-difference
 *  limit, kept for display: which combination, how long the found macro
 *  was, and each recipe's difference versus its individual macro. */
export interface SharedRejectedGroup {
  /** Indices into the original recipe array. */
  recipeIndices: number[];
  /** Step count of the found (rejected) shared macro. */
  sharedSteps: number;
  totalCp: number;
  /** The limit that was in force. */
  limit: number;
  /** Largest per-recipe step difference (the rejection reason). */
  maxStepDiff: number;
  /** Aligned with recipeIndices. */
  perRecipe: {
    recipeIndex: number;
    /** Individual-macro step count; null when none was found. */
    individualSteps: number | null;
    /** sharedSteps - individualSteps; null when unknown. */
    diff: number | null;
    /** diff exceeds the limit. */
    exceeds: boolean;
  }[];
}

export interface SharedSearchOutcome {
  groups: SharedGroupResult[];
  /** Groups found but rejected by the step-difference limit, in the
   *  order they were tried (largest combinations first). Empty when no
   *  limit was set or nothing exceeded it. */
  rejectedGroups: SharedRejectedGroup[];
  /** The step-difference limit in force for this search, or null. */
  maxStepDiff: number | null;
  /** Per-recipe individual-macro step count, aligned with the input
   *  recipe array: the singles-first search (手数最小, same stats /
   *  Meister / cosmic / maxSteps / deep-search / aggressive settings
   *  as the shared search), reused so the UI can show each recipe's
   *  step difference
   *  against its shared macro. Null when no individual macro was found
   *  (or the search was cancelled before that recipe was tried). */
  individualSteps: (number | null)[];
  /** Which grouping strategy produced the adopted cover ("legacy" or
   *  "mid"; with groupingStrategy "both" this is the winner). */
  groupingStrategyUsed: "legacy" | "mid";
  /** Per-strategy cover quality for the strategies actually run, in
   *  run order: group count (impossible singles included) and total
   *  step difference versus the individual macros over found groups.
   *  Lets the UI show what the double execution compared. */
  strategyComparison: {
    strategy: "legacy" | "mid";
    groupCount: number;
    stepDiffTotal: number;
  }[];
  /** One group covering every recipe. */
  fullSetCovered: boolean;
  /** Every recipe covered by some group. */
  allCovered: boolean;
  explored: number;
  elapsedMs: number;
  /** Workers used; 1 = sequential local execution. */
  parallelWorkers: number;
}

interface SharedRecipeCtx {
  input: SharedRecipeInput;
  progressUnit: number;
  qualityUnit: number;
  neededQualityGain: number;
}

interface SharedContext {
  stats: SharedStats;
  recipes: SharedRecipeCtx[];
  minDurability: number;
  /** Clamped tail-overrun allowance (0 = off). */
  tailOverrun: number;
  byName: Map<string, SkillDef>;
  options: SharedSearchOptions;
  /** Round 10 (2026-12-22): the shared DFS pass never reads
   *  SharedState.score, so its transitions skip computing it. */
  skipScore?: boolean;
  /** Round 10: sharedCandidateActions' static permission filter, cached. */
  allowedSharedNames?: Set<string>;
}

interface SharedState {
  parent: SharedState | null;
  skillName: string;
  depth: number;
  cpTotal: number;
  progress: number[];
  quality: number[];
  /** Step number at which each recipe completed (0 = still crafting).
   *  Completed recipes freeze: later lines are wasted attempts for
   *  them and change neither progress/quality nor durability. */
  completedAt: number[];
  inner: number;
  cumulative: number;
  buffs: BuffState;
  turnsPassed: number;
  prevSkillName: string;
  usedTrained: boolean;
  usedQuickInno: boolean;
  usedHeartSoul: boolean;
  usedCosmic: boolean;
  timeSeconds: number;
  score: number;
}

function sharedContext(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  options: SharedSearchOptions,
): SharedContext {
  return {
    stats,
    recipes: recipes.map((input) => ({
      input,
      progressUnit: Math.floor(
        (stats.craftsmanship / input.difficulty.progDiv + 2) *
          input.difficulty.progFactor,
      ),
      qualityUnit: Math.floor(
        (35 + stats.control / input.difficulty.qualDiv) *
          input.difficulty.qualFactor,
      ),
      neededQualityGain: Math.max(
        0,
        input.requiredQuality - input.initialQuality,
      ),
    })),
    minDurability: Math.min(...recipes.map((r) => r.durabilityMax)),
    tailOverrun: Math.max(
      0,
      Math.min(5, Math.trunc(options.tailOverrunAllowed ?? 0)),
    ),
    byName: new Map(skills.map((s) => [s.name, s])),
    options,
  };
}

/** Smallest durability maximum among recipes still crafting. Once the
 *  smallest-durability recipe has completed (tail overrun), the lines
 *  after its completion no longer bind it. */
function sharedActiveMinDurability(
  ctx: SharedContext,
  s: SharedState,
): number {
  let min = Infinity;
  ctx.recipes.forEach((r, i) => {
    if ((s.completedAt[i] ?? 0) === 0) {
      min = Math.min(min, r.input.durabilityMax);
    }
  });
  return min === Infinity ? ctx.minDurability : min;
}

/** Remaining work in efficiency units, per the binding recipes. One
 *  action advances every recipe at once, so the cost of the remaining
 *  progress / quality is driven by the maximum efficiency still needed,
 *  not the sum. remProgEffMin is the tight side of the progress window
 *  (the recipe closest to completing early). */
function sharedRemaining(ctx: SharedContext, s: SharedState) {
  let remProgEffMax = 0;
  let remProgEffMin = Infinity;
  let remQualEffMax = 0;
  ctx.recipes.forEach((r, i) => {
    // Completed recipes (tail overrun) have no remaining work and must
    // not drag the tight side of the window negative.
    if ((s.completedAt[i] ?? 0) > 0) return;
    const prog = s.progress[i] ?? 0;
    const qual = s.quality[i] ?? 0;
    const remProgEff =
      r.progressUnit > 0
        ? ((r.input.requiredProgress - prog) / r.progressUnit) * 100
        : 0;
    remProgEffMax = Math.max(remProgEffMax, remProgEff);
    remProgEffMin = Math.min(remProgEffMin, remProgEff);
    if (r.qualityUnit > 0) {
      remQualEffMax = Math.max(
        remQualEffMax,
        (Math.max(0, r.neededQualityGain - qual) / r.qualityUnit) * 100,
      );
    }
  });
  return {
    remProgEffMax,
    remProgEffMin: remProgEffMin === Infinity ? 0 : remProgEffMin,
    remQualEffMax,
    qualityDone: remQualEffMax <= 0,
  };
}

function sharedCandidateActions(ctx: SharedContext, s: SharedState): string[] {
  const rem = sharedRemaining(ctx, s);
  const activeMinDurability = sharedActiveMinDurability(ctx, s);
  const durabilityRemaining = activeMinDurability - s.cumulative;
  const out: string[] = [];
  const add = (name: string) => {
    if (ctx.byName.has(name)) out.push(name);
  };
  // Tail overrun: once a recipe has completed, only progress actions
  // may follow (the 作業アクション連打 whose tail the completed recipe
  // wastes). Buffs, mends and quality actions after the first
  // completion are not part of the allowed shape.
  if (s.completedAt.some((c) => c > 0)) {
    add("作業");
    add("模範作業");
    if (s.buffs.wasteNot === 0) add("倹約作業");
    add("下地作業");
    add("精密作業");
    if (s.buffs.heartAndSoul) add("集中作業");
    if (s.buffs.cosmicSteadyHand > 0) add("突貫作業");
    return filterSharedCandidates(ctx, out);
  }
  // Durability-restore thresholds scale with the smallest durability
  // still crafting: with a durability-20 recipe cumulative consumption
  // can never reach the single-recipe thresholds (35 / 25), yet a mend
  // may be the only way through.
  const perfectMendAt = Math.min(
    35,
    Math.max(10, activeMinDurability * 0.5),
  );
  const mastersMendAt = Math.min(
    25,
    Math.max(10, activeMinDurability * 0.4),
  );
  // 最終確認 is the tool that bridges a progress spread (and lets quality
  // work continue when one recipe is about to complete), so it is offered
  // much more liberally than in the single-recipe search: whenever some
  // recipe is within one big progress action of completing and either
  // quality remains or another recipe is still far behind.
  const finalAppraisalUseful =
    s.buffs.finalAppraisal === 0 &&
    rem.remProgEffMin <= 600 &&
    (!rem.qualityDone || rem.remProgEffMax - rem.remProgEffMin > 100);

  if (s.turnsPassed === 0) {
    add("確信");
    if (!rem.qualityDone) add("真価");
  }

  if (rem.qualityDone) {
    // Endgame: finishing progress for every recipe at once, plus the
    // durability help a long 最終確認-bridging tail may need.
    if (s.buffs.veneration === 0 && rem.remProgEffMax > 200) {
      add("ヴェネレーション");
    }
    if (finalAppraisalUseful) add("最終確認");
    if (!s.usedTrained && !s.buffs.trainedPerfection) add("匠の絶技");
    if (
      ctx.options.allowCosmicSteadyHand &&
      !s.usedCosmic &&
      s.buffs.cosmicSteadyHand === 0 &&
      rem.remProgEffMax > 200
    ) {
      add("コスモステディハンド");
    }
    if (durabilityRemaining <= 30) {
      if (s.buffs.manipulation === 0) add("マニピュレーション");
      if (s.buffs.wasteNot === 0) {
        add("倹約");
        add("長期倹約");
      }
    }
    if (s.cumulative >= perfectMendAt) add("パーフェクトメンド");
    if (s.cumulative >= mastersMendAt && s.cumulative < 55) {
      add("マスターズメンド");
    }
    add("作業");
    add("模範作業");
    if (s.buffs.wasteNot === 0) add("倹約作業");
    add("下地作業");
    add("精密作業");
    if (s.buffs.heartAndSoul) add("集中作業");
    if (s.buffs.cosmicSteadyHand > 0) add("突貫作業");
    return filterSharedCandidates(ctx, out);
  }

  if (s.buffs.veneration === 0 && rem.remProgEffMax > 200) {
    add("ヴェネレーション");
  }
  if (s.buffs.innovation === 0) add("イノベーション");
  if (s.buffs.greatStrides === 0 && s.inner >= 5) add("グレートストライド");
  if (s.buffs.manipulation === 0) add("マニピュレーション");
  if (s.buffs.wasteNot === 0) {
    add("倹約");
    add("長期倹約");
  }
  if (!s.usedTrained && !s.buffs.trainedPerfection) add("匠の絶技");
  if (
    ctx.options.allowCosmicSteadyHand &&
    !s.usedCosmic &&
    s.buffs.cosmicSteadyHand === 0 &&
    !s.buffs.expedience &&
    (rem.remProgEffMax > 200 || rem.remQualEffMax > 150)
  ) {
    add("コスモステディハンド");
  }
  if (s.cumulative >= perfectMendAt) add("パーフェクトメンド");
  if (s.cumulative >= mastersMendAt && s.cumulative < 55) {
    add("マスターズメンド");
  }
  if (ctx.options.allowMeister) {
    if (!s.usedQuickInno && s.buffs.innovation === 0) {
      add("クイックイノベーション");
    }
    if (!s.usedHeartSoul && !s.buffs.heartAndSoul) add("一心不乱");
  }
  if (s.buffs.heartAndSoul) {
    if (s.cpTotal >= 20) add("秘訣");
    add("集中加工");
    add("集中作業");
  }
  if (finalAppraisalUseful) add("最終確認");

  // Progress actions. 作業 (efficiency 120, CP 0) is always a candidate
  // here: fine progress control is how the window is threaded when the
  // recipes' required progress values are close but not equal.
  add("作業");
  add("模範作業");
  if (s.buffs.wasteNot === 0) add("倹約作業");
  // 下地作業 halved for the smallest-durability recipe is rarely useful
  // while quality work remains, unless 最終確認 caps that recipe anyway.
  // The halving threshold is the actual cost after 倹約系 / 匠の絶技.
  const groundworkActualCost = s.buffs.trainedPerfection
    ? 0
    : s.buffs.wasteNot > 0
      ? 10
      : 20;
  if (
    durabilityRemaining >= groundworkActualCost ||
    s.buffs.finalAppraisal > 0
  ) {
    add("下地作業");
  }
  add("精密作業");
  if (s.buffs.cosmicSteadyHand > 0) add("突貫作業");

  // Quality actions (same restrictions as the single-recipe search).
  add("加工");
  if (s.prevSkillName === "加工") add("中級加工");
  if (s.prevSkillName === "中級加工" || s.prevSkillName === "経過観察") {
    add("上級加工");
  }
  if (s.buffs.wasteNot === 0) add("倹約加工");
  if (durabilityRemaining >= 20 || s.buffs.trainedPerfection) {
    add("下地加工");
  }
  if (s.prevSkillName === "加工") add("洗練加工");
  if (s.inner >= 10) add("匠の神業");
  if (s.inner >= 5) add("ビエルゴの祝福");
  if (s.buffs.cosmicSteadyHand > 0) {
    if (s.buffs.expedience) add("デアリングタッチ");
    else add("ヘイスティタッチ");
  }
  return filterSharedCandidates(ctx, out);
}

function filterSharedCandidates(ctx: SharedContext, out: string[]): string[] {
  // Round 10: the permission predicate is static per context, so it
  // is precomputed once into a Set (mirrors Round 9 C).
  let allowed = ctx.allowedSharedNames;
  if (!allowed) {
    allowed = new Set(
      [...ctx.byName.keys()].filter(
        (name) =>
          !EXCLUDED.has(name) &&
          (ctx.options.allowMeister || !MEISTER.has(name)) &&
          (ctx.options.allowCosmicSteadyHand ||
            (name !== "コスモステディハンド" && !SUCCESS_RATE.has(name))),
      ),
    );
    ctx.allowedSharedNames = allowed;
  }
  return out.filter((name) => allowed.has(name));
}

/** One transition, mirroring calc.ts simulateCore per recipe. Null =
 *  dead end (CP over, a recipe completes before every quality target is
 *  met, a non-progress action after the first completion, more wasted
 *  lines than the tail-overrun allowance, or durability failure on a
 *  recipe still crafting). A state where every recipe has completed
 *  with quality done is the solution; the caller detects it from the
 *  returned progress/quality. */
function sharedTransition(
  ctx: SharedContext,
  s: SharedState,
  skillName: string,
): SharedState | null {
  const skill = ctx.byName.get(skillName);
  if (!skill) return null;
  const buffs = s.buffs;
  const noTurn = NO_TURN.has(skillName);
  // After the first completion (tail overrun) only progress actions may
  // follow; candidate generation already restricts this, enforce here
  // too so no path can sneak a buff/quality action into the tail.
  if (s.completedAt.some((c) => c > 0) && skill.progressEff <= 0) {
    return null;
  }

  let cpCost = skill.cp;
  if (
    (skillName === "中級加工" && s.prevSkillName === "加工") ||
    (skillName === "上級加工" &&
      (s.prevSkillName === "中級加工" || s.prevSkillName === "経過観察"))
  ) {
    cpCost = Math.min(cpCost, 18);
  }
  if (skillName === "秘訣") cpCost = -Math.min(20, s.cpTotal);
  const cpTotal = s.cpTotal + cpCost;
  if (cpTotal > ctx.stats.cp) return null;

  const progBuff =
    (buffs.muscle > 0 ? 1 : 0) + (buffs.veneration > 0 ? 0.5 : 0);
  const qualBuff =
    (buffs.greatStrides > 0 ? 1 : 0) + (buffs.innovation > 0 ? 0.5 : 0);
  const baseQualityEff =
    skillName === "ビエルゴの祝福" ? 100 + s.inner * 20 : skill.qualityEff;
  const qualityEff = baseQualityEff * (1 + qualBuff) * (1 + s.inner * 0.1);
  const consumesFinalAppraisal =
    buffs.finalAppraisal > 0 && skill.progressEff > 0;

  const progress: number[] = [];
  const quality: number[] = [];
  const completedAt = [...s.completedAt];
  let anyCompletedHere = false;
  let allCompleted = true;
  let qualityAllDone = true;
  ctx.recipes.forEach((r, i) => {
    const progBefore = s.progress[i] ?? 0;
    const qualBefore = s.quality[i] ?? 0;
    if ((s.completedAt[i] ?? 0) > 0) {
      // Already completed: this line is a wasted attempt for it.
      progress.push(progBefore);
      quality.push(qualBefore);
      if (qualBefore < r.neededQualityGain) qualityAllDone = false;
      return;
    }
    // 下地作業 halving is per recipe: remaining durability differs.
    // The comparison cost is the actual cost after 倹約系 / 匠の絶技.
    const groundworkActualCost = s.buffs.trainedPerfection
      ? 0
      : s.buffs.wasteNot > 0
        ? skill.durability / 2
        : skill.durability;
    const groundworkHalved =
      skillName === "下地作業" &&
      skill.durability > 0 &&
      r.input.durabilityMax - s.cumulative < groundworkActualCost;
    const progressEff =
      skill.progressEff * (groundworkHalved ? 0.5 : 1) * (1 + progBuff);
    let progressGain = Math.floor((r.progressUnit * progressEff) / 100);
    // 最終確認 caps each recipe at its own required progress - 1.
    if (
      consumesFinalAppraisal &&
      progBefore + progressGain >= r.input.requiredProgress
    ) {
      progressGain = Math.max(0, r.input.requiredProgress - 1 - progBefore);
    }
    const progAfter = progBefore + progressGain;
    const qualAfter =
      qualBefore + Math.floor((r.qualityUnit * qualityEff) / 100);
    progress.push(progAfter);
    quality.push(qualAfter);
    const completedHere =
      progressGain > 0 && progAfter >= r.input.requiredProgress;
    if (completedHere) {
      anyCompletedHere = true;
      completedAt[i] = s.depth + 1;
    } else {
      allCompleted = false;
    }
    if (qualAfter < r.neededQualityGain) qualityAllDone = false;
  });
  // No recipe may complete before every quality target is met (the
  // quality phase must finish first). With tail overrun off, completion
  // is only acceptable as the final step for every recipe at once.
  if (anyCompletedHere && !qualityAllDone) return null;
  if (anyCompletedHere && !allCompleted && ctx.tailOverrun <= 0) {
    return null;
  }
  // Wasted-line budget: the earliest completer wastes every later line.
  // A non-solution state that has already spent the whole allowance can
  // never finish within it, so prune it now.
  const completionSteps = completedAt.filter((c) => c > 0);
  if (completionSteps.length > 0) {
    const wastedSoFar = s.depth + 1 - Math.min(...completionSteps);
    if (allCompleted ? wastedSoFar > ctx.tailOverrun : wastedSoFar >= ctx.tailOverrun) {
      return null;
    }
  }
  const solution = allCompleted && qualityAllDone;

  // Durability: cumulative consumption is common to the recipes still
  // crafting. A recipe's completing step is exempt, and lines after
  // its completion cost it nothing, so the failure check is per recipe
  // (not simply against the set's smallest durability).
  let durabilityCost = 0;
  let cumulativeAfterCost = s.cumulative;
  if (skill.fullRestore) {
    cumulativeAfterCost = 0;
    durabilityCost = -s.cumulative;
  } else if (skill.durability < 0) {
    cumulativeAfterCost = Math.max(0, s.cumulative + skill.durability);
    durabilityCost = cumulativeAfterCost - s.cumulative;
  } else {
    durabilityCost = buffs.trainedPerfection
      ? 0
      : buffs.wasteNot > 0
        ? skill.durability / 2
        : skill.durability;
    cumulativeAfterCost = s.cumulative + durabilityCost;
  }
  if (
    durabilityCost > 0 &&
    ctx.recipes.some(
      (r, i) =>
        (s.completedAt[i] ?? 0) === 0 &&
        (completedAt[i] ?? 0) === 0 &&
        cumulativeAfterCost >= r.input.durabilityMax,
    )
  ) {
    return null;
  }

  let cumulative = cumulativeAfterCost;
  if (!solution && !noTurn && buffs.manipulation > 0) {
    cumulative = Math.max(0, cumulativeAfterCost - 5);
  }

  const innerGain =
    skill.inner + (skillName === "洗練加工" && s.prevSkillName === "加工" ? 1 : 0);
  const inner =
    skillName === "ビエルゴの祝福" ? 0 : Math.min(10, s.inner + innerGain);

  let nextBuffs: BuffState;
  if (noTurn) {
    nextBuffs = {
      ...buffs,
      innovation:
        skillName === "クイックイノベーション"
          ? buffs.innovation > 0
            ? buffs.innovation
            : 1
          : buffs.innovation,
      heartAndSoul: skillName === "一心不乱" ? true : buffs.heartAndSoul,
      finalAppraisal: skillName === "最終確認" ? 5 : buffs.finalAppraisal,
    };
  } else {
    nextBuffs = {
      muscle:
        skillName === "確信" ? 5 : skill.progressEff > 0 ? 0 : dec(buffs.muscle),
      veneration: skillName === "ヴェネレーション" ? 4 : dec(buffs.veneration),
      innovation: skillName === "イノベーション" ? 4 : dec(buffs.innovation),
      greatStrides:
        skillName === "グレートストライド"
          ? 3
          : skill.qualityEff > 0
            ? 0
            : dec(buffs.greatStrides),
      manipulation:
        skillName === "マニピュレーション" ? 8 : dec(buffs.manipulation),
      wasteNot:
        skillName === "倹約"
          ? 4
          : skillName === "長期倹約"
            ? 8
            : dec(buffs.wasteNot),
      trainedPerfection:
        skillName === "匠の絶技"
          ? true
          : skill.durability > 0
            ? false
            : buffs.trainedPerfection,
      heartAndSoul: GOOD_ONLY.has(skillName) ? false : buffs.heartAndSoul,
      finalAppraisal: consumesFinalAppraisal ? 0 : dec(buffs.finalAppraisal),
      cosmicSteadyHand:
        skillName === "コスモステディハンド" ? 3 : dec(buffs.cosmicSteadyHand),
      expedience:
        skillName === "ヘイスティタッチ" && buffs.cosmicSteadyHand > 0,
    };
  }

  const next: SharedState = {
    parent: s,
    skillName,
    depth: s.depth + 1,
    cpTotal,
    progress,
    quality,
    completedAt,
    inner,
    cumulative,
    buffs: nextBuffs,
    turnsPassed: s.turnsPassed + (noTurn ? 0 : 1),
    prevSkillName: skillName,
    usedTrained: s.usedTrained || skillName === "匠の絶技",
    usedQuickInno: s.usedQuickInno || skillName === "クイックイノベーション",
    usedHeartSoul: s.usedHeartSoul || skillName === "一心不乱",
    usedCosmic: s.usedCosmic || skillName === "コスモステディハンド",
    timeSeconds: s.timeSeconds + waitSeconds(skill),
    score: 0,
  };
  next.score = ctx.skipScore ? 0 : sharedScore(ctx, next);
  return next;
}

function sharedScore(ctx: SharedContext, s: SharedState): number {
  // Same estimated-remaining-cost model as the single-recipe score, with
  // the remaining progress / quality taken in efficiency units from the
  // binding recipe (qualityCp = remQualEff / 9 and progressCp =
  // remProgEff / 15 are the single-recipe rates rewritten: remaining /
  // (unit * 0.09) with remaining / unit = efficiency / 100).
  const rem = sharedRemaining(ctx, s);
  const qualityCp = rem.remQualEffMax / 9;
  const progressCp = rem.remProgEffMax / 15;
  const durabilityNeeded = rem.remQualEffMax / 45 + rem.remProgEffMax / 50;
  const durabilityValue =
    Math.min(
      sharedActiveMinDurability(ctx, s) - s.cumulative,
      durabilityNeeded,
    ) * 1.4;

  const byregotEff = (100 + s.inner * 20) * (1 + s.inner * 0.1);
  const innerValue =
    ctx.options.linearInner === true
      ? linearInnerValue(s.inner, rem.remQualEffMax > 0)
      : s.inner <= 0 || rem.remQualEffMax <= 0
        ? 0
        : Math.min(qualityCp, ((byregotEff * 2.5 - 250) / 9) * 0.75);

  const b = s.buffs;
  let buffValue = 0;
  if (b.muscle > 0) buffValue += 20;
  if (b.veneration > 0) buffValue += 12 + 2 * b.veneration;
  if (b.innovation > 0 && rem.remQualEffMax > 0) {
    buffValue += (10 + 3 * b.innovation) * (1 + 0.05 * s.inner);
  }
  if (b.greatStrides > 0 && rem.remQualEffMax > 0) {
    buffValue += 18 + 2 * s.inner;
  }
  if (b.manipulation > 0) buffValue += 6 + 4 * b.manipulation;
  if (b.wasteNot > 0) buffValue += 8 + 3 * Math.min(b.wasteNot, 8);
  if (b.trainedPerfection) buffValue += 15;
  if (b.heartAndSoul) buffValue += 10;
  if (b.finalAppraisal > 0) buffValue += 5;
  if (b.cosmicSteadyHand > 0) buffValue += 10 + 6 * b.cosmicSteadyHand;
  if (b.expedience) buffValue += 8;

  // A progress spread beyond one big final action (efficiency ~540 with
  // ヴェネレーション) needs 最終確認 cycles: 2 steps per ~540 efficiency
  // of extra spread. Pricing that in keeps the beam from treating a
  // state that rushed the small recipe as equally good. Each allowed
  // wasted tail line widens the window by roughly one unbuffed
  // 下地作業 (efficiency 360), since the small recipe may complete that
  // many progress actions before the largest one.
  const spreadWindow = 540 + ctx.tailOverrun * 360;
  const spreadSteps =
    Math.max(0, rem.remProgEffMax - rem.remProgEffMin - spreadWindow) / 270;
  const estimatedRemainingSteps =
    rem.remQualEffMax / 320 +
    rem.remProgEffMax / 350 +
    spreadSteps +
    (rem.remQualEffMax > 0 && rem.remProgEffMax > 0 ? 4 : 1);

  const aggressive = ctx.options.aggressiveSteps === true;
  const stepWeight = aggressive ? 12 : 4;
  const creditScale = aggressive ? 3 : 1;
  let estimatedTotal =
    s.cpTotal +
    qualityCp +
    progressCp -
    creditScale * (durabilityValue + innerValue + buffValue) +
    stepWeight * (s.depth + estimatedRemainingSteps);
  return -estimatedTotal;
}

function sharedSignature(s: SharedState): string {
  const b = s.buffs;
  const prev =
    s.prevSkillName === "加工" ||
    s.prevSkillName === "中級加工" ||
    s.prevSkillName === "経過観察"
      ? s.prevSkillName
      : "";
  return [
    s.progress.join("."),
    s.quality.join("."),
    s.completedAt.join("."),
    s.inner,
    s.cumulative,
    b.muscle,
    b.veneration,
    b.innovation,
    b.greatStrides,
    b.manipulation,
    b.wasteNot,
    b.trainedPerfection ? 1 : 0,
    b.heartAndSoul ? 1 : 0,
    b.finalAppraisal,
    s.turnsPassed > 0 ? 1 : 0,
    prev,
    s.usedTrained ? 1 : 0,
    s.usedQuickInno ? 1 : 0,
    s.usedHeartSoul ? 1 : 0,
    b.cosmicSteadyHand,
    b.expedience ? 1 : 0,
    s.usedCosmic ? 1 : 0,
  ].join(",");
}

// --- Round 10 (2026-12-22): numeric dedup keys for the shared beam ---
// sharedSignature() builds three array joins plus a 22-field join per
// generated candidate. The dedup only needs an injective key, so the
// same fields are hashed into two 32-bit imul hashes and collisions
// (astronomically rare, and harmless) are resolved by an exact
// field-by-field equality check inside each hash bucket.
function sharedPrevCat(s: SharedState): string {
  return s.prevSkillName === "加工" ||
    s.prevSkillName === "中級加工" ||
    s.prevSkillName === "経過観察"
    ? s.prevSkillName
    : "";
}
function sharedSigHash(s: SharedState): [number, number] {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x27d4eb2f | 0;
  const mix = (v: number) => {
    h1 = Math.imul(h1 ^ (v | 0), 0x01000193);
    const w = ((v | 0) + 0x9e3779b9) | 0;
    h2 = Math.imul(h2 ^ w, 0x85ebca6b);
  };
  const n = s.progress.length;
  for (let i = 0; i < n; i++) {
    mix(s.progress[i] ?? 0);
    mix(s.quality[i] ?? 0);
    mix(s.completedAt[i] ?? 0);
  }
  mix(s.inner);
  mix(s.cumulative);
  const b = s.buffs;
  mix(b.muscle);
  mix(b.veneration);
  mix(b.innovation);
  mix(b.greatStrides);
  mix(b.manipulation);
  mix(b.wasteNot);
  mix(b.trainedPerfection ? 1 : 0);
  mix(b.heartAndSoul ? 1 : 0);
  mix(b.finalAppraisal);
  mix(s.turnsPassed > 0 ? 1 : 0);
  const prev = sharedPrevCat(s);
  mix(prev === "加工" ? 1 : prev === "中級加工" ? 2 : prev === "経過観察" ? 3 : 0);
  mix(s.usedTrained ? 1 : 0);
  mix(s.usedQuickInno ? 1 : 0);
  mix(s.usedHeartSoul ? 1 : 0);
  mix(b.cosmicSteadyHand);
  mix(b.expedience ? 1 : 0);
  mix(s.usedCosmic ? 1 : 0);
  return [h1, h2];
}
function sharedSigEqual(a: SharedState, b: SharedState): boolean {
  if (a.inner !== b.inner || a.cumulative !== b.cumulative) return false;
  const n = a.progress.length;
  if (n !== b.progress.length) return false;
  for (let i = 0; i < n; i++) {
    if (
      a.progress[i] !== b.progress[i] ||
      a.quality[i] !== b.quality[i] ||
      a.completedAt[i] !== b.completedAt[i]
    )
      return false;
  }
  const x = a.buffs, y = b.buffs;
  return (
    x.muscle === y.muscle &&
    x.veneration === y.veneration &&
    x.innovation === y.innovation &&
    x.greatStrides === y.greatStrides &&
    x.manipulation === y.manipulation &&
    x.wasteNot === y.wasteNot &&
    x.trainedPerfection === y.trainedPerfection &&
    x.heartAndSoul === y.heartAndSoul &&
    x.finalAppraisal === y.finalAppraisal &&
    x.cosmicSteadyHand === y.cosmicSteadyHand &&
    x.expedience === y.expedience &&
    (a.turnsPassed > 0) === (b.turnsPassed > 0) &&
    sharedPrevCat(a) === sharedPrevCat(b) &&
    a.usedTrained === b.usedTrained &&
    a.usedQuickInno === b.usedQuickInno &&
    a.usedHeartSoul === b.usedHeartSoul &&
    a.usedCosmic === b.usedCosmic
  );
}
interface SharedDedup {
  add(next: SharedState): void;
  values(): SharedState[];
}
function makeSharedDedup(): SharedDedup {
  const outer = new Map<number, Map<number, SharedState[]>>();
  return {
    add(next) {
      const [h1, h2] = sharedSigHash(next);
      let inner = outer.get(h1);
      if (!inner) {
        inner = new Map<number, SharedState[]>();
        outer.set(h1, inner);
      }
      let bucket = inner.get(h2);
      if (!bucket) {
        bucket = [];
        inner.set(h2, bucket);
      }
      for (let i = 0; i < bucket.length; i++) {
        const existing = bucket[i] as SharedState;
        if (sharedSigEqual(existing, next)) {
          if (
            next.cpTotal < existing.cpTotal ||
            (next.cpTotal === existing.cpTotal &&
              next.timeSeconds < existing.timeSeconds)
          ) {
            bucket[i] = next;
          }
          return;
        }
      }
      bucket.push(next);
    },
    values: () => {
      const out: SharedState[] = [];
      for (const inner of outer.values()) {
        for (const bucket of inner.values()) {
          for (const s of bucket) out.push(s);
        }
      }
      return out;
    },
  };
}

function sharedBucketKey(ctx: SharedContext, s: SharedState): string {
  // Worst-recipe ratios (the binding side) plus the progress spread, so
  // states that are balanced across recipes and states that rushed one
  // recipe both survive.
  let minProgRatio = 1;
  let maxProgRatio = 0;
  let minQualRatio = 1;
  ctx.recipes.forEach((r, i) => {
    const progRatio = Math.min(
      1,
      (s.progress[i] ?? 0) / r.input.requiredProgress,
    );
    minProgRatio = Math.min(minProgRatio, progRatio);
    maxProgRatio = Math.max(maxProgRatio, progRatio);
    if (r.neededQualityGain > 0) {
      minQualRatio = Math.min(
        minQualRatio,
        Math.min(1, (s.quality[i] ?? 0) / r.neededQualityGain),
      );
    }
  });
  const pBucket = Math.min(9, Math.floor(minProgRatio * 10));
  const qBucket = Math.min(9, Math.floor(minQualRatio * 10));
  const spreadBucket = Math.min(
    3,
    Math.floor((maxProgRatio - minProgRatio) * 4),
  );
  const innerBand =
    s.inner >= 10 ? 4 : s.inner >= 8 ? 3 : s.inner >= 5 ? 2 : s.inner >= 1 ? 1 : 0;
  const cumBucket = Math.min(3, Math.floor(s.cumulative / 20));
  // Tail-overrun states (some recipes already completed) compete with
  // states that held every recipe back; keep both kinds alive.
  const doneBucket = Math.min(3, s.completedAt.filter((c) => c > 0).length);
  return `${pBucket}|${qBucket}|${spreadBucket}|${innerBand}|${cumBucket}|${doneBucket}`;
}

function sharedReconstruct(s: SharedState): string[] {
  const steps: string[] = [];
  let cur: SharedState | null = s;
  while (cur && cur.skillName !== "") {
    steps.push(cur.skillName);
    cur = cur.parent;
  }
  return steps.reverse();
}

function sharedIsSolution(ctx: SharedContext, s: SharedState): boolean {
  return ctx.recipes.every(
    (r, i) =>
      (s.progress[i] ?? 0) >= r.input.requiredProgress &&
      (s.quality[i] ?? 0) >= r.neededQualityGain,
  );
}

/** Verify a step sequence against every recipe with simulate() and
 *  collect the per-recipe figures the UI shows (reached values at the
 *  completing step, quality overshoot, durability slack, progress
 *  headroom before completion, completion step and wasted lines).
 *  simulate() keeps counting after completion, so reached progress /
 *  quality are read at the completing step, not from the totals, and
 *  warnings after completion (wasted attempts in game) are dropped. */
export function analyzeShared(
  steps: string[],
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  allowCosmicSteadyHand: boolean,
): SharedRecipeAnalysis[] {
  return recipes.map((r) => {
    const sim = simulate(
      {
        cp: stats.cp,
        craftsmanship: stats.craftsmanship,
        control: stats.control,
        durabilityMax: r.durabilityMax,
        requiredProgress: r.requiredProgress,
        requiredQuality: r.requiredQuality,
        cosmicSteadyHandAllowed: allowCosmicSteadyHand,
      },
      r.difficulty,
      skills,
      steps,
    );
    const completing =
      sim.completeStep === null
        ? undefined
        : sim.steps.find((st) => st.index === (sim.completeStep ?? 0) - 1);
    const last = sim.steps[sim.steps.length - 1];
    const reachedProgress = completing
      ? completing.progressTotal
      : sim.totalProgress;
    const reachedQualityGain = completing
      ? completing.qualityTotal
      : sim.totalQuality;
    const progressBeforeCompleting = completing
      ? completing.progressTotal - completing.progressGain
      : last
        ? last.progressTotal - last.progressGain
        : 0;
    return {
      name: r.name,
      progressUnit: sim.progressUnit,
      qualityUnit: sim.qualityUnit,
      reachedProgress,
      requiredProgress: r.requiredProgress,
      progressOver: reachedProgress - r.requiredProgress,
      headroomBeforeFinal: r.requiredProgress - progressBeforeCompleting,
      reachedQuality: reachedQualityGain + r.initialQuality,
      requiredQuality: r.requiredQuality,
      qualityOver:
        reachedQualityGain + r.initialQuality - r.requiredQuality,
      durabilityMax: r.durabilityMax,
      requiredDurability: sim.requiredDurability,
      durabilitySlack:
        sim.requiredDurability === null
          ? null
          : r.durabilityMax - sim.requiredDurability,
      completeStep: sim.completeStep,
      wastedSteps:
        sim.completeStep === null ? null : steps.length - sim.completeStep,
      failStep: sim.failStep,
      warnings: sim.steps
        .filter(
          (st) =>
            sim.completeStep === null || st.index < sim.completeStep,
        )
        .flatMap((st) => st.warnings),
    };
  });
}

/** A shared sequence is valid when every recipe completes (the last
 *  completion exactly at the final step, so no line is wasted for
 *  everyone), each recipe's wasted lines fit the tail-overrun
 *  allowance, everything after the first completion is a progress
 *  action, and no recipe fails, misses quality, or warns up to its
 *  completing step. With allowance 0 this is the old rule: every
 *  recipe completes at the final step. */
function sharedAnalysisValid(
  analysis: SharedRecipeAnalysis[],
  steps: string[],
  tailOverrunAllowed: number,
  skills: SkillDef[],
): boolean {
  if (analysis.length === 0 || steps.length === 0) return false;
  const completeSteps = analysis.map((a) => a.completeStep);
  if (completeSteps.some((c) => c === null)) return false;
  const numericSteps = completeSteps.filter(
    (c): c is number => c !== null,
  );
  if (Math.max(...numericSteps) !== steps.length) return false;
  const earliest = Math.min(...numericSteps);
  if (steps.length - earliest > tailOverrunAllowed) return false;
  const byName = new Map(skills.map((sk) => [sk.name, sk]));
  for (let i = earliest; i < steps.length; i++) {
    const skill = byName.get(steps[i] ?? "");
    if (!skill || skill.progressEff <= 0) return false;
  }
  return analysis.every(
    (a) =>
      a.failStep === null &&
      a.qualityOver >= 0 &&
      a.warnings.length === 0 &&
      (a.wastedSteps ?? Infinity) <= tailOverrunAllowed,
  );
}

/** Local improvement for a shared solution, mirroring improveSolution:
 *  step removal / single-step replacement, valid only when every recipe
 *  still completes within the tail-overrun allowance (the last
 *  completion at the final step, progress actions only after the first
 *  completion) with quality met and no warnings. */
function improveSharedSolution(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  initialSteps: string[],
  options: SharedSearchOptions,
): { steps: string[]; totalCp: number; timeSeconds: number } {
  const byName = new Map(skills.map((sk) => [sk.name, sk]));
  const evaluate = (steps: string[]) => {
    const analysis = analyzeShared(
      steps,
      recipes,
      stats,
      skills,
      options.allowCosmicSteadyHand,
    );
    // CP is recipe-independent; read it from any single simulation.
    const first = recipes[0];
    const sim = first
      ? simulate(
          {
            cp: stats.cp,
            craftsmanship: stats.craftsmanship,
            control: stats.control,
            durabilityMax: first.durabilityMax,
            requiredProgress: first.requiredProgress,
            requiredQuality: first.requiredQuality,
            cosmicSteadyHandAllowed: options.allowCosmicSteadyHand,
          },
          first.difficulty,
          skills,
          steps,
          { skipRequiredDurability: true },
        )
      : null;
    const totalCp = sim?.totalCp ?? 0;
    const timeSeconds = steps.reduce((sum, name) => {
      const sk = byName.get(name);
      return sum + (sk ? waitSeconds(sk) : 2);
    }, 0);
    const valid =
      sharedAnalysisValid(
        analysis,
        steps,
        Math.max(0, Math.min(5, Math.trunc(options.tailOverrunAllowed ?? 0))),
        skills,
      ) && totalCp <= stats.cp;
    return { valid, totalCp, timeSeconds, value: steps.length * 10000 + totalCp };
  };

  let steps = [...initialSteps];
  let current = evaluate(steps);
  const replacements = skills
    .map((sk) => sk.name)
    .filter(
      (name) =>
        !EXCLUDED.has(name) &&
        (options.allowMeister || !MEISTER.has(name)) &&
        (options.allowCosmicSteadyHand ||
          (name !== "コスモステディハンド" && !SUCCESS_RATE.has(name))),
    );
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let i = 0; i < steps.length; i++) {
      const trial = steps.filter((_, j) => j !== i);
      const ev = evaluate(trial);
      if (ev.valid && ev.value < current.value) {
        steps = trial;
        current = ev;
        improved = true;
        i--;
      }
    }
    for (let i = 0; i < steps.length; i++) {
      for (const name of replacements) {
        if (name === steps[i]) continue;
        const trial = [...steps];
        trial[i] = name;
        const ev = evaluate(trial);
        if (ev.valid && ev.value < current.value) {
          steps = trial;
          current = ev;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return { steps, totalCp: current.totalCp, timeSeconds: current.timeSeconds };
}

export interface SharedSetResult {
  found: boolean;
  steps: string[];
  totalCp: number;
  timeSeconds: number;
  explored: number;
  closest: SharedGroupResult["closest"];
}

/** Beam search for one exact set of recipes (fewest steps). The
 *  normal / deep / aggressive / linear passes are
 *  independent and run in parallel through the worker pool, keeping
 *  the best result, for the same reasons as in searchMacro. */
async function searchSharedSet(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  options: SharedSearchOptions,
  cancelled?: () => boolean,
): Promise<SharedSetResult> {
  const labelPrefix = options.progressLabel
    ? `${options.progressLabel}：`
    : "";
  const pass = (
    label: string,
    passOptions: SharedSearchOptions,
  ): SearchTask => ({
    kind: "sharedSetCore",
    label: `${labelPrefix}${label}`,
    recipes,
    stats,
    skills,
    options: { ...passOptions, onAggregateProgress: undefined },
  });
  const extraPasses = !options.aggressiveSteps && !options.linearInner;
  const tasks: SearchTask[] = [
    pass("通常評価", {
      ...options,
      deepSearch: false,
      linearInner: false,
    }),
  ];
  if (options.deepSearch) {
    tasks.push(
      pass("深掘りモード", {
        ...options,
        linearInner: false,
      }),
    );
  }
  const aggressiveIndex =
    extraPasses && options.aggressiveSearch !== false ? tasks.length : -1;
  if (aggressiveIndex >= 0) {
    tasks.push(
      pass("積極評価", {
        ...options,
        deepSearch: false,
        aggressiveSteps: true,
        linearInner: false,
      }),
    );
  }
  const linearIndex = aggressiveIndex >= 0 ? tasks.length : -1;
  if (linearIndex >= 0) {
    tasks.push(
      pass("線形評価", {
        ...options,
        deepSearch: false,
        linearInner: true,
      }),
    );
  }
  let setWorkers = 1;
  const results = await runSearchTasks<SharedSetResult>(tasks, {
    maxWorkers: options.maxParallelWorkers,
    workerCap: options.parallelBoost ? BOOSTED_WORKER_CAP : undefined,
    cancelled,
    onAggregate: (a) => {
      setWorkers = a.workers;
      options.onAggregateProgress?.({
        explored: a.explored,
        activeTasks: a.activeTasks,
        workers: a.workers,
      });
    },
  });
  const normal = results[0] as SharedSetResult;
  const deep = options.deepSearch ? (results[1] as SharedSetResult) : null;
  let standard = normal;
  if (deep && normal) {
    if (!deep.found) {
      standard = normal;
    } else if (!normal.found) {
      standard = deep;
    } else {
      const deepBetter =
        deep.steps.length < normal.steps.length ||
        (deep.steps.length === normal.steps.length &&
          deep.totalCp <= normal.totalCp);
      standard = deepBetter ? deep : normal;
    }
  }
  let adopted: SharedSetResult | null = standard;
  const consider = (candidate: SharedSetResult): boolean => {
    if (
      candidate.found &&
      (!adopted ||
        !adopted.found ||
        candidate.steps.length < adopted.steps.length ||
        (candidate.steps.length === adopted.steps.length &&
          candidate.totalCp < adopted.totalCp))
    ) {
      adopted = candidate;
      return true;
    }
    return false;
  };
  if (aggressiveIndex >= 0) {
    consider(results[aggressiveIndex] as SharedSetResult);
  }
  if (linearIndex >= 0) {
    consider(results[linearIndex] as SharedSetResult);
  }
  if (!adopted) {
    adopted = results[0] as SharedSetResult;
  }
  // 共用DFS改善パス (v2.0, measured in v2-shared-experiments.md):
  // joint DFS targeting best-1 steps for all recipes at once,
  // iterated like the single pass (max DFS_IMPROVE_MAX_ITERATIONS,
  // per-iteration DFS_IMPROVE_NODE_BUDGET). A found sequence is
  // verified per recipe (analyzeShared validity, same gate as
  // trySet) and trimmed with improveSharedSolution before adoption;
  // budget exhaustion keeps the incumbent, so this never worsens
  // the result. Measured: set B total steps -2 at +2.2% explored,
  // set A unchanged at +4.1%.
  let sharedDfsExplored = 0;
  if (adopted.found && recipes.length >= 2) {
    const ctx = sharedContext(recipes, stats, skills, options);
    // Round 10: this ctx feeds only the shared DFS pass and validity
    // checks; nothing there reads SharedState.score.
    ctx.skipScore = true;
    // Progress for the shared DFS phase, mirroring searchMacro's
    // improvement-phase reports (phase name, target, explored so
    // far; throttled, forced at iteration boundaries, with a paint
    // yield before each synchronous block).
    const beamExplored = results.reduce((sum, r) => sum + r.explored, 0);
    let lastSharedPhaseEmitAt = 0;
    const emitSharedDfsProgress = (
      target: number,
      liveTotal: number,
      force = false,
    ): void => {
      if (!options.onAggregateProgress) return;
      const now = performance.now();
      if (!force && now - lastSharedPhaseEmitAt < 500) return;
      lastSharedPhaseEmitAt = now;
      const detail = `目標${target}手／${liveTotal.toLocaleString()}通りを評価（上限${DFS_IMPROVE_NODE_BUDGET.toLocaleString()}通り）`;
      options.onAggregateProgress({
        explored: beamExplored + liveTotal,
        activeTasks: [
          {
            label: `${labelPrefix}改善パス`,
            depth: 0,
            beamSize: 0,
            explored: liveTotal,
            detail,
          },
        ],
        workers: setWorkers,
      });
    };
    for (let iter = 0; iter < DFS_IMPROVE_MAX_ITERATIONS; iter++) {
      if (cancelled?.()) break;
      const target = adopted.steps.length - 1;
      if (target < 1) break;
      const dfsBase = sharedDfsExplored;
      emitSharedDfsProgress(target, dfsBase, true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const outcome = sharedDfsImproveTarget(
        ctx,
        target,
        DFS_IMPROVE_NODE_BUDGET,
        cancelled,
        (expanded) => emitSharedDfsProgress(target, dfsBase + expanded),
      );
      sharedDfsExplored += outcome.expanded;
      if (!outcome.found) break;
      const seq = sharedReconstruct(outcome.found);
      const analysis = analyzeShared(
        seq,
        recipes,
        stats,
        skills,
        options.allowCosmicSteadyHand,
      );
      if (!sharedAnalysisValid(analysis, seq, ctx.tailOverrun, skills)) break;
      const improved = improveSharedSolution(recipes, stats, skills, seq, options);
      if (improved.steps.length >= adopted.steps.length) break;
      adopted = {
        ...adopted,
        found: true,
        steps: improved.steps,
        totalCp: improved.totalCp,
        timeSeconds: improved.timeSeconds,
        closest: null,
      };
    }
  }
  return {
    ...adopted,
    explored:
      results.reduce((sum, r) => sum + r.explored, 0) + sharedDfsExplored,
  };
}

// --- Round 28 (stage 4): flat shared beam core -------------------------
// searchSharedSetCoreFlat mirrors searchSharedSetCore the same way
// searchMacroCoreFlat mirrors searchMacroCore. Shared states carry
// per-recipe arrays, so the row layout extends the FS_STRIDE base:
//   slots 0..23  — same O_* offsets (O_PROG/O_QUAL unused, kept 0)
//   24 + i       — progress[i]
//   24 + R + i   — quality[i]
//   24 + 2R + i  — completedAt[i]
// with R = recipe count and stride SS = 24 + 3R, fixed per context.

interface SharedFlatCtx {
  F: FlatSkills;
  R: number;
  SS: number;
  reqProg: Float64Array;
  needQual: Float64Array;
  progUnit: Float64Array;
  qualUnit: Float64Array;
  durMax: Float64Array;
}

const sharedFlatCtxCache = new WeakMap<SharedContext, SharedFlatCtx>();

function sharedFlatCtxFor(sctx: SharedContext): SharedFlatCtx {
  const hit = sharedFlatCtxCache.get(sctx);
  if (hit) return hit;
  // FlatSkills built from the shared context (same builder logic as
  // flatSkillsFor, but SharedContext carries its options directly).
  const names = [...sctx.byName.keys()];
  const n = names.length;
  const F: FlatSkills = {
    names,
    idOf: new Map(names.map((name, i) => [name, i] as [string, number])),
    cp: new Float64Array(n),
    progEff: new Float64Array(n),
    qualEff: new Float64Array(n),
    dur: new Float64Array(n),
    inner: new Float64Array(n),
    fullRestore: new Uint8Array(n),
    wait: new Float64Array(n),
    noTurn: new Uint8Array(n),
    goodOnly: new Uint8Array(n),
    idKakou: -1, idChuukyuu: -1, idJoukyuu: -1, idKeika: -1,
    idHiketsu: -1, idGroundwork: -1, idByregot: -1, idSenshin: -1,
    idMuscle: -1, idVen: -1, idInnov: -1, idGS: -1, idManip: -1,
    idWaste: -1, idWaste2: -1, idTrained: -1, idQuickInno: -1,
    idHeartSoul: -1, idFinalAppraisal: -1, idCosmic: -1, idHasty: -1,
    idShinka: -1, idPerfectMend: -1, idMastersMend: -1, idSagyou: -1,
    idMohan: -1, idSetsuyakuSagyou: -1, idSeimitsu: -1,
    idShuuchuuKakou: -1, idShuuchuuSagyou: -1, idSetsuyakuKakou: -1,
    idGroundworkKakou: -1, idKamiwaza: -1, idDaring: -1, idTokkan: -1,
    allowed: new Uint8Array(n), allowedRelax: new Uint8Array(n),
  };
  const id = (name: string): number => F.idOf.get(name) ?? -1;
  names.forEach((name, i) => {
    const sk = sctx.byName.get(name) as SkillDef;
    F.cp[i] = sk.cp;
    F.progEff[i] = sk.progressEff;
    F.qualEff[i] = sk.qualityEff;
    F.dur[i] = sk.durability;
    F.inner[i] = sk.inner;
    F.fullRestore[i] = sk.fullRestore ? 1 : 0;
    F.wait[i] = sk.waitSeconds;
    F.noTurn[i] = NO_TURN.has(name) ? 1 : 0;
    F.goodOnly[i] = GOOD_ONLY.has(name) ? 1 : 0;
  });
  F.idKakou = id("加工");
  F.idChuukyuu = id("中級加工");
  F.idJoukyuu = id("上級加工");
  F.idKeika = id("経過観察");
  F.idHiketsu = id("秘訣");
  F.idGroundwork = id("下地作業");
  F.idByregot = id("ビエルゴの祝福");
  F.idSenshin = id("洗練加工");
  F.idMuscle = id("確信");
  F.idVen = id("ヴェネレーション");
  F.idInnov = id("イノベーション");
  F.idGS = id("グレートストライド");
  F.idManip = id("マニピュレーション");
  F.idWaste = id("倹約");
  F.idWaste2 = id("長期倹約");
  F.idTrained = id("匠の絶技");
  F.idQuickInno = id("クイックイノベーション");
  F.idHeartSoul = id("一心不乱");
  F.idFinalAppraisal = id("最終確認");
  F.idCosmic = id("コスモステディハンド");
  F.idHasty = id("ヘイスティタッチ");
  F.idShinka = id("真価");
  F.idPerfectMend = id("パーフェクトメンド");
  F.idMastersMend = id("マスターズメンド");
  F.idSagyou = id("作業");
  F.idMohan = id("模範作業");
  F.idSetsuyakuSagyou = id("倹約作業");
  F.idSeimitsu = id("精密作業");
  F.idShuuchuuKakou = id("集中加工");
  F.idShuuchuuSagyou = id("集中作業");
  F.idSetsuyakuKakou = id("倹約加工");
  F.idGroundworkKakou = id("下地加工");
  F.idKamiwaza = id("匠の神業");
  F.idDaring = id("デアリングタッチ");
  F.idTokkan = id("突貫作業");
  names.forEach((name, i) => {
    const base =
      (sctx.options.allowMeister || !MEISTER.has(name)) &&
      (sctx.options.allowCosmicSteadyHand ||
        (name !== "コスモステディハンド" && !SUCCESS_RATE.has(name)));
    F.allowedRelax[i] = base && (!EXCLUDED.has(name) || name === "経過観察") ? 1 : 0;
    F.allowed[i] = base && !EXCLUDED.has(name) ? 1 : 0;
  });
  const R = sctx.recipes.length;
  const S: SharedFlatCtx = {
    F,
    R,
    SS: 24 + 3 * R,
    reqProg: new Float64Array(R),
    needQual: new Float64Array(R),
    progUnit: new Float64Array(R),
    qualUnit: new Float64Array(R),
    durMax: new Float64Array(R),
  };
  sctx.recipes.forEach((r, i) => {
    S.reqProg[i] = r.input.requiredProgress;
    S.needQual[i] = r.neededQualityGain;
    S.progUnit[i] = r.progressUnit;
    S.qualUnit[i] = r.qualityUnit;
    S.durMax[i] = r.input.durabilityMax;
  });
  sharedFlatCtxCache.set(sctx, S);
  return S;
}

function sharedActiveMinDurabilityFlat(
  sctx: SharedContext, S: SharedFlatCtx, A: Float64Array, o: number,
): number {
  let min = Infinity;
  for (let i = 0; i < S.R; i++) {
    if ((A[o + 24 + 2 * S.R + i] as number) === 0) {
      min = Math.min(min, S.durMax[i] as number);
    }
  }
  return min === Infinity ? sctx.minDurability : min;
}

function sharedRemainingFlat(
  S: SharedFlatCtx, A: Float64Array, o: number,
): { remProgEffMax: number; remProgEffMin: number; remQualEffMax: number; qualityDone: boolean } {
  let remProgEffMax = 0;
  let remProgEffMin = Infinity;
  let remQualEffMax = 0;
  for (let i = 0; i < S.R; i++) {
    if ((A[o + 24 + 2 * S.R + i] as number) > 0) continue;
    const prog = A[o + 24 + i] as number;
    const qual = A[o + 24 + S.R + i] as number;
    const remProgEff =
      (S.progUnit[i] as number) > 0
        ? (((S.reqProg[i] as number) - prog) / (S.progUnit[i] as number)) * 100
        : 0;
    remProgEffMax = Math.max(remProgEffMax, remProgEff);
    remProgEffMin = Math.min(remProgEffMin, remProgEff);
    if ((S.qualUnit[i] as number) > 0) {
      remQualEffMax = Math.max(
        remQualEffMax,
        (Math.max(0, (S.needQual[i] as number) - qual) / (S.qualUnit[i] as number)) * 100,
      );
    }
  }
  return {
    remProgEffMax,
    remProgEffMin: remProgEffMin === Infinity ? 0 : remProgEffMin,
    remQualEffMax,
    qualityDone: remQualEffMax <= 0,
  };
}

/** Slot-reading twin of sharedCandidateActions(): writes skill IDs
 *  into buf, returns the count. The permission filter is F.allowed
 *  (identical set to filterSharedCandidates' allowedSharedNames). */
function sharedCandidateActionsFlat(
  sctx: SharedContext, S: SharedFlatCtx, A: Float64Array, slot: number, buf: Int32Array,
): number {
  const F = S.F;
  const o = slot * S.SS;
  const rem = sharedRemainingFlat(S, A, o);
  const activeMinDurability = sharedActiveMinDurabilityFlat(sctx, S, A, o);
  const cumulative = A[o + O_CUM] as number;
  const durabilityRemaining = activeMinDurability - cumulative;
  const inner = A[o + O_INNER] as number;
  const cpTotal = A[o + O_CP] as number;
  const turnsPassed = A[o + O_TURNS] as number;
  const prevId = A[o + O_SKILL] as number;
  const bVen = A[o + O_BVEN] as number;
  const bInnov = A[o + O_BINNOV] as number;
  const bGS = A[o + O_BGS] as number;
  const bManip = A[o + O_BMANIP] as number;
  const bWaste = A[o + O_BWASTE] as number;
  const bTP = A[o + O_BTP] as number;
  const bHS = A[o + O_BHS] as number;
  const bFA = A[o + O_BFA] as number;
  const bCSH = A[o + O_BCSH] as number;
  const bExp = A[o + O_BEXP] as number;
  const usedTrained = (A[o + O_UT] as number) === 1;
  const usedQuickInno = (A[o + O_UQI] as number) === 1;
  const usedHeartSoul = (A[o + O_UHS] as number) === 1;
  const usedCosmic = (A[o + O_UC] as number) === 1;
  let anyCompleted = false;
  for (let i = 0; i < S.R; i++) {
    if ((A[o + 24 + 2 * S.R + i] as number) > 0) { anyCompleted = true; break; }
  }
  let n = 0;
  const add = (id: number) => {
    if (id >= 0 && F.allowed[id] === 1) buf[n++] = id;
  };
  if (anyCompleted) {
    add(F.idSagyou);
    add(F.idMohan);
    if (bWaste === 0) add(F.idSetsuyakuSagyou);
    add(F.idGroundwork);
    add(F.idSeimitsu);
    if (bHS) add(F.idShuuchuuSagyou);
    if (bCSH > 0) add(F.idTokkan);
    return n;
  }
  const perfectMendAt = Math.min(35, Math.max(10, activeMinDurability * 0.5));
  const mastersMendAt = Math.min(25, Math.max(10, activeMinDurability * 0.4));
  const finalAppraisalUseful =
    bFA === 0 &&
    rem.remProgEffMin <= 600 &&
    (!rem.qualityDone || rem.remProgEffMax - rem.remProgEffMin > 100);

  if (turnsPassed === 0) {
    add(F.idMuscle);
    if (!rem.qualityDone) add(F.idShinka);
  }

  if (rem.qualityDone) {
    if (bVen === 0 && rem.remProgEffMax > 200) add(F.idVen);
    if (finalAppraisalUseful) add(F.idFinalAppraisal);
    if (!usedTrained && !bTP) add(F.idTrained);
    if (
      sctx.options.allowCosmicSteadyHand &&
      !usedCosmic &&
      bCSH === 0 &&
      rem.remProgEffMax > 200
    ) {
      add(F.idCosmic);
    }
    if (durabilityRemaining <= 30) {
      if (bManip === 0) add(F.idManip);
      if (bWaste === 0) {
        add(F.idWaste);
        add(F.idWaste2);
      }
    }
    if (cumulative >= perfectMendAt) add(F.idPerfectMend);
    if (cumulative >= mastersMendAt && cumulative < 55) add(F.idMastersMend);
    add(F.idSagyou);
    add(F.idMohan);
    if (bWaste === 0) add(F.idSetsuyakuSagyou);
    add(F.idGroundwork);
    add(F.idSeimitsu);
    if (bHS) add(F.idShuuchuuSagyou);
    if (bCSH > 0) add(F.idTokkan);
    return n;
  }

  if (bVen === 0 && rem.remProgEffMax > 200) add(F.idVen);
  if (bInnov === 0) add(F.idInnov);
  if (bGS === 0 && inner >= 5) add(F.idGS);
  if (bManip === 0) add(F.idManip);
  if (bWaste === 0) {
    add(F.idWaste);
    add(F.idWaste2);
  }
  if (!usedTrained && !bTP) add(F.idTrained);
  if (
    sctx.options.allowCosmicSteadyHand &&
    !usedCosmic &&
    bCSH === 0 &&
    !bExp &&
    (rem.remProgEffMax > 200 || rem.remQualEffMax > 150)
  ) {
    add(F.idCosmic);
  }
  if (cumulative >= perfectMendAt) add(F.idPerfectMend);
  if (cumulative >= mastersMendAt && cumulative < 55) add(F.idMastersMend);
  if (sctx.options.allowMeister) {
    if (!usedQuickInno && bInnov === 0) add(F.idQuickInno);
    if (!usedHeartSoul && !bHS) add(F.idHeartSoul);
  }
  if (bHS) {
    if (cpTotal >= 20) add(F.idHiketsu);
    add(F.idShuuchuuKakou);
    add(F.idShuuchuuSagyou);
  }
  if (finalAppraisalUseful) add(F.idFinalAppraisal);

  add(F.idSagyou);
  add(F.idMohan);
  if (bWaste === 0) add(F.idSetsuyakuSagyou);
  const groundworkActualCost = bTP ? 0 : bWaste > 0 ? 10 : 20;
  if (durabilityRemaining >= groundworkActualCost || bFA > 0) {
    add(F.idGroundwork);
  }
  add(F.idSeimitsu);
  if (bCSH > 0) add(F.idTokkan);

  add(F.idKakou);
  if (prevId === F.idKakou) add(F.idChuukyuu);
  if (prevId === F.idChuukyuu || prevId === F.idKeika) add(F.idJoukyuu);
  if (bWaste === 0) add(F.idSetsuyakuKakou);
  if (durabilityRemaining >= 20 || bTP) add(F.idGroundworkKakou);
  if (prevId === F.idKakou) add(F.idSenshin);
  if (inner >= 10) add(F.idKamiwaza);
  if (inner >= 5) add(F.idByregot);
  if (bCSH > 0) {
    if (bExp) add(F.idDaring);
    else add(F.idHasty);
  }
  return n;
}

/** Slot-reading twin of sharedScore(). */
function sharedScoreFlat(
  sctx: SharedContext, S: SharedFlatCtx, A: Float64Array, o: number, depth: number,
): number {
  const rem = sharedRemainingFlat(S, A, o);
  const qualityCp = rem.remQualEffMax / 9;
  const progressCp = rem.remProgEffMax / 15;
  const durabilityNeeded = rem.remQualEffMax / 45 + rem.remProgEffMax / 50;
  const durabilityValue =
    Math.min(
      sharedActiveMinDurabilityFlat(sctx, S, A, o) - (A[o + O_CUM] as number),
      durabilityNeeded,
    ) * 1.4;
  const inner = A[o + O_INNER] as number;
  const byregotEff = (100 + inner * 20) * (1 + inner * 0.1);
  const innerValue =
    sctx.options.linearInner === true
      ? linearInnerValue(inner, rem.remQualEffMax > 0)
      : inner <= 0 || rem.remQualEffMax <= 0
        ? 0
        : Math.min(qualityCp, ((byregotEff * 2.5 - 250) / 9) * 0.75);
  let buffValue = 0;
  const bMuscle = A[o + O_BMUSCLE] as number;
  const bVen = A[o + O_BVEN] as number;
  const bInnov = A[o + O_BINNOV] as number;
  const bGS = A[o + O_BGS] as number;
  const bManip = A[o + O_BMANIP] as number;
  const bWaste = A[o + O_BWASTE] as number;
  const bFA = A[o + O_BFA] as number;
  const bCSH = A[o + O_BCSH] as number;
  if (bMuscle > 0) buffValue += 20;
  if (bVen > 0) buffValue += 12 + 2 * bVen;
  if (bInnov > 0 && rem.remQualEffMax > 0) {
    buffValue += (10 + 3 * bInnov) * (1 + 0.05 * inner);
  }
  if (bGS > 0 && rem.remQualEffMax > 0) {
    buffValue += 18 + 2 * inner;
  }
  if (bManip > 0) buffValue += 6 + 4 * bManip;
  if (bWaste > 0) buffValue += 8 + 3 * Math.min(bWaste, 8);
  if ((A[o + O_BTP] as number) === 1) buffValue += 15;
  if ((A[o + O_BHS] as number) === 1) buffValue += 10;
  if (bFA > 0) buffValue += 5;
  if (bCSH > 0) buffValue += 10 + 6 * bCSH;
  if ((A[o + O_BEXP] as number) === 1) buffValue += 8;

  const spreadWindow = 540 + sctx.tailOverrun * 360;
  const spreadSteps =
    Math.max(0, rem.remProgEffMax - rem.remProgEffMin - spreadWindow) / 270;
  const estimatedRemainingSteps =
    rem.remQualEffMax / 320 +
    rem.remProgEffMax / 350 +
    spreadSteps +
    (rem.remQualEffMax > 0 && rem.remProgEffMax > 0 ? 4 : 1);

  const aggressive = sctx.options.aggressiveSteps === true;
  const stepWeight = aggressive ? 12 : 4;
  const creditScale = aggressive ? 3 : 1;
  const estimatedTotal =
    (A[o + O_CP] as number) +
    qualityCp +
    progressCp -
    creditScale * (durabilityValue + innerValue + buffValue) +
    stepWeight * (depth + estimatedRemainingSteps);
  return -estimatedTotal;
}

/** Generalized shared transition: reads (srcA, so), writes (dstA, dst).
 *  Returns the child's score, or null exactly where sharedTransition()
 *  returns null. (Score returned instead of stored so the caller can
 *  keep it in its parallel score array.) */
function sharedTransitionFlatInto(
  sctx: SharedContext, S: SharedFlatCtx,
  srcA: Float64Array, so: number,
  dstA: Float64Array, dst: number,
  skillId: number, depth: number,
): number | null {
  const F = S.F;
  const R = S.R;
  const pOff = 24;
  const qOff = 24 + R;
  const cOff = 24 + 2 * R;
  const prevId = srcA[so + O_SKILL] as number;
  const cpTotal0 = srcA[so + O_CP] as number;
  const inner0 = srcA[so + O_INNER] as number;
  const cum0 = srcA[so + O_CUM] as number;
  const bMuscle = srcA[so + O_BMUSCLE] as number;
  const bVen = srcA[so + O_BVEN] as number;
  const bInnov = srcA[so + O_BINNOV] as number;
  const bGS = srcA[so + O_BGS] as number;
  const bManip = srcA[so + O_BMANIP] as number;
  const bWaste = srcA[so + O_BWASTE] as number;
  const bTP = srcA[so + O_BTP] as number;
  const bHS = srcA[so + O_BHS] as number;
  const bFA = srcA[so + O_BFA] as number;
  const bCSH = srcA[so + O_BCSH] as number;
  const bExp = srcA[so + O_BEXP] as number;
  const noTurn = F.noTurn[skillId] === 1;
  const skillDur = F.dur[skillId] as number;
  const skillProgEff = F.progEff[skillId] as number;
  const skillQualEff = F.qualEff[skillId] as number;

  let anyCompSrc = false;
  for (let i = 0; i < R; i++) {
    if ((srcA[so + cOff + i] as number) > 0) { anyCompSrc = true; break; }
  }
  if (anyCompSrc && skillProgEff <= 0) return null;

  let cpCost = F.cp[skillId] as number;
  if (
    (skillId === F.idChuukyuu && prevId === F.idKakou) ||
    (skillId === F.idJoukyuu &&
      (prevId === F.idChuukyuu || prevId === F.idKeika))
  ) {
    cpCost = Math.min(cpCost, 18);
  }
  if (skillId === F.idHiketsu) cpCost = -Math.min(20, cpTotal0);
  const cpTotal = cpTotal0 + cpCost;
  if (cpTotal > sctx.stats.cp) return null;

  const progBuff = (bMuscle > 0 ? 1 : 0) + (bVen > 0 ? 0.5 : 0);
  const qualBuff = (bGS > 0 ? 1 : 0) + (bInnov > 0 ? 0.5 : 0);
  const baseQualityEff = skillId === F.idByregot ? 100 + inner0 * 20 : skillQualEff;
  const qualityEff = baseQualityEff * (1 + qualBuff) * (1 + inner0 * 0.1);
  const consumesFinalAppraisal = bFA > 0 && skillProgEff > 0;

  let anyCompletedHere = false;
  let allCompleted = true;
  let qualityAllDone = true;
  for (let i = 0; i < R; i++) {
    const progBefore = srcA[so + pOff + i] as number;
    const qualBefore = srcA[so + qOff + i] as number;
    const compBefore = srcA[so + cOff + i] as number;
    if (compBefore > 0) {
      dstA[dst + pOff + i] = progBefore;
      dstA[dst + qOff + i] = qualBefore;
      dstA[dst + cOff + i] = compBefore;
      if (qualBefore < (S.needQual[i] as number)) qualityAllDone = false;
      continue;
    }
    const groundworkActualCost = bTP ? 0 : bWaste > 0 ? skillDur / 2 : skillDur;
    const groundworkHalved =
      skillId === F.idGroundwork &&
      skillDur > 0 &&
      (S.durMax[i] as number) - cum0 < groundworkActualCost;
    const progressEff = skillProgEff * (groundworkHalved ? 0.5 : 1) * (1 + progBuff);
    let progressGain = Math.floor(((S.progUnit[i] as number) * progressEff) / 100);
    if (consumesFinalAppraisal && progBefore + progressGain >= (S.reqProg[i] as number)) {
      progressGain = Math.max(0, (S.reqProg[i] as number) - 1 - progBefore);
    }
    const progAfter = progBefore + progressGain;
    const qualAfter = qualBefore + Math.floor(((S.qualUnit[i] as number) * qualityEff) / 100);
    dstA[dst + pOff + i] = progAfter;
    dstA[dst + qOff + i] = qualAfter;
    const completedHere = progressGain > 0 && progAfter >= (S.reqProg[i] as number);
    if (completedHere) {
      anyCompletedHere = true;
      dstA[dst + cOff + i] = depth;
    } else {
      dstA[dst + cOff + i] = 0;
      allCompleted = false;
    }
    if (qualAfter < (S.needQual[i] as number)) qualityAllDone = false;
  }
  if (anyCompletedHere && !qualityAllDone) return null;
  if (anyCompletedHere && !allCompleted && sctx.tailOverrun <= 0) return null;
  let compCount = 0;
  let compMin = Infinity;
  for (let i = 0; i < R; i++) {
    const c = dstA[dst + cOff + i] as number;
    if (c > 0) { compCount++; if (c < compMin) compMin = c; }
  }
  if (compCount > 0) {
    const wastedSoFar = depth - compMin;
    if (allCompleted ? wastedSoFar > sctx.tailOverrun : wastedSoFar >= sctx.tailOverrun) {
      return null;
    }
  }
  const solution = allCompleted && qualityAllDone;

  let durabilityCost = 0;
  let cumulativeAfterCost = cum0;
  if (F.fullRestore[skillId] === 1) {
    cumulativeAfterCost = 0;
    durabilityCost = -cum0;
  } else if (skillDur < 0) {
    cumulativeAfterCost = Math.max(0, cum0 + skillDur);
    durabilityCost = cumulativeAfterCost - cum0;
  } else {
    durabilityCost = bTP ? 0 : bWaste > 0 ? skillDur / 2 : skillDur;
    cumulativeAfterCost = cum0 + durabilityCost;
  }
  if (durabilityCost > 0) {
    for (let i = 0; i < R; i++) {
      if (
        (srcA[so + cOff + i] as number) === 0 &&
        (dstA[dst + cOff + i] as number) === 0 &&
        cumulativeAfterCost >= (S.durMax[i] as number)
      ) {
        return null;
      }
    }
  }

  let cumulative = cumulativeAfterCost;
  if (!solution && !noTurn && bManip > 0) {
    cumulative = Math.max(0, cumulativeAfterCost - 5);
  }

  const innerGain =
    (F.inner[skillId] as number) +
    (skillId === F.idSenshin && prevId === F.idKakou ? 1 : 0);
  const inner = skillId === F.idByregot ? 0 : Math.min(10, inner0 + innerGain);

  let nMuscle = bMuscle, nVen = bVen, nInnov = bInnov, nGS = bGS,
    nManip = bManip, nWaste = bWaste, nTP = bTP, nHS = bHS, nFA = bFA,
    nCSH = bCSH;
  let nExp = bExp;
  if (noTurn) {
    nInnov = skillId === F.idQuickInno ? (bInnov > 0 ? bInnov : 1) : bInnov;
    nHS = skillId === F.idHeartSoul ? 1 : bHS;
    nFA = skillId === F.idFinalAppraisal ? 5 : bFA;
  } else {
    nMuscle = skillId === F.idMuscle ? 5 : skillProgEff > 0 ? 0 : dec(bMuscle);
    nVen = skillId === F.idVen ? 4 : dec(bVen);
    nInnov = skillId === F.idInnov ? 4 : dec(bInnov);
    nGS = skillId === F.idGS ? 3 : skillQualEff > 0 ? 0 : dec(bGS);
    nManip = skillId === F.idManip ? 8 : dec(bManip);
    nWaste = skillId === F.idWaste ? 4 : skillId === F.idWaste2 ? 8 : dec(bWaste);
    nTP = skillId === F.idTrained ? 1 : skillDur > 0 ? 0 : bTP;
    nHS = F.goodOnly[skillId] === 1 ? 0 : bHS;
    nFA = consumesFinalAppraisal ? 0 : dec(bFA);
    nCSH = skillId === F.idCosmic ? 3 : dec(bCSH);
    nExp = skillId === F.idHasty && bCSH > 0 ? 1 : 0;
  }

  dstA[dst + O_SKILL] = skillId;
  dstA[dst + O_CP] = cpTotal;
  dstA[dst + O_PROG] = 0;
  dstA[dst + O_QUAL] = 0;
  dstA[dst + O_INNER] = inner;
  dstA[dst + O_CUM] = cumulative;
  dstA[dst + O_TURNS] = (srcA[so + O_TURNS] as number) + (noTurn ? 0 : 1);
  dstA[dst + O_TIME] = (srcA[so + O_TIME] as number) + (F.wait[skillId] as number);
  dstA[dst + O_BMUSCLE] = nMuscle;
  dstA[dst + O_BVEN] = nVen;
  dstA[dst + O_BINNOV] = nInnov;
  dstA[dst + O_BGS] = nGS;
  dstA[dst + O_BMANIP] = nManip;
  dstA[dst + O_BWASTE] = nWaste;
  dstA[dst + O_BTP] = nTP;
  dstA[dst + O_BHS] = nHS;
  dstA[dst + O_BFA] = nFA;
  dstA[dst + O_BCSH] = nCSH;
  dstA[dst + O_BEXP] = nExp;
  dstA[dst + O_UT] = (srcA[so + O_UT] as number) || skillId === F.idTrained ? 1 : 0;
  dstA[dst + O_UQI] = (srcA[so + O_UQI] as number) || skillId === F.idQuickInno ? 1 : 0;
  dstA[dst + O_UHS] = (srcA[so + O_UHS] as number) || skillId === F.idHeartSoul ? 1 : 0;
  dstA[dst + O_UC] = (srcA[so + O_UC] as number) || skillId === F.idCosmic ? 1 : 0;
  return sctx.skipScore ? 0 : sharedScoreFlat(sctx, S, dstA, dst, depth);
}

function sharedSigHashFlat(F: FlatSkills, S: SharedFlatCtx, A: Float64Array, o: number): [number, number] {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x27d4eb2f | 0;
  const mix = (v: number) => {
    h1 = Math.imul(h1 ^ (v | 0), 0x01000193);
    const w = ((v | 0) + 0x9e3779b9) | 0;
    h2 = Math.imul(h2 ^ w, 0x85ebca6b);
  };
  for (let i = 0; i < S.R; i++) {
    mix(A[o + 24 + i] as number);
    mix(A[o + 24 + S.R + i] as number);
    mix(A[o + 24 + 2 * S.R + i] as number);
  }
  mix(A[o + O_INNER] as number);
  mix(A[o + O_CUM] as number);
  mix(A[o + O_BMUSCLE] as number);
  mix(A[o + O_BVEN] as number);
  mix(A[o + O_BINNOV] as number);
  mix(A[o + O_BGS] as number);
  mix(A[o + O_BMANIP] as number);
  mix(A[o + O_BWASTE] as number);
  mix(A[o + O_BTP] as number);
  mix(A[o + O_BHS] as number);
  mix(A[o + O_BFA] as number);
  mix((A[o + O_TURNS] as number) > 0 ? 1 : 0);
  const prevId = A[o + O_SKILL] as number;
  const prevName = prevId >= 0 ? (F.names[prevId] as string) : "";
  mix(prevName === "加工" ? 1 : prevName === "中級加工" ? 2 : prevName === "経過観察" ? 3 : 0);
  mix(A[o + O_UT] as number);
  mix(A[o + O_UQI] as number);
  mix(A[o + O_UHS] as number);
  mix(A[o + O_BCSH] as number);
  mix(A[o + O_BEXP] as number);
  mix(A[o + O_UC] as number);
  return [h1, h2];
}

function sharedSigEqualFlat(S: SharedFlatCtx, A: Float64Array, ao: number, B: Float64Array, bo: number): boolean {
  if ((A[ao + O_INNER] as number) !== (B[bo + O_INNER] as number)) return false;
  if ((A[ao + O_CUM] as number) !== (B[bo + O_CUM] as number)) return false;
  for (let i = 0; i < S.R; i++) {
    if (
      (A[ao + 24 + i] as number) !== (B[bo + 24 + i] as number) ||
      (A[ao + 24 + S.R + i] as number) !== (B[bo + 24 + S.R + i] as number) ||
      (A[ao + 24 + 2 * S.R + i] as number) !== (B[bo + 24 + 2 * S.R + i] as number)
    ) {
      return false;
    }
  }
  const fields = [O_BMUSCLE, O_BVEN, O_BINNOV, O_BGS, O_BMANIP, O_BWASTE, O_BTP, O_BHS, O_BFA, O_BCSH, O_BEXP, O_UT, O_UQI, O_UHS, O_UC];
  for (const f of fields) {
    if ((A[ao + f] as number) !== (B[bo + f] as number)) return false;
  }
  if (((A[ao + O_TURNS] as number) > 0) !== ((B[bo + O_TURNS] as number) > 0)) return false;
  const pa = A[ao + O_SKILL] as number;
  const pb = B[bo + O_SKILL] as number;
  const catA = pa === S.F.idKakou || pa === S.F.idChuukyuu || pa === S.F.idKeika ? pa : -1;
  const catB = pb === S.F.idKakou || pb === S.F.idChuukyuu || pb === S.F.idKeika ? pb : -1;
  return catA === catB;
}

/** Flat twin of makeSharedDedup over generation-scratch row indices. */
interface SharedDedupFlat {
  add(gi: number): void;
  values(): number[];
}
function makeSharedDedupFlat(
  S: SharedFlatCtx, getG: () => Float64Array,
): SharedDedupFlat {
  const outer = new Map<number, Map<number, number[]>>();
  return {
    add(gi: number) {
      const G = getG();
      const [h1, h2] = sharedSigHashFlat(S.F, S, G, gi * S.SS);
      let inner = outer.get(h1);
      if (!inner) {
        inner = new Map<number, number[]>();
        outer.set(h1, inner);
      }
      let bucket = inner.get(h2);
      if (!bucket) {
        bucket = [];
        inner.set(h2, bucket);
      }
      for (let i = 0; i < bucket.length; i++) {
        const ex = bucket[i] as number;
        if (sharedSigEqualFlat(S, G, ex * S.SS, G, gi * S.SS)) {
          const go = gi * S.SS;
          const eo = ex * S.SS;
          if (
            (G[go + O_CP] as number) < (G[eo + O_CP] as number) ||
            ((G[go + O_CP] as number) === (G[eo + O_CP] as number) &&
              (G[go + O_TIME] as number) < (G[eo + O_TIME] as number))
          ) {
            bucket[i] = gi;
          }
          return;
        }
      }
      bucket.push(gi);
    },
    values: () => {
      const out: number[] = [];
      for (const inner of outer.values()) {
        for (const bucket of inner.values()) {
          for (const gi of bucket) out.push(gi);
        }
      }
      return out;
    },
  };
}

function sharedBucketKeyFlat(S: SharedFlatCtx, A: Float64Array, o: number): string {
  let minProgRatio = 1;
  let maxProgRatio = 0;
  let minQualRatio = 1;
  let doneCount = 0;
  for (let i = 0; i < S.R; i++) {
    const progRatio = Math.min(1, (A[o + 24 + i] as number) / (S.reqProg[i] as number));
    minProgRatio = Math.min(minProgRatio, progRatio);
    maxProgRatio = Math.max(maxProgRatio, progRatio);
    if ((S.needQual[i] as number) > 0) {
      minQualRatio = Math.min(
        minQualRatio,
        Math.min(1, (A[o + 24 + S.R + i] as number) / (S.needQual[i] as number)),
      );
    }
    if ((A[o + 24 + 2 * S.R + i] as number) > 0) doneCount++;
  }
  const pBucket = Math.min(9, Math.floor(minProgRatio * 10));
  const qBucket = Math.min(9, Math.floor(minQualRatio * 10));
  const spreadBucket = Math.min(3, Math.floor((maxProgRatio - minProgRatio) * 4));
  const inner = A[o + O_INNER] as number;
  const innerBand = inner >= 10 ? 4 : inner >= 8 ? 3 : inner >= 5 ? 2 : inner >= 1 ? 1 : 0;
  const cumBucket = Math.min(3, Math.floor((A[o + O_CUM] as number) / 20));
  const doneBucket = Math.min(3, doneCount);
  return `${pBucket}|${qBucket}|${spreadBucket}|${innerBand}|${cumBucket}|${doneBucket}`;
}

function sharedIsSolutionFlat(S: SharedFlatCtx, A: Float64Array, o: number): boolean {
  for (let i = 0; i < S.R; i++) {
    if (
      (A[o + 24 + i] as number) < (S.reqProg[i] as number) ||
      (A[o + 24 + S.R + i] as number) < (S.needQual[i] as number)
    ) {
      return false;
    }
  }
  return true;
}

async function searchSharedSetCoreFlat(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  options: SharedSearchOptions,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SharedSetResult> {
  const ctx = sharedContext(recipes, stats, skills, options);
  const S = sharedFlatCtxFor(ctx);
  const SS = S.SS;
  const beamWidth = options.beamWidth ?? 10000;

  // --- arenas (same discipline as searchMacroCoreFlat) ---
  let kCap = 1 << 15;
  let K = new Float64Array(kCap * SS);
  let kScore = new Float64Array(kCap);
  let kParent = new Int32Array(kCap);
  let kDepth = new Int32Array(kCap);
  let kCount = 0;
  const kAppend = (
    srcA: Float64Array, srcOff: number,
    score: number, parent: number, depth: number,
  ): number => {
    if (kCount === kCap) {
      const nCap = kCap * 2;
      const nK = new Float64Array(nCap * SS);
      nK.set(K);
      K = nK;
      const nScore = new Float64Array(nCap);
      nScore.set(kScore);
      kScore = nScore;
      const nParent = new Int32Array(nCap);
      nParent.set(kParent);
      kParent = nParent;
      const nDepth = new Int32Array(nCap);
      nDepth.set(kDepth);
      kDepth = nDepth;
      kCap = nCap;
    }
    const dst = kCount * SS;
    for (let i = 0; i < SS; i++) K[dst + i] = srcA[srcOff + i] as number;
    kScore[kCount] = score;
    kParent[kCount] = parent;
    kDepth[kCount] = depth;
    return kCount++;
  };
  let gCap = 1 << 15;
  let G = new Float64Array(gCap * SS);
  let gScore = new Float64Array(gCap);
  let gParent = new Int32Array(gCap);
  const ensureG = (n: number): void => {
    if (n < gCap) return;
    let nCap = gCap;
    while (n >= nCap) nCap *= 2;
    const nG = new Float64Array(nCap * SS);
    nG.set(G);
    G = nG;
    const nScore = new Float64Array(nCap);
    nScore.set(gScore);
    gScore = nScore;
    const nParent = new Int32Array(nCap);
    nParent.set(gParent);
    gParent = nParent;
    gCap = nCap;
  };
  let g2Cap = 1 << 14;
  let G2 = new Float64Array(g2Cap * SS);
  let g2Score = new Float64Array(g2Cap);
  let g2Parent = new Int32Array(g2Cap);
  const ensureG2 = (n: number): void => {
    if (n < g2Cap) return;
    let nCap = g2Cap;
    while (n >= nCap) nCap *= 2;
    const nG = new Float64Array(nCap * SS);
    nG.set(G2);
    G2 = nG;
    const nScore = new Float64Array(nCap);
    nScore.set(g2Score);
    g2Score = nScore;
    const nParent = new Int32Array(nCap);
    nParent.set(g2Parent);
    g2Parent = nParent;
    g2Cap = nCap;
  };

  K[O_SKILL] = -1;
  kScore[0] = 0;
  kParent[0] = -1;
  kDepth[0] = 0;
  kCount = 1;

  const reconstructK = (k: number): string[] => {
    const steps: string[] = [];
    let cur = k;
    while (cur >= 0) {
      const sid = K[cur * SS + O_SKILL] as number;
      if (sid < 0) break;
      steps.push(S.F.names[sid] as string);
      cur = kParent[cur] as number;
    }
    return steps.reverse();
  };

  let beam: number[] = [0];
  let explored = 0;
  let bestK = -1;
  let closestK = -1;
  let closestScore = -Infinity;
  const nearMisses: { score: number; k: number }[] = [];
  const sideCtx: SharedContext = {
    ...ctx,
    stats: { ...stats, cp: stats.cp + (options.candidateCpHeadroom ?? 127) },
  };
  const sideS = sharedFlatCtxFor(sideCtx);
  let sideBeam: number[] = [0];
  const candBuf = new Int32Array(64);
  const collectNearMiss = (
    srcA: Float64Array, srcOff: number,
    score: number, parent: number, depth: number,
  ) => {
    let sc = stats.cp > 0 ? (srcA[srcOff + O_CP] as number) / stats.cp : 1;
    let usable = true;
    for (let i = 0; i < S.R; i++) {
      const progress = srcA[srcOff + 24 + i] as number;
      const quality = srcA[srcOff + 24 + S.R + i] as number;
      if (progress <= 0 || quality <= 0) usable = false;
      else {
        sc = Math.max(
          sc,
          (S.reqProg[i] as number) / progress,
          (S.needQual[i] as number) > 0 ? (S.needQual[i] as number) / quality : 1,
        );
      }
    }
    if (usable && sc < 1.6) {
      nearMisses.push({ score: sc, k: kAppend(srcA, srcOff, score, parent, depth) });
    }
  };

  for (let depth = 1; depth <= options.maxSteps; depth++) {
    if (cancelled?.()) break;
    const dedup = makeSharedDedupFlat(S, () => G);
    let gCount = 0;
    for (const parentK of beam) {
      const po = parentK * SS;
      const n = sharedCandidateActionsFlat(ctx, S, K, parentK, candBuf);
      for (let i = 0; i < n; i++) {
        explored++;
        ensureG(gCount);
        const go = gCount * SS;
        const sc = sharedTransitionFlatInto(ctx, S, K, po, G, go, candBuf[i] as number, depth);
        if (sc === null) continue;
        gScore[gCount] = sc;
        gParent[gCount] = parentK;
        if (sharedIsSolutionFlat(S, G, go)) {
          if (
            bestK < 0 ||
            depth < (kDepth[bestK] as number) ||
            (depth === (kDepth[bestK] as number) &&
              (G[go + O_CP] as number) < (K[bestK * SS + O_CP] as number))
          ) {
            bestK = kAppend(G, go, sc, parentK, depth);
          }
          continue;
        }
        dedup.add(gCount);
        gCount++;
      }
    }

    const pool = dedup.values();
    pool.sort((a, b) => (gScore[b] as number) - (gScore[a] as number));
    for (const gi of pool.slice(0, 50)) {
      const go = gi * SS;
      let closeness = 0;
      for (let i = 0; i < S.R; i++) {
        closeness +=
          Math.min(1, (G[go + 24 + i] as number) / (S.reqProg[i] as number)) +
          ((S.needQual[i] as number) <= 0
            ? 1
            : Math.min(1, (G[go + 24 + S.R + i] as number) / (S.needQual[i] as number)));
      }
      closeness /= Math.max(1, S.R);
      if (closeness > closestScore) {
        closestScore = closeness;
        closestK = kAppend(G, go, gScore[gi] as number, gParent[gi] as number, depth);
      }
      collectNearMiss(G, go, gScore[gi] as number, gParent[gi] as number, depth);
    }
    if (bestK < 0 && sideBeam.length > 0 && (options.candidateCpHeadroom ?? 127) > 0) {
      const sideDedup = makeSharedDedupFlat(sideS, () => G2);
      let g2Count = 0;
      for (const parentK of sideBeam) {
        const po = parentK * SS;
        const n = sharedCandidateActionsFlat(sideCtx, sideS, K, parentK, candBuf);
        for (let i = 0; i < n; i++) {
          ensureG2(g2Count);
          const go = g2Count * SS;
          const sc = sharedTransitionFlatInto(sideCtx, sideS, K, po, G2, go, candBuf[i] as number, depth);
          if (sc === null) continue;
          g2Score[g2Count] = sc;
          g2Parent[g2Count] = parentK;
          if (sharedIsSolutionFlat(sideS, G2, go)) {
            collectNearMiss(G2, go, sc, parentK, depth);
            continue;
          }
          sideDedup.add(g2Count);
          g2Count++;
        }
      }
      const sidePool = sideDedup.values();
      sidePool.sort((a, b) => (g2Score[b] as number) - (g2Score[a] as number));
      for (const gi of sidePool.slice(0, 50)) {
        collectNearMiss(G2, gi * SS, g2Score[gi] as number, g2Parent[gi] as number, depth);
      }
      const sideSel = selectBeam(
        sidePool,
        (gi) => sharedBucketKeyFlat(sideS, G2, gi * SS),
        Math.min(2000, beamWidth),
        false,
      );
      sideBeam = sideSel.map((gi) =>
        kAppend(G2, gi * SS, g2Score[gi] as number, g2Parent[gi] as number, depth),
      );
    }
    nearMisses.sort((a, b) => a.score - b.score);
    if (nearMisses.length > 60) nearMisses.length = 60;

    const sel = selectBeam(
      pool,
      (gi) => sharedBucketKeyFlat(S, G, gi * SS),
      beamWidth,
      options.deepSearch,
      SHARED_BUCKET_CAP,
    );
    beam = sel.map((gi) =>
      kAppend(G, gi * SS, gScore[gi] as number, gParent[gi] as number, depth),
    );

    let bestQualRatio = 0;
    let bestProgRatio = 0;
    for (const k of beam.slice(0, 200)) {
      const ko = k * SS;
      let minQ = Infinity;
      let minP = Infinity;
      for (let i = 0; i < S.R; i++) {
        const qr = (S.needQual[i] as number) <= 0 ? 1 : (K[ko + 24 + S.R + i] as number) / (S.needQual[i] as number);
        if (Number.isFinite(qr) && qr < minQ) minQ = qr;
        const pr = (K[ko + 24 + i] as number) / (S.reqProg[i] as number);
        if (pr < minP) minP = pr;
      }
      const q = minQ === Infinity ? 1 : minQ;
      const p = minP === Infinity ? 0 : minP;
      if (q > bestQualRatio) bestQualRatio = q;
      if (p > bestProgRatio) bestProgRatio = p;
    }
    onProgress?.({
      depth,
      beamSize: beam.length,
      explored,
      bestQualityRatio: Math.max(0, bestQualRatio),
      bestProgressRatio: Math.max(0, bestProgRatio),
    });

    if (bestK >= 0) break;
    if (beam.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (bestK < 0) {
    return {
      found: false,
      steps: [],
      totalCp: 0,
      timeSeconds: 0,
      explored,
      closest: closestK >= 0
        ? {
            perRecipe: ctx.recipes.map((r, i) => ({
              progress: K[closestK * SS + 24 + i] as number,
              quality: (K[closestK * SS + 24 + S.R + i] as number) + r.input.initialQuality,
            })),
            steps: kDepth[closestK] as number,
            sequence: reconstructK(closestK),
            candidateSequences: [
              ...new Map(
                nearMisses.map((n) => {
                  const seq = reconstructK(n.k);
                  return [seq.join("\n"), seq] as const;
                }),
              ).values(),
            ].slice(0, 30),
          }
        : null,
    };
  }
  const improved = improveSharedSolution(
    recipes,
    stats,
    skills,
    reconstructK(bestK),
    options,
  );
  return {
    found: true,
    steps: improved.steps,
    totalCp: improved.totalCp,
    timeSeconds: improved.timeSeconds,
    explored,
    closest: null,
  };
}

// --- WASM shared beam core (Round 36 production integration) -----------
// searchSharedSetCoreWasm is a drop-in replacement for
// searchSharedSetCoreFlat backed by a clang-compiled WebAssembly
// port of the same code (experiments r36-wasm/r36-shared.c: a
// statement-level transcription, verified to return bit-identical
// results to the TS core on the shared benchmark sets in Node,
// including the per-depth progress sequence and early-cancel
// results). The executor tries it first for sharedSetCore tasks
// and falls back to the TS flat core on any failure. Like the
// single-recipe core, it is driven through the resumable
// begin/step/finish API (one depth per step) with a fresh module
// instance per run; see the beam core above for why.

let wasmSharedModulePromise: Promise<WebAssembly.Module> | null = null;
function loadWasmSharedModule(): Promise<WebAssembly.Module> {
  if (!wasmSharedModulePromise) {
    wasmSharedModulePromise = (async () => {
      const bin = atob(WASM_SHARED_B64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const mod = await WebAssembly.compile(bytes);
      (globalThis as any).__wasmShared = { version: "r36", runs: 0, fallbacks: 0 };
      return mod;
    })();
  }
  return wasmSharedModulePromise;
}

function freshWasmSharedExports(mod: WebAssembly.Module): any {
  return new WebAssembly.Instance(mod, {
    env: { floor: Math.floor, round: Math.round },
  }).exports as any;
}

const WASM_SHARED_MAXSK = 128;
const WASM_SHARED_MAXR = 32;

async function searchSharedSetCoreWasm(
  w: any,
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  options: SharedSearchOptions,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SharedSetResult> {
  const ctx = sharedContext(recipes, stats, skills, options);
  const S = sharedFlatCtxFor(ctx);
  const F = S.F;
  const mem = w.memory as WebAssembly.Memory;
  const headroom = options.candidateCpHeadroom ?? 127;
  {
    const arr = new Float64Array(mem.buffer, w.get_cfgF(), 16);
    arr[0] = stats.cp;
    arr[1] = stats.cp + headroom;
    arr[2] = ctx.minDurability;
    arr[3] = ctx.tailOverrun;
  }
  {
    const arr = new Int32Array(mem.buffer, w.get_cfgI(), 16);
    arr[0] = S.R;
    arr[1] = options.maxSteps;
    arr[2] = options.beamWidth ?? 10000;
    arr[3] = options.deepSearch ? 1 : 0;
    arr[4] = options.aggressiveSteps ? 1 : 0;
    arr[5] = options.linearInner ? 1 : 0;
    arr[6] = headroom;
    arr[7] = options.allowCosmicSteadyHand ? 1 : 0;
    arr[8] = options.allowMeister ? 1 : 0;
    arr[9] = 0;
  }
  {
    const arr = new Float64Array(mem.buffer, w.get_skF(), 6 * WASM_SHARED_MAXSK);
    const planes = [F.cp, F.progEff, F.qualEff, F.dur, F.inner, F.wait];
    for (let p = 0; p < 6; p++) {
      const plane = planes[p] as Float64Array;
      for (let i = 0; i < F.names.length; i++) arr[p * WASM_SHARED_MAXSK + i] = plane[i] as number;
    }
  }
  {
    const arr = new Uint8Array(mem.buffer, w.get_skU8(), 4 * WASM_SHARED_MAXSK);
    const planes = [F.fullRestore, F.noTurn, F.goodOnly, F.allowed];
    for (let p = 0; p < 4; p++) {
      const plane = planes[p] as Uint8Array;
      for (let i = 0; i < F.names.length; i++) arr[p * WASM_SHARED_MAXSK + i] = plane[i] as number;
    }
  }
  {
    const arr = new Int32Array(mem.buffer, w.get_skIds(), 40);
    WASM_SKILL_ID_ORDER.forEach((key, i) => {
      arr[i] = (F as any)[key] as number;
    });
  }
  {
    const arr = new Float64Array(mem.buffer, w.get_recF(), 5 * WASM_SHARED_MAXR);
    const planes = [S.reqProg, S.needQual, S.progUnit, S.qualUnit, S.durMax];
    for (let p = 0; p < 5; p++) {
      const plane = planes[p] as Float64Array;
      for (let i = 0; i < S.R; i++) arr[p * WASM_SHARED_MAXR + i] = plane[i] as number;
    }
  }

  // Resumable drive: one depth per step, mirroring the TS core's
  // loop rhythm (cancel check -> depth -> progress -> yield).
  w.shared_begin();
  for (;;) {
    if (cancelled?.()) break;
    const stepResult = w.shared_step() as number;
    if (stepResult === 2) break;
    const prog = new Float64Array(w.memory.buffer, w.get_progF(), 5);
    onProgress?.({
      depth: prog[0] as number,
      beamSize: prog[1] as number,
      explored: prog[2] as number,
      bestQualityRatio: prog[3] as number,
      bestProgressRatio: prog[4] as number,
    });
    if (stepResult === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  w.shared_finish();
  const g = (globalThis as any).__wasmShared;
  if (g) g.runs = (g.runs ?? 0) + 1;

  // Memory may have grown during the run: re-read the buffer.
  const outF = new Float64Array(mem.buffer, w.get_outF(), 32);
  const outI = new Int32Array(mem.buffer, w.get_outI(), 32);
  const explored = outF[0] as number;
  if ((outI[0] as number) === 1) {
    const len = outI[1] as number;
    const ids = new Int32Array(mem.buffer, w.get_outBest(), len);
    const names = [...ids].map((id) => F.names[id] as string);
    const improved = improveSharedSolution(recipes, stats, skills, names, options);
    return {
      found: true,
      steps: improved.steps,
      totalCp: improved.totalCp,
      timeSeconds: improved.timeSeconds,
      explored,
      closest: null,
    };
  }
  if ((outI[2] as number) < 0) {
    return {
      found: false,
      steps: [],
      totalCp: 0,
      timeSeconds: 0,
      explored,
      closest: null,
    };
  }
  const clen = outI[2] as number;
  const cids = new Int32Array(mem.buffer, w.get_outClosest(), clen);
  const sequence = [...cids].map((id) => F.names[id] as string);
  const recF = new Float64Array(mem.buffer, w.get_outRecF(), 2 * WASM_SHARED_MAXR);
  const perRecipe = ctx.recipes.map((r, i) => ({
    progress: recF[i] as number,
    quality: (recF[WASM_SHARED_MAXR + i] as number) + r.input.initialQuality,
  }));
  const nmCount = outI[4] as number;
  const offs = new Int32Array(mem.buffer, w.get_outNMOff(), nmCount + 1);
  const nmIds = new Int32Array(mem.buffer, w.get_outNM(), offs[nmCount] as number);
  const seqs: string[][] = [];
  for (let m = 0; m < nmCount; m++) {
    const s: string[] = [];
    for (let j = offs[m] as number; j < (offs[m + 1] as number); j++) {
      s.push(F.names[nmIds[j] as number] as string);
    }
    seqs.push(s);
  }
  return {
    found: false,
    steps: [],
    totalCp: 0,
    timeSeconds: 0,
    explored,
    closest: {
      perRecipe,
      steps: outI[3] as number,
      sequence,
      candidateSequences: [
        ...new Map(seqs.map((s) => [s.join("\n"), s] as const)).values(),
      ].slice(0, 30),
    },
  };
}

// Runs within one JS context are serialized (each run still gets
// its own fresh module instance, so no state carries over); distinct
// workers have distinct contexts and run in parallel.
let wasmSharedChain: Promise<unknown> = Promise.resolve();
async function runSharedCoreWithWasm(
  task: Extract<SearchTask, { kind: "sharedSetCore" }>,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SharedSetResult> {
  try {
    const mod = await loadWasmSharedModule();
    const run = wasmSharedChain.then(() =>
      searchSharedSetCoreWasm(
        freshWasmSharedExports(mod),
        task.recipes, task.stats, task.skills, task.options,
        onProgress, cancelled,
      ),
    );
    wasmSharedChain = run.catch(() => undefined);
    return await run;
  } catch {
    const g = (globalThis as any).__wasmShared;
    if (g) g.fallbacks = (g.fallbacks ?? 0) + 1;
    return searchSharedSetCoreFlat(
      task.recipes,
      task.stats,
      task.skills,
      task.options,
      onProgress,
      cancelled,
    );
  }
}


async function searchSharedSetCore(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  options: SharedSearchOptions,
  onProgress?: (p: SearchProgress) => void,
  cancelled?: () => boolean,
): Promise<SharedSetResult> {
  const ctx = sharedContext(recipes, stats, skills, options);
  const beamWidth = options.beamWidth ?? 10000;
  const root: SharedState = {
    parent: null,
    skillName: "",
    depth: 0,
    cpTotal: 0,
    progress: recipes.map(() => 0),
    quality: recipes.map(() => 0),
    completedAt: recipes.map(() => 0),
    inner: 0,
    cumulative: 0,
    buffs: { ...EMPTY_BUFFS },
    turnsPassed: 0,
    prevSkillName: "",
    usedTrained: false,
    usedQuickInno: false,
    usedHeartSoul: false,
    usedCosmic: false,
    timeSeconds: 0,
    score: 0,
  };

  let beam: SharedState[] = [root];
  let explored = 0;
  let best: SharedState | null = null;
  let closest: SharedState | null = null;
  let closestScore = -Infinity;
  const nearMisses: { score: number; state: SharedState }[] = [];
  // CP-headroom side beam for near-miss candidates (see
  // searchMacroCore); never affects best/closest.
  const sideCtx: SharedContext = {
    ...ctx,
    stats: { ...stats, cp: stats.cp + (options.candidateCpHeadroom ?? 127) },
  };
  let sideBeam: SharedState[] = [root];
  const collectNearMiss = (s: SharedState) => {
    let score = stats.cp > 0 ? s.cpTotal / stats.cp : 1;
    let usable = true;
    ctx.recipes.forEach((r, i) => {
      const progress = s.progress[i] ?? 0;
      const quality = s.quality[i] ?? 0;
      if (progress <= 0 || quality <= 0) usable = false;
      else {
        score = Math.max(
          score,
          r.input.requiredProgress / progress,
          r.neededQualityGain > 0 ? r.neededQualityGain / quality : 1,
        );
      }
    });
    if (usable && score < 1.6) nearMisses.push({ score, state: s });
  };

  for (let depth = 1; depth <= options.maxSteps; depth++) {
    if (cancelled?.()) break;
    const dedup = makeSharedDedup();
    for (const state of beam) {
      for (const action of sharedCandidateActions(ctx, state)) {
        explored++;
        const next = sharedTransition(ctx, state, action);
        if (!next) continue;
        if (sharedIsSolution(ctx, next)) {
          if (
            !best ||
            next.depth < best.depth ||
            (next.depth === best.depth && next.cpTotal < best.cpTotal)
          ) {
            best = next;
          }
          continue;
        }
        dedup.add(next);
      }
    }

    const pool = dedup.values().sort((a, b) => b.score - a.score);
    for (const s of pool.slice(0, 50)) {
      let closeness = 0;
      ctx.recipes.forEach((r, i) => {
        closeness +=
          Math.min(1, (s.progress[i] ?? 0) / r.input.requiredProgress) +
          (r.neededQualityGain <= 0
            ? 1
            : Math.min(1, (s.quality[i] ?? 0) / r.neededQualityGain));
      });
      closeness /= Math.max(1, ctx.recipes.length);
      if (closeness > closestScore) {
        closestScore = closeness;
        closest = s;
      }
      collectNearMiss(s);
    }
    if (!best && sideBeam.length > 0 && (options.candidateCpHeadroom ?? 127) > 0) {
      const sideDedup = makeSharedDedup();
      for (const state of sideBeam) {
        for (const action of sharedCandidateActions(sideCtx, state)) {
          const next = sharedTransition(sideCtx, state, action);
          if (!next) continue;
          if (sharedIsSolution(sideCtx, next)) {
            collectNearMiss(next);
            continue;
          }
          sideDedup.add(next);
        }
      }
      const sidePool = sideDedup.values().sort((a, b) => b.score - a.score);
      for (const s of sidePool.slice(0, 50)) collectNearMiss(s);
      sideBeam = selectBeam(
        sidePool,
        (s) => sharedBucketKey(sideCtx, s),
        Math.min(2000, beamWidth),
        false,
      );
    }
    nearMisses.sort((a, b) => a.score - b.score);
    if (nearMisses.length > 60) nearMisses.length = 60;

    beam = selectBeam(
      pool,
      (s) => sharedBucketKey(ctx, s),
      beamWidth,
      options.deepSearch,
      SHARED_BUCKET_CAP,
    );

    onProgress?.({
      depth,
      beamSize: beam.length,
      explored,
      bestQualityRatio: Math.max(
        0,
        ...beam.slice(0, 200).map((s) => {
          const ratios = ctx.recipes
            .map((r, i) =>
              r.neededQualityGain <= 0
                ? 1
                : (s.quality[i] ?? 0) / r.neededQualityGain,
            )
            .filter((x) => Number.isFinite(x));
          return ratios.length > 0 ? Math.min(...ratios) : 1;
        }),
      ),
      bestProgressRatio: Math.max(
        0,
        ...beam.slice(0, 200).map((s) =>
          Math.min(
            ...ctx.recipes.map(
              (r, i) => (s.progress[i] ?? 0) / r.input.requiredProgress,
            ),
          ),
        ),
      ),
    });

    // Fewest steps: the first depth with a solution ends the search.
    if (best) break;
    if (beam.length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (!best) {
    return {
      found: false,
      steps: [],
      totalCp: 0,
      timeSeconds: 0,
      explored,
      closest: closest
        ? {
            perRecipe: ctx.recipes.map((r, i) => ({
              progress: closest?.progress[i] ?? 0,
              quality:
                (closest?.quality[i] ?? 0) + r.input.initialQuality,
            })),
            steps: closest.depth,
            sequence: sharedReconstruct(closest),
            candidateSequences: [
              ...new Map(
                nearMisses.map((n) => {
                  const seq = sharedReconstruct(n.state);
                  return [seq.join("\n"), seq] as const;
                }),
              ).values(),
            ].slice(0, 30),
          }
        : null,
    };
  }
  const improved = improveSharedSolution(
    recipes,
    stats,
    skills,
    sharedReconstruct(best),
    options,
  );
  return {
    found: true,
    steps: improved.steps,
    totalCp: improved.totalCp,
    timeSeconds: improved.timeSeconds,
    explored,
    closest: null,
  };
}

/** How outlying a recipe is within the set, for ordering subset attempts:
 *  removing the most outlying recipes first finds a coverable subset
 *  sooner (the odd one out is usually what breaks sharing). */
function outlierScores(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
): number[] {
  const ctx = sharedContext(recipes, stats, [], {
    allowMeister: false,
    allowCosmicSteadyHand: false,
    maxSteps: 1,
  });
  const qualEff = ctx.recipes.map((r) =>
    r.qualityUnit > 0 ? (r.neededQualityGain / r.qualityUnit) * 100 : 0,
  );
  const progEff = ctx.recipes.map((r) =>
    r.progressUnit > 0
      ? (r.input.requiredProgress / r.progressUnit) * 100
      : 0,
  );
  const median = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  const medQual = median(qualEff) || 1;
  const medProg = median(progEff) || 1;
  const medDur = median(recipes.map((r) => r.durabilityMax)) || 1;
  return recipes.map((r, i) => {
    return (
      Math.abs((qualEff[i] ?? 0) - medQual) / medQual +
      Math.abs((progEff[i] ?? 0) - medProg) / medProg +
      Math.max(0, medDur - r.durabilityMax) / medDur
    );
  });
}

/** How compatible two recipes look for sharing (lower is better), used
 *  to order pair attempts so the most promising pairs are tried within
 *  the pair budget: progress-efficiency spread beyond the final-action
 *  window (widened by the tail-overrun allowance) needs 最終確認 cycles,
 *  quality-efficiency difference is wasted quality work, and a small
 *  minimum durability binds the whole macro. */
function pairCompatibility(
  a: SharedRecipeInput,
  b: SharedRecipeInput,
  stats: SharedStats,
  tailOverrun: number,
): number {
  const eff = (r: SharedRecipeInput) => {
    const progressUnit = Math.floor(
      (stats.craftsmanship / r.difficulty.progDiv + 2) *
        r.difficulty.progFactor,
    );
    const qualityUnit = Math.floor(
      (35 + stats.control / r.difficulty.qualDiv) * r.difficulty.qualFactor,
    );
    return {
      progEff:
        progressUnit > 0 ? (r.requiredProgress / progressUnit) * 100 : 0,
      qualEff:
        qualityUnit > 0
          ? (Math.max(0, r.requiredQuality - r.initialQuality) /
              qualityUnit) *
            100
          : 0,
    };
  };
  const ea = eff(a);
  const eb = eff(b);
  const window = 540 + tailOverrun * 360;
  const progSpread = Math.abs(ea.progEff - eb.progEff);
  return (
    Math.max(0, progSpread - window) / 270 +
    Math.abs(ea.qualEff - eb.qualEff) / 400 +
    Math.max(0, 60 - Math.min(a.durabilityMax, b.durabilityMax)) / 30 +
    Math.abs(a.durabilityMax - b.durabilityMax) / 80
  );
}

function combinations(indices: number[], size: number): number[][] {
  if (size === 0) return [[]];
  if (indices.length < size) return [];
  const [head, ...rest] = indices;
  if (head === undefined) return [];
  return [
    ...combinations(rest, size - 1).map((c) => [head, ...c]),
    ...combinations(rest, size),
  ];
}

/**
 * Shared-macro search with grouping (split proposal).
 *
 * 1. Single-recipe search for every recipe first. A recipe that cannot
 *    be crafted alone cannot be shared either, so it is excluded from
 *    subset attempts and reported as impossible (with its closest
 *    state); the single results are cached and reused whenever a recipe
 *    ends up alone, so nothing is searched twice. Their step counts are
 *    also returned as individualSteps, so the UI can show how many
 *    extra steps sharing costs each recipe versus its own macro.
 * 2. The remaining recipes are covered greedily by the selected
 *    grouping strategy (options.groupingStrategy, default "mid"):
 *    - "mid" （中規模優先）: subset size capped at about half the
 *      registered recipes (midGroupingSizeCap: min(10, ceil(n/2)+1)),
 *      combinations ordered by compatibility (individual-macro step
 *      range, progress/quality efficiency spread, minimum
 *      durability), with per-size-band attempt caps so combinations
 *      covering roughly half the set are tried before pairs instead
 *      of the budget being spent on near-full combinations that
 *      essentially never share.
 *    - "legacy" （大規模優先）: the full set, then largest subsets
 *      first (removing the most outlying recipes first; pairs ordered
 *      by compatibility), recursing on the remainder.
 *    - "both": legacy first, then mid, sharing the subset cache (no
 *      combination is searched twice) and adopting fewer groups, ties
 *      broken by total step difference versus the individual macros.
 *      Mid is skipped when legacy already covers everything with one
 *      macro, since that cannot be beaten, and when at most 2
 *      recipes are craftable, since both strategies would only try
 *      the same pair.
 * With maxStepDiff set, a found group whose largest per-recipe step
 * difference (shared steps minus the singles-first individual steps)
 * exceeds the limit is rejected — recorded in rejectedGroups with its
 * breakdown — and cover falls through to smaller combinations as if it
 * had not been found. Subset ordering then prioritises combinations
 * that drop a recipe which exceeded the limit in a rejected superset
 * (the sticking-out recipe is usually what makes sharing impractical;
 * the remainder often shares within the limit). A rejected attempt
 * still consumes attempt budget: it was searched.
 * Each strategy gets its own attempt budget, split between large
 * subsets (size >= 3) and pairs, with per-size caps as well, so large
 * subsets can never spend the whole budget before pairs are tried (the
 * old single budget of 12 was exhausted by 6- and 5-recipe subsets of
 * a 7-recipe set and pairs were never attempted). Subset results are
 * cached by index set across strategies.
 * Every found group is verified per recipe with simulate() before it
 * is reported; a group that fails verification is treated as not found.
 * Parallelism (searchPool.ts): the singles run concurrently, each
 * subset trial's passes run concurrently, and
 * within one size tier up to `workers` combinations are tried
 * speculatively at once. Adoption stays deterministic and equal to
 * the sequential search: the first successful combination in tier
 * order wins, attempt budgets/band caps are charged only for the
 * attempts sequential execution would have made up to that success
 * (speculative extras beyond it are cached for free and their
 * rejected breakdowns are not reported), and rejected groups are
 * recorded in sequential order. The two strategies in "both" still
 * run one after the other, since they share the subset cache and
 * the rejected-group reporting. With no worker available everything
 * runs sequentially exactly as before.
 */
export async function searchSharedMacro(
  recipes: SharedRecipeInput[],
  stats: SharedStats,
  skills: SkillDef[],
  options: SharedSearchOptions,
  onProgress?: (info: SearchRunProgress) => void,
  cancelled?: () => boolean,
): Promise<SharedSearchOutcome> {
  const started = performance.now();
  const outliers = outlierScores(recipes, stats);
  const tailOverrun = Math.max(
    0,
    Math.min(5, Math.trunc(options.tailOverrunAllowed ?? 0)),
  );
  const maxStepDiff =
    options.maxStepDiff === null || options.maxStepDiff === undefined
      ? null
      : Math.max(0, Math.min(60, Math.trunc(options.maxStepDiff)));
  const groupingStrategy = options.groupingStrategy ?? "mid";
  const midSizeCap = midGroupingSizeCap(recipes.length);
  const rejectedGroups: SharedRejectedGroup[] = [];
  let explored = 0;
  // Pairs keep the full beam width: they are the fallback that must
  // actually find the shareable combination, and a narrower beam
  // measurably misses shorter solutions (verification case: the
  // 希少素材+隕鉄 pair is 26 steps at beam 10000, 27 at 6000).
  const PAIR_BEAM_WIDTH = 10000;
  const SUBSET_BEAM_WIDTH = 5000;
  // Prefix for progress labels while a strategy runs in "both" mode, so
  // a long double execution shows which pass is searching.
  let labelPrefix = "";
  // Aggregate progress state: a stable phase label plus completion
  // counts, emitted on completions and at most twice a second.
  // Per-trial depth updates only feed the explored total and the
  // active-task labels, so parallel trials do not flicker the UI.
  let workers = 1;
  let phaseLabel = "自動構築中";
  let phaseCompleted = 0;
  let phaseTotal = 0;
  let lastEmitAt = 0;
  const inFlight = new Map<
    string,
    { explored: number; tasks: SearchRunProgress["activeTasks"] }
  >();
  const emitProgress = (force = false) => {
    if (!onProgress) return;
    const now = performance.now();
    if (!force && now - lastEmitAt < 500) return;
    lastEmitAt = now;
    let inFlightExplored = 0;
    const activeTasks: SearchRunProgress["activeTasks"] = [];
    for (const entry of inFlight.values()) {
      inFlightExplored += entry.explored;
      activeTasks.push(...entry.tasks);
    }
    onProgress({
      label: phaseLabel,
      completed: phaseCompleted,
      total: phaseTotal,
      workers,
      explored: explored + inFlightExplored,
      activeTasks,
    });
  };
  const updateInFlight = (
    key: string,
    exploredCount: number,
    tasks: SearchRunProgress["activeTasks"],
  ) => {
    inFlight.set(key, { explored: exploredCount, tasks });
    emitProgress();
  };

  const trySet = async (
    indices: number[],
    beamWidth: number,
    maxStepsCap?: number,
  ): Promise<SharedGroupResult | null> => {
    const subset = indices.map((i) => recipes[i]).filter(
      (r): r is SharedRecipeInput => r !== undefined,
    );
    const inFlightKey = `subset-${indices.join(",")}`;
    const result = await searchSharedSet(
      subset,
      stats,
      skills,
      {
        ...options,
        beamWidth,
        maxSteps:
          maxStepsCap === undefined
            ? options.maxSteps
            : Math.min(options.maxSteps, maxStepsCap),
        progressLabel: `${indices.length}件共用（${subset.map((r) => r.name).join("＋")}）`,
        onAggregateProgress: (a) =>
          updateInFlight(inFlightKey, a.explored, a.activeTasks),
      },
      cancelled,
    );
    inFlight.delete(inFlightKey);
    explored += result.explored;
    if (!result.found) return null;
    const analysis = analyzeShared(
      result.steps,
      subset,
      stats,
      skills,
      options.allowCosmicSteadyHand,
    );
    if (!sharedAnalysisValid(analysis, result.steps, tailOverrun, skills)) {
      return null;
    }
    return {
      recipeIndices: indices,
      found: true,
      steps: result.steps,
      totalCp: result.totalCp,
      timeSeconds: result.timeSeconds,
      analysis,
      closest: null,
    };
  };

  const trySingle = async (index: number): Promise<SharedGroupResult> => {
    const recipe = recipes[index];
    if (!recipe) {
      return {
        recipeIndices: [index],
        found: false,
        steps: [],
        totalCp: 0,
        timeSeconds: 0,
        analysis: [],
        closest: null,
      };
    }
    const result = await searchMacro(
      {
        cp: stats.cp,
        craftsmanship: stats.craftsmanship,
        control: stats.control,
        durabilityMax: recipe.durabilityMax,
        requiredProgress: recipe.requiredProgress,
        requiredQuality: recipe.requiredQuality,
        cosmicSteadyHandAllowed: options.allowCosmicSteadyHand,
      },
      recipe.difficulty,
      skills,
      {
        objective: "steps",
        allowMeister: options.allowMeister,
        allowCosmicSteadyHand: options.allowCosmicSteadyHand,
        maxSteps: options.maxSteps,
        initialQuality: recipe.initialQuality,
        deepSearch: options.deepSearch,
        candidateCpHeadroom: options.candidateCpHeadroom,
        aggressiveSearch: options.aggressiveSearch,
        maxParallelWorkers: options.maxParallelWorkers,
        progressLabel: recipe.name,
        dfsImprove: true,
      },
      (info) =>
        updateInFlight(`single-${index}`, info.explored, info.activeTasks),
      cancelled,
    );
    inFlight.delete(`single-${index}`);
    explored += result.explored;
    if (!result.found) {
      return {
        recipeIndices: [index],
        found: false,
        steps: [],
        totalCp: 0,
        timeSeconds: 0,
        analysis: [],
        closest: result.closest
          ? {
              perRecipe: [
                {
                  progress: result.closest.progress,
                  quality: result.closest.quality + recipe.initialQuality,
                },
              ],
              steps: result.closest.steps,
              sequence: result.closest.sequence,
              candidateSequences: result.closest.candidateSequences,
            }
          : null,
      };
    }
    const analysis = analyzeShared(
      result.steps,
      [recipe],
      stats,
      skills,
      options.allowCosmicSteadyHand,
    );
    // A single macro has no tail overrun: it completes at its final step.
    const valid = sharedAnalysisValid(analysis, result.steps, 0, skills);
    return {
      recipeIndices: [index],
      found: valid,
      steps: valid ? result.steps : [],
      totalCp: result.totalCp,
      timeSeconds: result.timeSeconds,
      analysis: valid ? analysis : [],
      closest: null,
    };
  };

  // 1. Singles first: exclude recipes that cannot be crafted alone
  // from every subset attempt, and cache the results for reuse.
  // The singles are independent, so they run concurrently through
  // the worker pool (sequentially when no worker is available).
  workers = await ensureSearchPool(
    options.maxParallelWorkers,
    options.parallelBoost ? BOOSTED_WORKER_CAP : undefined,
  );
  phaseLabel =
    workers > 1 ? "単独マクロを並列探索中" : "単独マクロを探索中";
  phaseCompleted = 0;
  phaseTotal = recipes.length;
  emitProgress(true);
  const singleResults = new Map<number, SharedGroupResult>();
  if (workers > 1) {
    await Promise.all(
      recipes.map(async (_, i) => {
        if (cancelled?.()) return;
        singleResults.set(i, await trySingle(i));
        phaseCompleted++;
        emitProgress(true);
      }),
    );
  } else {
    for (let i = 0; i < recipes.length; i++) {
      if (cancelled?.()) break;
      singleResults.set(i, await trySingle(i));
      phaseCompleted++;
      emitProgress(true);
    }
  }
  const possible = recipes
    .map((_, i) => i)
    .filter((i) => singleResults.get(i)?.found === true);
  const impossibleGroups = recipes
    .map((_, i) => i)
    .filter((i) => singleResults.get(i)?.found !== true)
    .map((i) => singleResults.get(i))
    .filter((g): g is SharedGroupResult => g !== undefined);
  const individualStepsOf = (index: number): number | null => {
    const single = singleResults.get(index);
    return single?.found ? single.steps.length : null;
  };

  // Attempt budgets, one per strategy run: large subsets and pairs get
  // separate allowances so pairs are always reached.
  interface AttemptBudget {
    large: number;
    pair: number;
    maxLarge: number;
    maxPair: number;
    /** Mid strategy only: attempts spent per size band across the
     *  whole cover (recursion included), so later remainders do not
     *  re-spend the budget on huge combinations. */
    bandUsed?: Record<string, number>;
  }

  // Subset attempts with cache. The cache is shared across
  // strategies, so the second pass of "both" only pays for
  // combinations the first pass never tried. An outcome carries the
  // rejected-group breakdown (when the step-difference limit rejected
  // a found group) separately from recording it: speculative parallel
  // trials beyond the adopted combination are cached but neither
  // charged to the attempt budget nor reported, keeping the result
  // identical to sequential execution.
  interface SubsetOutcome {
    group: SharedGroupResult | null;
    rejected: SharedRejectedGroup | null;
    rejectedRecorded: boolean;
  }
  const subsetCache = new Map<string, SubsetOutcome>();
  const recordRejected = (outcome: SubsetOutcome): void => {
    if (outcome.rejected && !outcome.rejectedRecorded) {
      outcome.rejectedRecorded = true;
      rejectedGroups.push(outcome.rejected);
    }
  };
  const trySubsetOutcome = async (
    indices: number[],
    beamWidth: number,
    maxStepsCap?: number,
  ): Promise<SubsetOutcome> => {
    const key = indices.join(",");
    const cached = subsetCache.get(key);
    if (cached) return cached;
    const group = await trySet(indices, beamWidth, maxStepsCap);
    // Step-difference limit: reject a found group when any recipe's
    // difference versus its individual macro exceeds the limit
    // (maximum criterion). Cached as no-group so cover falls through
    // to smaller combinations and the same set is never searched
    // twice; the breakdown is kept for display. Subsets only contain
    // recipes with a found individual macro, so every difference is
    // normally known.
    let outcome: SubsetOutcome = {
      group,
      rejected: null,
      rejectedRecorded: false,
    };
    if (group && maxStepDiff !== null && indices.length >= 2) {
      const perRecipe = indices.map((recipeIndex) => {
        const individualSteps = individualStepsOf(recipeIndex);
        const diff =
          individualSteps === null
            ? null
            : group.steps.length - individualSteps;
        return {
          recipeIndex,
          individualSteps,
          diff,
          exceeds: diff !== null && diff > maxStepDiff,
        };
      });
      const knownDiffs = perRecipe
        .map((entry) => entry.diff)
        .filter((d): d is number => d !== null);
      const worst = knownDiffs.length > 0 ? Math.max(...knownDiffs) : null;
      if (worst !== null && worst > maxStepDiff) {
        outcome = {
          group: null,
          rejected: {
            recipeIndices: indices,
            sharedSteps: group.steps.length,
            totalCp: group.totalCp,
            limit: maxStepDiff,
            maxStepDiff: worst,
            perRecipe,
          },
          rejectedRecorded: false,
        };
      }
    }
    subsetCache.set(key, outcome);
    return outcome;
  };

  let trialsCompleted = 0;

  // Try one size tier of combinations in order, speculatively in
  // parallel batches of up to `workers` when workers are available
  // (batch size 1 = the previous sequential loop). The first
  // successful combination in tier order is adopted, exactly as
  // sequential execution would adopt it; budgets, band caps and
  // rejected-group recording are charged only up to that success.
  // Cache hits are free and do not count against the caps; a cached
  // success is adopted after the uncached combinations before it.
  const tryTier = async (args: {
    combos: number[][];
    size: number;
    perSizeCap: number;
    budget: AttemptBudget;
    beamWidth: number;
    maxStepsCapFor?: (combo: number[]) => number | undefined;
    bandKey?: string;
    bandCap?: number;
  }): Promise<{ combo: number[]; group: SharedGroupResult } | null> => {
    const { combos, size, perSizeCap, budget } = args;
    const budgetRemaining = () =>
      size === 2 ? budget.maxPair - budget.pair : budget.maxLarge - budget.large;
    const bandRemaining = () =>
      args.bandKey === undefined
        ? Infinity
        : (args.bandCap ?? Infinity) -
          ((budget.bandUsed ??= {})[args.bandKey] ?? 0);
    let triedThisSize = 0;
    let index = 0;
    while (index < combos.length) {
      if (cancelled?.()) return null;
      if (
        triedThisSize >= perSizeCap ||
        budgetRemaining() <= 0 ||
        bandRemaining() <= 0
      ) {
        return null;
      }
      const maxBatch = Math.min(
        workers,
        perSizeCap - triedThisSize,
        budgetRemaining(),
        bandRemaining(),
      );
      const batch: number[][] = [];
      let cachedAdopt: { combo: number[]; group: SharedGroupResult } | null =
        null;
      while (index < combos.length && batch.length < maxBatch) {
        const combo = combos[index] as number[];
        index++;
        const cached = subsetCache.get(combo.join(","));
        if (cached) {
          if (cached.group) {
            cachedAdopt = { combo, group: cached.group };
            break;
          }
          continue;
        }
        batch.push(combo);
      }
      if (batch.length === 0) {
        if (cachedAdopt) return cachedAdopt;
        continue;
      }
      phaseLabel = `${labelPrefix}共用組み合わせを探索中（${size}件組み合わせ）`;
      phaseCompleted = trialsCompleted;
      phaseTotal = 0;
      emitProgress(true);
      const outcomes = await Promise.all(
        batch.map((combo) =>
          trySubsetOutcome(combo, args.beamWidth, args.maxStepsCapFor?.(combo)),
        ),
      );
      trialsCompleted += batch.length;
      phaseCompleted = trialsCompleted;
      const successIndex = outcomes.findIndex((o) => o.group !== null);
      const counted = successIndex >= 0 ? successIndex + 1 : batch.length;
      triedThisSize += counted;
      if (size === 2) {
        budget.pair += counted;
      } else {
        budget.large += counted;
      }
      if (args.bandKey !== undefined) {
        const bandUsed = (budget.bandUsed ??= {});
        bandUsed[args.bandKey] = (bandUsed[args.bandKey] ?? 0) + counted;
      }
      for (let k = 0; k < counted; k++) {
        recordRejected(outcomes[k] as SubsetOutcome);
      }
      emitProgress(true);
      if (successIndex >= 0) {
        return {
          combo: batch[successIndex] as number[],
          group: (outcomes[successIndex] as SubsetOutcome)
            .group as SharedGroupResult,
        };
      }
      if (cachedAdopt) return cachedAdopt;
    }
    return null;
  };

  // Try a whole remainder set (the legacy cover's full-set attempt).
  const tryFullSet = async (
    indices: number[],
    beamWidth: number,
    budget: AttemptBudget,
  ): Promise<SharedGroupResult | null> => {
    const cached = subsetCache.get(indices.join(","));
    if (cached) return cached.group;
    if (indices.length === 2) {
      if (budget.pair >= budget.maxPair) return null;
      budget.pair++;
    } else {
      if (budget.large >= budget.maxLarge) return null;
      budget.large++;
    }
    phaseLabel = `${labelPrefix}${indices.length}件共用を探索中`;
    phaseCompleted = trialsCompleted;
    phaseTotal = 0;
    emitProgress(true);
    const outcome = await trySubsetOutcome(indices, beamWidth);
    trialsCompleted++;
    phaseCompleted = trialsCompleted;
    recordRejected(outcome);
    emitProgress(true);
    return outcome.group;
  };

  // How strongly a combination should be prioritised because it drops
  // a recipe that stuck out (exceeded the step-difference limit) in a
  // rejected superset: the sum of the dropped exceeding recipes'
  // differences in the largest such superset. 0 when no limit is set
  // or nothing relevant was rejected, leaving the usual ordering
  // (outlier / compatibility) untouched.
  const rejectionPriority = (combo: number[]): number => {
    if (rejectedGroups.length === 0) return 0;
    let best: SharedRejectedGroup | null = null;
    for (const rejected of rejectedGroups) {
      if (rejected.recipeIndices.length <= combo.length) continue;
      if (!combo.every((i) => rejected.recipeIndices.includes(i))) continue;
      if (
        best === null ||
        rejected.recipeIndices.length >= best.recipeIndices.length
      ) {
        best = rejected;
      }
    }
    if (best === null) return 0;
    return best.perRecipe
      .filter((p) => p.exceeds && !combo.includes(p.recipeIndex))
      .reduce((sum, p) => sum + (p.diff ?? 0), 0);
  };

  const singlesFor = (indices: number[]): SharedGroupResult[] =>
    indices
      .map((i) => singleResults.get(i))
      .filter((g): g is SharedGroupResult => g !== undefined);

  // 2a. Legacy cover （大規模優先）: full set, then largest subsets
  // first. Per-size caps keep any one size from consuming the
  // large-subset budget; pairs have their own budget, so they are
  // reached even when every large subset fails.
  const coverLegacy = async (
    indices: number[],
    isInitialFullSet: boolean,
    budget: AttemptBudget,
  ): Promise<SharedGroupResult[]> => {
    if (indices.length <= 1) return singlesFor(indices);
    if (cancelled?.()) return singlesFor(indices);
    const full = await tryFullSet(
      indices,
      isInitialFullSet
        ? (options.beamWidth ?? 10000)
        : indices.length === 2
          ? PAIR_BEAM_WIDTH
          : SUBSET_BEAM_WIDTH,
      budget,
    );
    if (full) return [full];
    for (let size = indices.length - 1; size >= 2; size--) {
      if (cancelled?.()) break;
      if (size > 2 && budget.large >= budget.maxLarge) continue;
      if (size === 2 && budget.pair >= budget.maxPair) break;
      const combos = combinations(indices, size).sort((a, b) => {
        // Combinations that drop a recipe which exceeded the
        // step-difference limit in a rejected superset go first: the
        // remainder is the most likely practical shared macro.
        const priorityDiff = rejectionPriority(b) - rejectionPriority(a);
        if (priorityDiff !== 0) return priorityDiff;
        if (size === 2) {
          const compat = (combo: number[]) => {
            const ra = recipes[combo[0] ?? -1];
            const rb = recipes[combo[1] ?? -1];
            return ra && rb
              ? pairCompatibility(ra, rb, stats, tailOverrun)
              : Infinity;
          };
          return compat(a) - compat(b);
        }
        const removedScore = (combo: number[]) =>
          indices
            .filter((i) => !combo.includes(i))
            .reduce((sum, i) => sum + (outliers[i] ?? 0), 0);
        return removedScore(b) - removedScore(a);
      });
      const perSizeCap = size >= 4 ? 2 : size === 3 ? 4 : budget.maxPair;
      const adopted = await tryTier({
        combos,
        size,
        perSizeCap,
        budget,
        beamWidth: size === 2 ? PAIR_BEAM_WIDTH : SUBSET_BEAM_WIDTH,
      });
      if (adopted) {
        const rest = indices.filter((i) => !adopted.combo.includes(i));
        return [adopted.group, ...(await coverLegacy(rest, false, budget))];
      }
    }
    // No subset shares (within the budgets): one macro per recipe,
    // reusing the cached single results.
    return singlesFor(indices);
  };

  // 2b. Mid-size-first cover （中規模優先）. Combinations are scored by
  // how shareable they look (lower is better) and tried from size
  // min(remaining, 10) down to pairs, with per-size-band caps. The
  // score's dominant term is the individual-macro step range: a shared
  // macro rarely beats the hardest member's individual macro by much,
  // so with a step-difference limit a wide range is almost certainly
  // rejected, and even without a limit it means the easy members pay
  // many extra steps. Progress-efficiency spread beyond the
  // final-action window (widened by the tail-overrun allowance) needs
  // 最終確認 cycles; quality-efficiency spread is mostly free
  // (overshoot is allowed) so it is weighted lightly; a small minimum
  // durability binds the whole macro.
  const features = recipes.map((r) => {
    const progressUnit = Math.floor(
      (stats.craftsmanship / r.difficulty.progDiv + 2) *
        r.difficulty.progFactor,
    );
    const qualityUnit = Math.floor(
      (35 + stats.control / r.difficulty.qualDiv) * r.difficulty.qualFactor,
    );
    return {
      progEff:
        progressUnit > 0 ? (r.requiredProgress / progressUnit) * 100 : 0,
      qualEff:
        qualityUnit > 0
          ? (Math.max(0, r.requiredQuality - r.initialQuality) /
              qualityUnit) *
            100
          : 0,
      durabilityMax: r.durabilityMax,
    };
  });
  const pairDist: number[][] = recipes.map((ra, a) =>
    recipes.map((rb, b) => {
      if (a === b) return 0;
      const indA = individualStepsOf(a);
      const indB = individualStepsOf(b);
      const indDiff =
        indA !== null && indB !== null ? Math.abs(indA - indB) : 0;
      return pairCompatibility(ra, rb, stats, tailOverrun) + 1.5 * indDiff;
    }),
  );
  const predictedStepDiff = (combo: number[]): number => {
    const inds = combo
      .map((i) => individualStepsOf(i))
      .filter((v): v is number => v !== null);
    if (inds.length !== combo.length || inds.length === 0) return 0;
    const minDur = Math.min(
      ...combo.map((i) => features[i]?.durabilityMax ?? 0),
    );
    const maxProgEff = Math.max(...combo.map((i) => features[i]?.progEff ?? 0));
    const maxQualEff = Math.max(...combo.map((i) => features[i]?.qualEff ?? 0));
    const estimates = combo.map((i) => {
      const ind = individualStepsOf(i) ?? 0;
      const f = features[i];
      if (!f) return ind;
      return (
        ind +
        Math.max(0, maxQualEff - f.qualEff) / 600 +
        Math.max(0, maxProgEff - f.progEff) / 600 +
        Math.max(0, f.durabilityMax - minDur) / 25
      );
    });
    return Math.min(...estimates) - Math.min(...inds);
  };
  const comboScore = (combo: number[]): number => {
    const inds = combo
      .map((i) => individualStepsOf(i))
      .filter((v): v is number => v !== null);
    const indRange =
      inds.length > 0 ? Math.max(...inds) - Math.min(...inds) : 0;
    const progEffs = combo.map((i) => features[i]?.progEff ?? 0);
    const qualEffs = combo.map((i) => features[i]?.qualEff ?? 0);
    const durs = combo.map((i) => features[i]?.durabilityMax ?? 0);
    const progRange = Math.max(...progEffs) - Math.min(...progEffs);
    const qualRange = Math.max(...qualEffs) - Math.min(...qualEffs);
    const minDur = Math.min(...durs);
    const durRange = Math.max(...durs) - minDur;
    let pairSum = 0;
    let pairCount = 0;
    for (let a = 0; a < combo.length; a++) {
      for (let b = a + 1; b < combo.length; b++) {
        pairSum += pairDist[combo[a] ?? -1]?.[combo[b] ?? -1] ?? 0;
        pairCount++;
      }
    }
    const avgPair = pairCount > 0 ? pairSum / pairCount : 0;
    const window = 540 + tailOverrun * 360;
    // Predicted step difference: a shared macro must satisfy the
    // binding specs of the whole combination (minimum durability,
    // maximum progress/quality efficiency), which may be harder than
    // every member's own specs when the members are "crossed" (one
    // binds durability, another quality, another progress). Estimate
    // each member's macro length under the binding specs and take the
    // best member as the anchor: when one member (nearly) dominates
    // the rest, the estimate is that member's individual steps and
    // sharing is cheap; crossed combinations predict several extra
    // steps and, under a step-difference limit, near-certain
    // rejection. Measured on the 20-recipe benchmark: every accepted
    // pair was near-dominant, every rejected triple was crossed.
    const predictedDiff = predictedStepDiff(combo);
    return (
      4 * predictedDiff +
      2.5 * indRange +
      Math.max(0, progRange - window) / 270 +
      qualRange / 900 +
      Math.max(0, 60 - minDur) / 15 +
      durRange / 80 +
      avgPair -
      Math.min(2, rejectionPriority(combo) * 0.2)
    );
  };
  // Candidate combinations of one size, best score first. All
  // combinations when there are few enough; otherwise seed-grown
  // clusters (each recipe as a seed, growing by nearest average
  // distance, plus the nearest-to-seed prefix), which keeps candidate
  // generation linear-ish on large sets where C(20, 10) alone would
  // be 184k combinations.
  const midCandidates = (indices: number[], size: number): number[][] => {
    let count = 1;
    for (let k = 1; k <= size; k++) {
      count = (count * (indices.length - size + k)) / k;
      if (count > 30000) break;
    }
    let combos: number[][];
    if (count <= 30000) {
      combos = combinations(indices, size);
    } else {
      const seen = new Set<string>();
      combos = [];
      const add = (combo: number[]) => {
        const sorted = [...combo].sort((a, b) => a - b);
        const key = sorted.join(",");
        if (seen.has(key)) return;
        seen.add(key);
        combos.push(sorted);
      };
      for (const seed of indices) {
        const cluster = [seed];
        while (cluster.length < size) {
          let bestIndex: number | null = null;
          let bestDist = Infinity;
          for (const candidate of indices) {
            if (cluster.includes(candidate)) continue;
            const avg =
              cluster.reduce(
                (sum, member) =>
                  sum + (pairDist[member]?.[candidate] ?? Infinity),
                0,
              ) / cluster.length;
            if (avg < bestDist) {
              bestDist = avg;
              bestIndex = candidate;
            }
          }
          if (bestIndex === null) break;
          cluster.push(bestIndex);
        }
        add(cluster);
        const nearest = indices
          .filter((i) => i !== seed)
          .sort(
            (a, b) =>
              (pairDist[seed]?.[a] ?? Infinity) -
              (pairDist[seed]?.[b] ?? Infinity),
          );
        add([seed, ...nearest.slice(0, size - 1)]);
      }
    }
    // With a step-difference limit, combinations whose predicted
    // step difference is far beyond the limit are not tried at all:
    // on the 20-recipe benchmark every accepted group predicted
    // <= limit + 0.2 and every combination predicting > limit + 1.5
    // was rejected, so the attempts are better spent on plausible
    // combinations. (Heuristic filter, like the budgets themselves;
    // the legacy strategy still tries its combinations uncapped and
    // unfiltered, and "both" adopts whichever cover is better.)
    if (maxStepDiff !== null) {
      combos = combos.filter(
        (combo) => predictedStepDiff(combo) <= maxStepDiff + 1.5,
      );
    }
    const scores = new Map<string, number>();
    for (const combo of combos) scores.set(combo.join(","), comboScore(combo));
    return combos.sort(
      (a, b) =>
        (scores.get(a.join(",")) ?? Infinity) -
        (scores.get(b.join(",")) ?? Infinity),
    );
  };
  const coverMid = async (
    indices: number[],
    budget: AttemptBudget,
  ): Promise<SharedGroupResult[]> => {
    if (indices.length <= 1) return singlesFor(indices);
    if (cancelled?.()) return singlesFor(indices);
    // Size cap about half the registered set (midSizeCap, at most
    // 10): larger combinations essentially never share on
    // heterogeneous sets, and each failed attempt is a full subset
    // search. A remainder at or below the cap still tries its full
    // size first (a coverable remainder should be taken whole).
    const startSize = Math.min(indices.length, midSizeCap);
    // Size-band caps across the whole mid cover (recursion included):
    // huge combinations get a few attempts in total, not per
    // remainder, and most of the budget goes to sizes 3-6 where
    // shareable combinations actually live on heterogeneous sets.
    const bandOf = (size: number) =>
      size >= 7 ? "ge7" : size >= 5 ? "5-6" : size === 4 ? "4" : "3";
    const bandCap = (size: number) =>
      size >= 7 ? 4 : size >= 5 ? 6 : size === 4 ? 8 : 10;
    const bandUsed = budget.bandUsed ?? (budget.bandUsed = {});
    for (let size = startSize; size >= 2; size--) {
      if (cancelled?.()) break;
      if (size > 2 && budget.large >= budget.maxLarge) continue;
      if (size > 2 && (bandUsed[bandOf(size)] ?? 0) >= bandCap(size)) {
        continue;
      }
      if (size === 2 && budget.pair >= budget.maxPair) break;
      const perSizeCap =
        size >= 9
          ? 1
          : size >= 7
            ? 2
            : size >= 5
              ? 3
              : size === 4
                ? 4
                : size === 3
                  ? 5
                  : budget.maxPair;
      const adopted = await tryTier({
        combos: midCandidates(indices, size),
        size,
        perSizeCap,
        budget,
        beamWidth:
          size <= 6 || size === possible.length
            ? (options.beamWidth ?? PAIR_BEAM_WIDTH)
            : SUBSET_BEAM_WIDTH,
        bandKey: size > 2 ? bandOf(size) : undefined,
        bandCap: size > 2 ? bandCap(size) : undefined,
        // With a step-difference limit, cap the subset search at the
        // longest acceptable macro (smallest individual steps +
        // limit): longer solutions would be rejected anyway, and
        // exploring depths beyond the cap is most of an attempt's
        // cost. The legacy strategy keeps searching uncapped so its
        // rejected groups can be reported with their breakdown; mid
        // attempts that find nothing within the cap simply fall
        // through. The saved time buys a full-width beam for sizes
        // up to 6, where finding the short solution is the binding
        // constraint.
        maxStepsCapFor: (combo) => {
          const comboInds = combo
            .map((i) => individualStepsOf(i))
            .filter((v): v is number => v !== null);
          return maxStepDiff !== null && comboInds.length > 0
            ? Math.min(...comboInds) + maxStepDiff
            : undefined;
        },
      });
      if (adopted) {
        const rest = indices.filter((i) => !adopted.combo.includes(i));
        return [adopted.group, ...(await coverMid(rest, budget))];
      }
    }
    return singlesFor(indices);
  };

  // 2. Run the selected strategy (or both, adopting the better cover).
  const stepDiffTotal = (groups: SharedGroupResult[]): number =>
    groups.reduce((sum, group) => {
      if (!group.found) return sum;
      return (
        sum +
        group.recipeIndices.reduce((inner, index) => {
          const individual = individualStepsOf(index);
          return individual === null
            ? inner
            : inner + (group.steps.length - individual);
        }, 0)
      );
    }, 0);
  const covers: {
    strategy: "legacy" | "mid";
    groups: SharedGroupResult[];
  }[] = [];
  if (possible.length <= 1) {
    covers.push({
      strategy: groupingStrategy === "mid" ? "mid" : "legacy",
      groups: singlesFor(possible),
    });
  } else {
    // "both" with at most 2 craftable recipes would only try the
    // same pair twice, so it runs legacy alone there (uncapped, so a
    // rejected pair is still reported under a step-difference limit).
    const runMid =
      groupingStrategy === "mid" ||
      (groupingStrategy === "both" && possible.length > 2);
    if (groupingStrategy !== "mid") {
      labelPrefix =
        groupingStrategy === "both" && runMid ? "大規模優先方式：" : "";
      covers.push({
        strategy: "legacy",
        groups: await coverLegacy(possible, true, {
          large: 0,
          pair: 0,
          maxLarge: 10,
          maxPair: 15,
        }),
      });
    }
    const legacyCoveredAll =
      covers.length > 0 && covers[0]?.groups.length === 1;
    if (runMid && !legacyCoveredAll) {
      labelPrefix = groupingStrategy === "both" ? "中規模優先方式：" : "";
      covers.push({
        strategy: "mid",
        groups: await coverMid(possible, {
          large: 0,
          pair: 0,
          maxLarge: 28,
          maxPair: 15,
          bandUsed: {},
        }),
      });
    }
    labelPrefix = "";
  }
  // Fewer groups wins; ties go to the smaller total step difference,
  // then fewer total steps, then the earlier (legacy) cover.
  const ranked = [...covers].sort((a, b) => {
    if (a.groups.length !== b.groups.length) {
      return a.groups.length - b.groups.length;
    }
    const diffDelta = stepDiffTotal(a.groups) - stepDiffTotal(b.groups);
    if (diffDelta !== 0) return diffDelta;
    const stepsOf = (groups: SharedGroupResult[]) =>
      groups.reduce((sum, g) => sum + g.steps.length, 0);
    return stepsOf(a.groups) - stepsOf(b.groups);
  });
  const adopted = ranked[0] ?? { strategy: "legacy" as const, groups: [] };
  // Found groups first, impossible singles last.
  const groups = [...adopted.groups, ...impossibleGroups];
  return {
    groups,
    rejectedGroups,
    maxStepDiff,
    groupingStrategyUsed: adopted.strategy,
    strategyComparison: covers.map((cover) => ({
      strategy: cover.strategy,
      groupCount: cover.groups.length + impossibleGroups.length,
      stepDiffTotal: stepDiffTotal(cover.groups),
    })),
    individualSteps: recipes.map((_, i) => individualStepsOf(i)),
    fullSetCovered:
      groups.length === 1 &&
      groups[0]?.found === true &&
      groups[0].recipeIndices.length === recipes.length,
    allCovered:
      groups.length > 0 &&
      groups.every((g) => g.found) &&
      groups.reduce((sum, g) => sum + g.recipeIndices.length, 0) ===
        recipes.length,
    explored,
    elapsedMs: performance.now() - started,
    parallelWorkers: workers,
  };
}


