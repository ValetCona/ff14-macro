// 自動構築 tab: single-recipe, shared-macro and per-recipe search
// unified. Recipe rows are registered (and can be saved as a set); one
// row always runs the single-recipe search (search.ts: searchMacro,
// 手数最小 fixed in v2). With two or more rows the 自動構築モード switch
// chooses: 共用マクロ runs the shared-macro search (searchSharedMacro,
// 手数最小) that completes every recipe at the same final step — or,
// with the 末尾はみ出し toggle on, at different points of the final
// progress-action run with a bounded number of wasted lines; an
// optional step-difference limit rejects groups whose worst recipe
// would cost more extra steps than the limit versus its individual
// macro, falling through to smaller combinations and reporting the
// rejected breakdown — while
// 個別マクロ searches each recipe separately (手数最小, common to
// all recipes; no 末尾はみ出し option, which only makes sense
// for a shared macro). Stats, food /
// medicine, マイスター permission and コスモステディハンド are common
// settings shared with the manual tab (owned by App). A found sequence
// goes to the copy-paste area at the bottom of this tab, or to the manual
// tab as a new macro for hand editing.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FIELDS } from "./fields";
import {
  reverseRequirementsMulti,
  simulate,
  type DifficultyDef,
  type SkillDef,
} from "./calc";
import {
  buildMacroChunks,
  MacroTextSection,
  ProductionPlan,
  formatSeconds,
} from "./MacroText";
import { ShareLinkButton, ShareLinkNote } from "./ShareLink";
import type { ShareSnapshot } from "./share";
import { GuideOverlay, type GuideStep } from "./Guide";
import { Note } from "./Note";
import { Dropdown } from "./Dropdown";
import { FOOD_PRESETS, MEDICINE_PRESETS } from "./presets";
import {
  CERTIFY_RUN_NODE_BUDGET,
  midGroupingSizeCap,
  prewarmSearchTables,
  searchMacro,
  searchSharedMacro,
  type GroupingStrategy,
  type SearchResult,
  type SearchRunProgress,
  type SharedGroupResult,
  type SharedRecipeInput,
  type SharedRejectedGroup,
  type SharedSearchOutcome,
} from "./search";
import {
  BOOSTED_WORKER_CAP,
  cancelSearchPool,
  ensureSearchPool,
  intendedWorkerCount,
  searchMemoryLimited,
} from "./searchPool";

type State = ApiResponse<typeof api, "getState">;
type RecipeSet = State["recipeSets"][number];

const MAX_RECIPE_SET_ITEMS = 30;

const inputCls =
  "w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)] num";
const btnCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] hover:bg-[var(--surface-alt)] disabled:opacity-50";
const smallBtnCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--surface-alt)] disabled:opacity-40";
const accentBtnCls =
  "rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)] hover:bg-[var(--accent-hover)] active:bg-[var(--accent-active)] disabled:opacity-50";

/** Numeric count input that can be emptied while editing (e.g. 8 -> ""
 *  -> 4). Empty/invalid text stays a local draft; a valid number is
 *  clamped and committed immediately, and blurring with an empty draft
 *  reverts to the committed value. */
function CountInput(props: {
  id?: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  ariaLabel?: string;
  className: string;
  onCommit: (count: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      id={props.id}
      type="number"
      inputMode="numeric"
      min={props.min}
      max={props.max}
      step={1}
      className={props.className}
      value={draft ?? props.value}
      disabled={props.disabled}
      aria-label={props.ariaLabel}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const n = Number(text);
        if (text !== "" && Number.isFinite(n)) {
          props.onCommit(
            Math.min(props.max, Math.max(props.min, Math.trunc(n))),
          );
        }
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

// Same display-only difficulty annotations as the manual recipe form.
const DIFFICULTY_NOTES: Record<string, string> = {
  "100◆": "高難易度レシピ",
  "100★★★★◆": "コスモエクスプローラーEX+高難易度",
};

interface RowDraft {
  key: number;
  name: string;
  recipeLevel: string;
  durabilityMax: number | null;
  requiredProgress: number | null;
  requiredQuality: number | null;
  initialQuality: number | null;
}

let rowKeySeq = 0;
function blankRow(recipeLevel = ""): RowDraft {
  rowKeySeq += 1;
  return {
    key: rowKeySeq,
    name: "",
    recipeLevel,
    durabilityMax: null,
    requiredProgress: null,
    requiredQuality: null,
    initialQuality: null,
  };
}

/** The auto tab always starts fresh (state model decided
 *  2026-12-22): no draft of unsaved rows / set selection is saved or
 *  restored, so a reload shows an unselected set with one blank row
 *  instead of silently restoring an editing state whose stats came
 *  from a different source. Draft values left in localStorage by
 *  older versions are never read again. Saved recipe sets, saved
 *  macros and the stat profile are unaffected. */

/** Recipe settings carried into the manual tab with a found sequence. */
export interface LoadToManualPayload {
  name: string;
  steps: string[];
  /** Auto tab's コスモステディハンド使用可, carried over on transfer. */
  cosmicSteadyHandAllowed: boolean;
  recipe: {
    recipeLevel: string;
    durabilityMax: number | null;
    requiredProgress: number | null;
    requiredQuality: number | null;
    initialQuality: number | null;
  };
}

/** What the copy-paste area shows: a found sequence plus everything
 *  a share link needs (name + recipe settings; stats / food /
 *  medicine come from shareBase, captured when the result is shown). */
export interface CopyAreaPayload extends LoadToManualPayload {
  label: string;
  /** Every recipe this macro covers (one for single/individual, the
   *  whole group for a shared macro); drives the 必要能力値（逆算）
   *  below the copy-paste area. */
  recipes?: {
    name: string;
    recipeLevel: string;
    durabilityMax: number | null;
    requiredProgress: number | null;
    requiredQuality: number | null;
    initialQuality: number | null;
  }[];
}

export interface AutoBuildProps {
  difficulties: (DifficultyDef & { id: number })[];
  skills: SkillDef[];
  /** Effective stats (base + food/medicine) from the common settings. */
  stats: { cp: number; craftsmanship: number; control: number };
  recipeSets: RecipeSet[];
  /** Guide button and the common ステータス section, rendered by App
   *  but placed here so the set header (selector / name / save) sits
   *  above the stats, mirroring the manual tab. */
  guideButton: ReactNode;
  statsSection: ReactNode;
  /** Manual tab's recipe, for the initial row / 「手動構築レシピから追加」. */
  currentRecipe: {
    name: string;
    recipeLevel: string;
    durabilityMax: number | null;
    requiredProgress: number | null;
    requiredQuality: number | null;
    initialQuality: number | null;
    /** Manual tab's コスモステディハンド使用可; reflected into the
     *  auto tab only by 「手動構築レシピから追加」. */
    cosmicSteadyHandAllowed: boolean;
  };
  /** Manual tab's non-empty step count. 「手動構築レシピから追加」
   *  has nothing to carry over while it is 0, so the button is
   *  disabled then (2026-12-26). */
  manualStepCount: number;
  /** コスモステディハンド使用可 for the auto tab, independent of the
   *  manual tab. Saved with the recipe set; loading a set restores it. */
  cosmic: boolean;
  onCosmicChange: (on: boolean) => void;
  /** Base stats and food/medicine toggles saved with the recipe set,
   *  as in a manual macro. Effect values remain common settings. */
  baseStats: {
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
  };
  foodOn: boolean;
  medicineOn: boolean;
  onApplySetStats: (values: {
    cp: number;
    craftsmanship: number;
    control: number;
    foodOn: boolean;
    medicineOn: boolean;
  }) => void;
  /** マクロ分割SE switch for the copy-paste area (saved preference). */
  splitSeOn: boolean;
  onSplitSeChange: (on: boolean) => void;
  /** 軽量化オプション (saved preferences, both default on): 深掘りモード
   *  widens the beam search; 積極評価 adds the aggressive second pass
   *  for 手数最小. Turning them off lightens the search on slow
   *  devices (deep search first — it costs far more time). */
  deepSearchOn: boolean;
  onDeepSearchChange: (on: boolean) => void;
  aggressiveEvalOn: boolean;
  onAggressiveEvalChange: (on: boolean) => void;
  /** Shared-macro grouping strategy (saved preference, default
   *  "mid" 中規模優先）: mid-size-first cover (combinations up to
   *  about half the registered recipes), legacy 大規模優先 cover
   *  (full set first), or both with fewer groups adopted. */
  groupingStrategy: GroupingStrategy;
  onGroupingStrategyChange: (strategy: GroupingStrategy) => void;
  /** 並列実行数引き上げ (saved preference, default off): raise the
   *  worker cap to threads-1 (max 15) instead of 6. The actual
   *  count is spec-dependent. */
  parallelBoostOn: boolean;
  onParallelBoostChange: (on: boolean) => void;
  /** 失敗時の食事・薬品提案 (saved preference, default off): keep
   *  near-miss candidate sequences during search (including a
   *  CP-headroom side beam) so a failure can propose food/medicine
   *  combinations instantly. Off = no side beam, no proposal. */
  foodProposalOn: boolean;
  onFoodProposalChange: (on: boolean) => void;
  /** 最小手数保証 (saved preference, default off): after the search,
   *  keep proving with a much larger DFS budget that no shorter
   *  sequence exists; very slow on deep cases. Single mode only. */
  certifyOn: boolean;
  onCertifyChange: (on: boolean) => void;
  /** Search preferences saved independently of recipe sets. */
  maxSteps: number;
  onMaxStepsChange: (count: number) => void;
  tailOverrunOn: boolean;
  onTailOverrunOnChange: (on: boolean) => void;
  tailOverrunCount: number;
  onTailOverrunCountChange: (count: number) => void;
  maxStepDiffOn: boolean;
  onMaxStepDiffOnChange: (on: boolean) => void;
  maxStepDiffCount: number;
  onMaxStepDiffCountChange: (count: number) => void;
  onLoadToManual: (payload: LoadToManualPayload) => void;
  /** Common settings a share link for the copy-paste area carries
   *  (base stats, food / medicine incl. effect values, コスモステディ
   *  ハンド), captured when a result is reflected into the copy area.
   *  Null until the stat profile has loaded. */
  shareBase: Omit<
    ShareSnapshot,
    | "name"
    | "recipeLevel"
    | "durabilityMax"
    | "requiredProgress"
    | "requiredQuality"
    | "initialQuality"
    | "steps"
  > | null;
  /** The ガイド start button sits at the very top of the auto tab in
   *  App (above the ステータス section, the guide's first target), so
   *  a first-time user sees it before the fields it explains instead
   *  of meeting those fields first and the button later. AutoBuild
   *  registers its start handler here (null on unmount) and reports
   *  when the button must be disabled (searching / guide running).
   *  It also reports guide start/end so App can swap the ステータス
   *  section to the trial stats (round numbers) for the guide's
   *  duration; afterwards the real stats return, keeping any field
   *  the user rewrote during the guide. */
  onRegisterGuideStart: (start: (() => void) | null) => void;
  onGuideDisabledChange: (disabled: boolean) => void;
  onGuideActiveChange: (active: boolean) => void;
}

interface SingleSnapshot {
  name: string;
  recipeLevel: string;
  durabilityMax: number;
  requiredProgress: number;
  requiredQuality: number;
  initialQuality: number;
  maxSteps: number;
}

export function AutoBuild({
  difficulties,
  skills,
  stats,
  recipeSets,
  guideButton,
  statsSection,
  currentRecipe,
  manualStepCount,
  cosmic,
  onCosmicChange,
  baseStats,
  foodOn,
  medicineOn,
  onApplySetStats,
  splitSeOn,
  onSplitSeChange,
  deepSearchOn,
  onDeepSearchChange,
  aggressiveEvalOn,
  onAggressiveEvalChange,
  groupingStrategy,
  onGroupingStrategyChange,
  parallelBoostOn,
  onParallelBoostChange,
  foodProposalOn,
  onFoodProposalChange,
  certifyOn,
  onCertifyChange,
  maxSteps: savedMaxSteps,
  onMaxStepsChange,
  tailOverrunOn,
  onTailOverrunOnChange,
  tailOverrunCount,
  onTailOverrunCountChange,
  maxStepDiffOn,
  onMaxStepDiffOnChange,
  maxStepDiffCount,
  onMaxStepDiffCountChange,
  onLoadToManual,
  shareBase,
  onRegisterGuideStart,
  onGuideDisabledChange,
  onGuideActiveChange,
}: AutoBuildProps) {
  const queryClient = useQueryClient();
  // Local overlay for recipe-set save/delete. The saved-set list comes
  // from the whole-app state query, and reflecting a save/delete only
  // after that refetch lands made the list look unresponsive (a deleted
  // set stayed visible, then vanished later; a stale refetch could even
  // bring it back). So saves/deletes update this overlay immediately:
  // `setOverlay` holds the just-saved set (a temporary negative id while
  // a new set is in flight), `deletedSetIds` tombstones deleted ids so
  // no refetch can resurrect them. Both roll back if the request fails.
  const [setOverlay, setSetOverlay] = useState<ReadonlyMap<number, RecipeSet>>(
    new Map(),
  );
  const [deletedSetIds, setDeletedSetIds] = useState<ReadonlySet<number>>(
    new Set(),
  );
  const tempSetIdRef = useRef(0);
  // Bumped on every edit, so a save/delete finishing late can tell
  // whether the editor changed while the request was in flight.
  const editRevisionRef = useRef(0);
  const [selectedSetId, setSelectedSetId] = useState<number | null>(null);
  const [setName, setSetName] = useState("");
  // Always start fresh: no set selected, and one row carrying the
  // manual tab's recipe so the common single-recipe case needs no
  // re-entry (see the state-model note at the top of this file's
  // draft section: unsaved rows / selection are never restored).
  const [rows, setRows] = useState<RowDraft[]>(() => [
    {
      ...blankRow(currentRecipe.recipeLevel),
      name: currentRecipe.name,
      durabilityMax: currentRecipe.durabilityMax,
      requiredProgress: currentRecipe.requiredProgress,
      requiredQuality: currentRecipe.requiredQuality,
      initialQuality: currentRecipe.initialQuality,
    },
  ]);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 「新規セット」pressed while there are unsaved edits: ask before
  // discarding them (inline, like the delete confirmation).
  const [confirmNewSet, setConfirmNewSet] = useState(false);
  // 自動構築モード: 個別 (a separately optimized macro per recipe, the
  // default) or 共用 (one macro for every recipe). 共用 is the advanced
  // multi-recipe mode — it brings its own extra options （末尾はみ出し /
  // 手数差制限 / グループ分け方式） that only appear with 2+ rows — so
  // the simpler 個別 is what a first-time user lands on. The mode is not
  // persisted, so this initial value is the only default. With a single
  // row both modes run the same single-recipe search.
  const [mode, setMode] = useState<"shared" | "individual">("individual");
  const [sortCriterion, setSortCriterion] = useState<
    "difficulty" | "name" | "durability" | "progress" | "quality"
  >("difficulty");
  const [allowMeister, setAllowMeister] = useState(false);
  // 末尾はみ出し許容 (shared search only): recipes may complete at
  // different points of the final progress-action run, wasting up to
  // this many lines after their own completion.
  // Tail-overrun and step-difference settings are saved preferences
  // owned by App, independent of the loaded recipe set.
  // 個別マクロとの手数差の制限 (shared search only): off = no limit
  // (previous behaviour). When on, a group is rejected if any recipe's
  // step difference versus its individual macro exceeds the count
  // (maximum criterion), and smaller combinations are tried instead.
  // The count is kept while toggled off so re-enabling restores it.
  // (Their values arrive as props; see AutoBuildProps.)
  // 深掘りモード / 積極評価 are 軽量化オプション owned by App (saved in
  // the stat profile, both default on): deepSearchOn raises the beam
  // search's per-bucket cap (20 -> 200) in every search this tab runs
  // (single / 個別 / 共用, including the single-recipe searches inside
  // grouping); aggressiveEvalOn adds the aggressive second pass for
  // 手数最小. Turning them off lightens the search on slow devices.
  // Maximum steps is likewise a saved preference owned by App; the
  // guide overrides it locally below.
  const [searching, setSearching] = useState(false);
  // Row key of a 「このレシピだけ自動構築」run in flight, for its button label.
  const [searchingRowKey, setSearchingRowKey] = useState<number | null>(null);
  // Aggregate search progress (phase, completion counts, workers):
  // updated on completions and at most twice a second by the search
  // layer, so parallel trials do not make the display flicker.
  const [progressInfo, setProgressInfo] = useState<SearchRunProgress | null>(
    null,
  );
  const [searchElapsedSec, setSearchElapsedSec] = useState(0);
  // Single-recipe / 個別モード results, one entry per searched recipe
  // (total is the row count at search time; a cancelled search keeps the
  // entries finished so far). verifyFailed entries passed the search but
  // not the simulator check, so their steps are not shown.
  const [individualResults, setIndividualResults] = useState<{
    total: number;
    /** Wall-clock seconds for the whole run (rows may run in parallel). */
    elapsedSec?: number;
    parallelWorkers?: number;
    entries: {
      snapshot: SingleSnapshot;
      result: SearchResult;
      verifyFailed: boolean;
      /** Anytime provisional result: a finished pass shown while
       *  slower passes are still running; replaced by the final
       *  adopted result when the search completes. */
      provisional?: boolean;
    }[];
  } | null>(null);
  const [sharedResult, setSharedResult] = useState<SharedSearchOutcome | null>(
    null,
  );
  const [sharedRecipes, setSharedRecipes] = useState<SharedRecipeInput[]>([]);
  // 詳細設定 (探索の強さ) lives in a non-modal drawer (DESIGN.md
  // §9.2); the guide force-opens it on its 探索の強さ step (see
  // guideOnStrengthStep below).
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Recipe rows: only the selected row expands its inputs (DESIGN.md
  // §9.3); the rest are name + summary rows. Null falls back to the
  // first row, so a replaced row list (set load, guide trial) always
  // has a selection.
  const [selectedRowKey, setSelectedRowKey] = useState<number | null>(null);
  // Accordion toggle (DESIGN.md §9.3): true after the user clicked
  // the open row's header to collapse it, leaving every row closed.
  // Collapsing never touches the selection (selectedRowKey and the
  // result detail linked to it stay as they are); any selection
  // change or row-list replacement clears the flag, reopening the
  // selected row.
  const [collapsedAll, setCollapsedAll] = useState(false);
  // Result list selection in the side pane, linked with the recipe
  // row selection (DESIGN.md §9.3).
  const [selectedEntryIndex, setSelectedEntryIndex] = useState(0);
  const [selectedGroupIndex, setSelectedGroupIndex] = useState(0);
  const [error, setError] = useState("");
  // Copy-paste area in the side pane: the sequence of the currently
  // selected result (row / result-list selection drives it; a run
  // selects its first found result), or the one picked with
  // 「コピペ欄に反映」.
  const [copyArea, setCopyArea] = useState<
    (CopyAreaPayload & { shareBase: AutoBuildProps["shareBase"] }) | null
  >(null);
  const cancelRef = useRef(false);

  // ガイド (spotlight tutorial, started only from the ガイド button):
  // while it runs, the tab is switched to a trial setup — round-number
  // stats (CP 600 / 作業精度 5500 / 加工精度 5000, food and medicine
  // on; owned by App as a local override), the one trial recipe
  // （お試しレシピ（IL770新式装備）), 個別マクロ, 手数最小, Meister /
  // コスモステディハンド off, and the lightest search （深掘りモード /
  // 積極評価 off, applied as a local override so the saved preferences
  // are never touched). Every step is pre-filled so a reader can
  // follow by pressing 次へ alone; the only step that requires an
  // operation is 自動構築を実行する, whose 次へ stays disabled until a
  // search has actually run to completion during the guide
  // (guideRunDone). Editing values along the way is still allowed.
  // Ending the guide (finish, やめる, or Escape) restores the settings
  // that were in place before it started — except any stat field the
  // user rewrote during the guide, which App writes through to the
  // real (saved) stats as it is edited, so it stays usable afterwards.
  const [guideStep, setGuideStep] = useState<number | null>(null);
  const [guideRunDone, setGuideRunDone] = useState(false);
  const guideSnapshotRef = useRef<{
    rows: RowDraft[];
    mode: "shared" | "individual";
    allowMeister: boolean;
    cosmic: boolean;
    selectedSetId: number | null;
    setName: string;
    dirty: boolean;
    drawerOpen: boolean;
  } | null>(null);
  const guideActive = guideStep !== null;
  const effectiveDeepSearchOn = guideActive ? false : deepSearchOn;
  const effectiveAggressiveEvalOn = guideActive ? false : aggressiveEvalOn;
  // The guide also forces 並列実行数引き上げ off (lightest search),
  // as a local override; the saved preferences are never touched.
  const effectiveParallelBoostOn = guideActive ? false : parallelBoostOn;
  const effectiveFoodProposalOn = guideActive ? false : foodProposalOn;
  const effectiveCertifyOn = guideActive ? false : certifyOn;
  const maxSteps = guideActive ? 30 : savedMaxSteps;
  const parallelWorkerCapWithoutBoost = intendedWorkerCount();
  const parallelWorkerCapWithBoost = intendedWorkerCount(BOOSTED_WORKER_CAP);

  const startGuide = () => {
    guideSnapshotRef.current = {
      rows,
      mode,
      allowMeister,
      cosmic,
      selectedSetId,
      setName,
      dirty,
      drawerOpen,
    };
    // The trial recipe is a practical one (IL770新式装備） rather than
    // a made-up easy case, so the guide's search behaves like a real
    // run. The pre-guide rows are in the snapshot and come back when
    // the guide ends.
    const trialRow: RowDraft = {
      ...blankRow("100★〜★★★★"),
      name: "お試しレシピ（IL770新式装備）",
      durabilityMax: 70,
      requiredProgress: 10040,
      requiredQuality: 21200,
      initialQuality: 10600,
    };
    setRows([trialRow]);
    setCollapsedAll(false);
    setMode("individual");
    setAllowMeister(false);
    if (cosmic) onCosmicChange(false);
    setGuideRunDone(false);
    setSelectedSetId(null);
    setSetName("");
    setDirty(false);
    setConfirmDelete(false);
    setConfirmNewSet(false);
    setGuideStep(0);
  };

  const endGuide = () => {
    const snapshot = guideSnapshotRef.current;
    guideSnapshotRef.current = null;
    setGuideStep(null);
    if (!snapshot) return;
    setRows(snapshot.rows);
    setMode(snapshot.mode);
    setAllowMeister(snapshot.allowMeister);
    if (snapshot.cosmic !== cosmic) onCosmicChange(snapshot.cosmic);
    setSelectedSetId(snapshot.selectedSetId);
    setSetName(snapshot.setName);
    setDirty(snapshot.dirty);
    setDrawerOpen(snapshot.drawerOpen);
  };

  // Hand the guide starter to App's tab-top button. Re-registered on
  // every render so the closure always snapshots the current rows /
  // settings; cleared on unmount so the button never calls into a
  // stale AutoBuild (e.g. across a backup-import remount).
  useEffect(() => {
    onRegisterGuideStart(startGuide);
    return () => onRegisterGuideStart(null);
  });
  useEffect(() => {
    onGuideDisabledChange(searching || guideActive);
  }, [searching, guideActive, onGuideDisabledChange]);
  // First-run warmup (Round 25): while the tab is idle after
  // opening, start the worker pool and build the search tables in
  // this thread, so the first search does not pay worker startup
  // (bundle load + ping) and table construction on top of the
  // search itself (measured ~0.7s extra on the first run of a
  // session). Idle-only and one-shot; a search started before the
  // warmup fires simply pays the old cost, never more.
  useEffect(() => {
    let cancelled = false;
    const warm = () => {
      if (cancelled) return;
      void ensureSearchPool();
      prewarmSearchTables();
    };
    const ric = (
      window as unknown as {
        requestIdleCallback?: (
          cb: () => void,
          opts?: { timeout: number },
        ) => number;
        cancelIdleCallback?: (id: number) => void;
      }
    ).requestIdleCallback;
    if (ric) {
      const id = ric(warm, { timeout: 3000 });
      return () => {
        cancelled = true;
        (
          window as unknown as {
            cancelIdleCallback?: (id: number) => void;
          }
        ).cancelIdleCallback?.(id);
      };
    }
    const timer = setTimeout(warm, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // One-shot on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Report guide start/end so App swaps in the trial stats; the
  // cleanup also fires on unmount (e.g. a backup-import remount
  // mid-guide), so the trial override never outlives the guide.
  useEffect(() => {
    onGuideActiveChange(guideActive);
    return () => onGuideActiveChange(false);
  }, [guideActive, onGuideActiveChange]);

  const searchStartedAtRef = useRef(0);
  useEffect(() => {
    if (!searching) return;
    searchStartedAtRef.current = performance.now();
    setSearchElapsedSec(0);
    const timer = setInterval(() => {
      setSearchElapsedSec(
        Math.floor((performance.now() - searchStartedAtRef.current) / 1000),
      );
    }, 500);
    return () => clearInterval(timer);
  }, [searching]);

  // Keep the elapsed clock moving with progress updates too, in case
  // interval timers are throttled (background tab) while workers run.
  useEffect(() => {
    if (!searching || searchStartedAtRef.current === 0) return;
    setSearchElapsedSec(
      Math.floor((performance.now() - searchStartedAtRef.current) / 1000),
    );
  }, [progressInfo, searching]);

  const multi = rows.length >= 2;
  // The shared search only runs for 2+ rows in 共用モード; a single row
  // is a single-recipe search in either mode.
  const sharedSearch = multi && mode === "shared";

  // The saved-set list as shown: server rows with the local overlay
  // applied and tombstoned (deleted) ids removed.
  const visibleRecipeSets = (() => {
    const byId = new Map(recipeSets.map((s) => [s.id, s]));
    for (const [id, set] of setOverlay) byId.set(id, set);
    return [...byId.values()]
      .filter((s) => !deletedSetIds.has(s.id))
      // Server order is id ascending; a temporary (negative) id for a
      // new set being saved goes last, where its real id will land.
      .sort(
        (a, b) =>
          (a.id < 0 ? Number.POSITIVE_INFINITY : a.id) -
          (b.id < 0 ? Number.POSITIVE_INFINITY : b.id),
      );
  })();

  // The set currently loaded in the editor, if any. The initial state
  // (rows prefilled from the manual tab, nothing loaded) and the state
  // after 「新規セット」 are an unsaved new set: there is no overwrite
  // target yet, so only 名前を付けて新規保存 is offered. Saving a new
  // set (or loading one) makes it the loaded set, and from then on
  // 上書き保存 writes back to it.
  const loadedSet =
    selectedSetId !== null && !deletedSetIds.has(selectedSetId)
      ? visibleRecipeSets.find((s) => s.id === selectedSetId)
      : undefined;

  // Quiet divergence marker (state model, 2026-12-22): while a set
  // is loaded, the working stats (base CP / craftsmanship / control
  // and the food / medicine toggles, edited in the common section)
  // can drift from the values stored in the set — e.g. a set loaded
  // its stats into the profile, then the profile was changed. The
  // drift is shown as a small 「変更あり」 beside the set name (no
  // popup, no warning color) and clears when the values match
  // again. Same comparison as the markDirty effect below; sets
  // saved before these fields existed (nulls) never mark. Hidden
  // during the guide, whose stats are trial overrides.
  const statsDifferFromSet =
    !guideActive &&
    loadedSet !== undefined &&
    ((loadedSet.cp !== null && loadedSet.cp !== (baseStats.cp ?? 0)) ||
      (loadedSet.craftsmanship !== null &&
        loadedSet.craftsmanship !== (baseStats.craftsmanship ?? 0)) ||
      (loadedSet.control !== null &&
        loadedSet.control !== (baseStats.control ?? 0)) ||
      (loadedSet.foodOn !== null && loadedSet.foodOn !== foodOn) ||
      (loadedSet.medicineOn !== null &&
        loadedSet.medicineOn !== medicineOn));

  const markDirty = () => {
    editRevisionRef.current += 1;
    setDirty(true);
    setSaveStatus("");
  };

  const sortRows = () => {
    const difficultyRank = (label: string) => {
      const index = difficulties.findIndex((d) => d.label === label);
      // The difficulty list runs high to low; sorting is low to high.
      return index < 0 ? Number.POSITIVE_INFINITY : difficulties.length - index;
    };
    const numberRank = (value: number | null) =>
      value === null ? Number.POSITIVE_INFINITY : value;
    const compareRank = (a: number, b: number) =>
      a === b ? 0 : a < b ? -1 : 1;
    const compareName = (a: RowDraft, b: RowDraft) =>
      a.name.localeCompare(b.name, "ja");
    const sorted = [...rows].sort((a, b) => {
      let primary = 0;
      if (sortCriterion === "difficulty") {
        primary = compareRank(
          difficultyRank(a.recipeLevel),
          difficultyRank(b.recipeLevel),
        );
      } else if (sortCriterion === "name") {
        primary = compareName(a, b);
      } else if (sortCriterion === "durability") {
        primary = compareRank(
          numberRank(a.durabilityMax),
          numberRank(b.durabilityMax),
        );
      } else if (sortCriterion === "progress") {
        primary = compareRank(
          numberRank(a.requiredProgress),
          numberRank(b.requiredProgress),
        );
      } else {
        primary = compareRank(
          numberRank(a.requiredQuality),
          numberRank(b.requiredQuality),
        );
      }
      if (primary !== 0) return primary;
      // Stable, predictable tie-breaks: difficulty, durability,
      // progress, quality, then name. This keeps e.g. Lv93中間素材
      // (durability 40) before Lv93完成品 (durability 80).
      return (
        compareRank(
          difficultyRank(a.recipeLevel),
          difficultyRank(b.recipeLevel),
        ) ||
        compareRank(numberRank(a.durabilityMax), numberRank(b.durabilityMax)) ||
        compareRank(
          numberRank(a.requiredProgress),
          numberRank(b.requiredProgress),
        ) ||
        compareRank(
          numberRank(a.requiredQuality),
          numberRank(b.requiredQuality),
        ) ||
        compareName(a, b)
      );
    });
    if (sorted.some((row, i) => row.key !== rows[i]?.key)) {
      markDirty();
      setRows(sorted);
    }
  };

  // Base stats and food/medicine toggles are part of the set, but
  // they are edited in the common ステータス section outside this
  // component. Compare them with the loaded set so editing them
  // (in either tab) marks the set as having unsaved changes. Sets
  // saved before these fields existed have nulls and do not dirty
  // on load; their next save captures the current values.
  useEffect(() => {
    if (!loadedSet || guideActive) return;
    const differs =
      (loadedSet.cp !== null && loadedSet.cp !== (baseStats.cp ?? 0)) ||
      (loadedSet.craftsmanship !== null &&
        loadedSet.craftsmanship !== (baseStats.craftsmanship ?? 0)) ||
      (loadedSet.control !== null &&
        loadedSet.control !== (baseStats.control ?? 0)) ||
      (loadedSet.foodOn !== null && loadedSet.foodOn !== foodOn) ||
      (loadedSet.medicineOn !== null &&
        loadedSet.medicineOn !== medicineOn);
    if (differs) markDirty();
    // markDirty is stable in effect; loadedSet identity changes on
    // save/load, which is exactly when re-checking is wanted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedSet, baseStats, foodOn, medicineOn, guideActive]);

  const updateRow = (key: number, patch: Partial<RowDraft>) => {
    markDirty();
    setRows((prev) =>
      prev.map((r) => (r.key === key ? { ...r, ...patch } : r)),
    );
  };

  const loadSet = (set: RecipeSet) => {
    setSelectedSetId(set.id);
    setSetName(set.name);
    onCosmicChange(set.cosmicSteadyHandAllowed);
    setAllowMeister(set.meisterAllowed);
    if (
      set.cp !== null &&
      set.craftsmanship !== null &&
      set.control !== null &&
      set.foodOn !== null &&
      set.medicineOn !== null
    ) {
      onApplySetStats({
        cp: set.cp,
        craftsmanship: set.craftsmanship,
        control: set.control,
        foodOn: set.foodOn,
        medicineOn: set.medicineOn,
      });
    }
    setRows(
      set.items.map((item) => ({
        ...blankRow(item.recipeLevel),
        name: item.name,
        durabilityMax: item.durabilityMax || null,
        requiredProgress: item.requiredProgress || null,
        requiredQuality: item.requiredQuality || null,
        initialQuality: item.initialQuality || null,
      })),
    );
    setDirty(false);
    setSaveStatus("");
    setConfirmDelete(false);
    setConfirmNewSet(false);
    setSelectedRowKey(null);
    setCollapsedAll(false);
    setIndividualResults(null);
    setSharedResult(null);
    setError("");
  };

  const newSet = () => {
    setSelectedSetId(null);
    setSetName("");
    // コスモステディハンド is a common setting, so it is kept as-is.
    setRows([blankRow(currentRecipe.recipeLevel)]);
    setDirty(false);
    setSaveStatus("");
    setConfirmDelete(false);
    setConfirmNewSet(false);
    setSelectedRowKey(null);
    setCollapsedAll(false);
    setIndividualResults(null);
    setSharedResult(null);
    setError("");
  };

  const saveSet = useMutation({
    mutationFn: (vars: {
      id: number | null;
      /** True when writing back to the loaded set （上書き保存）. */
      overwrite: boolean;
      name: string;
      cosmicSteadyHandAllowed: boolean;
      meisterAllowed: boolean;
      cp: number;
      craftsmanship: number;
      control: number;
      foodOn: boolean;
      medicineOn: boolean;
      items: RecipeSet["items"];
      revision: number;
    }) =>
      api.saveRecipeSet({
        id: vars.id,
        name: vars.name,
        cosmicSteadyHandAllowed: vars.cosmicSteadyHandAllowed,
        meisterAllowed: vars.meisterAllowed,
        cp: vars.cp,
        craftsmanship: vars.craftsmanship,
        control: vars.control,
        foodOn: vars.foodOn,
        medicineOn: vars.medicineOn,
        items: vars.items,
      }),
    onMutate: (vars) => {
      // Show the saved set in the list right away (temporary id for a
      // new set) instead of waiting for the state refetch.
      tempSetIdRef.current -= 1;
      const overlayId = vars.id ?? tempSetIdRef.current;
      const previousOverlay = setOverlay.get(overlayId);
      setSetOverlay((prev) => {
        const next = new Map(prev);
        next.set(overlayId, {
          id: overlayId,
          name: vars.name,
          cosmicSteadyHandAllowed: vars.cosmicSteadyHandAllowed,
          meisterAllowed: vars.meisterAllowed,
          cp: vars.cp,
          craftsmanship: vars.craftsmanship,
          control: vars.control,
          foodOn: vars.foodOn,
          medicineOn: vars.medicineOn,
          items: vars.items,
          updatedAt: new Date().toISOString(),
        });
        return next;
      });
      setSaveStatus(
        vars.overwrite ? "セットを上書き保存中…" : "セットを新規保存中…",
      );
      return { overlayId, previousOverlay };
    },
    onSuccess: ({ id }, vars, context) => {
      // Swap the temporary overlay entry for the real id.
      setSetOverlay((prev) => {
        const next = new Map(prev);
        const optimistic = next.get(context.overlayId);
        next.delete(context.overlayId);
        if (optimistic) next.set(id, { ...optimistic, id });
        return next;
      });
      setSelectedSetId(id);
      const savedMessage = vars.overwrite
        ? "セットを上書き保存しました"
        : "セットを新規保存しました";
      if (editRevisionRef.current === vars.revision) {
        setDirty(false);
        setSaveStatus(savedMessage);
      } else {
        // Edited while saving: those edits are not saved yet.
        setSaveStatus(`${savedMessage}（その後の編集は未保存です）`);
      }
    },
    onError: (e, _vars, context) => {
      setSetOverlay((prev) => {
        const next = new Map(prev);
        if (context?.previousOverlay) {
          next.set(context.overlayId, context.previousOverlay);
        } else if (context) {
          next.delete(context.overlayId);
        }
        return next;
      });
      setSaveStatus(`セットの保存エラー: ${e.message}`);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["state"] });
    },
  });

  const deleteSet = useMutation({
    mutationFn: (vars: { id: number; revision: number }) =>
      api.deleteRecipeSet({ id: vars.id }),
    onMutate: (vars) => {
      // Hide the set immediately; the tombstone also keeps a late or
      // stale state refetch from bringing it back into the list.
      setDeletedSetIds((prev) => new Set(prev).add(vars.id));
      setSaveStatus("セットを削除中…");
    },
    onSuccess: (_data, vars) => {
      if (editRevisionRef.current === vars.revision) {
        newSet();
        setSaveStatus("セットを削除しました");
      } else {
        // Edited while deleting: keep the edits as an unsaved new set
        // instead of discarding them.
        setSelectedSetId(null);
        setConfirmDelete(false);
        setDirty(true);
        setSaveStatus(
          "セットを削除しました（編集中の内容は未保存の新規セットとして残しています）",
        );
      }
    },
    onError: (e, vars) => {
      setDeletedSetIds((prev) => {
        const next = new Set(prev);
        next.delete(vars.id);
        return next;
      });
      setConfirmDelete(false);
      setSaveStatus(`セットの削除エラー: ${e.message}`);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["state"] });
    },
  });

  const setMutationPending = saveSet.isPending || deleteSet.isPending;

  // Save the editor as a recipe set: with the loaded set's id it
  // overwrites that set （上書き保存）; with null it creates a new set
  // （名前を付けて新規保存 / 別名で新規保存）, which then becomes the
  // loaded set.
  const saveCurrentSet = (id: number | null) => {
    if (rows.length > MAX_RECIPE_SET_ITEMS) {
      setSaveStatus(
        `セットの保存エラー: レシピは最大${MAX_RECIPE_SET_ITEMS}件まで保存できます（現在${rows.length}件）`,
      );
      return;
    }
    saveSet.mutate({
      id,
      overwrite: id !== null,
      name: setName.trim() || "無題セット",
      cosmicSteadyHandAllowed: cosmic,
      meisterAllowed: allowMeister,
      cp: Math.trunc(baseStats.cp ?? 0) || 0,
      craftsmanship: Math.trunc(baseStats.craftsmanship ?? 0) || 0,
      control: Math.trunc(baseStats.control ?? 0) || 0,
      foodOn,
      medicineOn,
      items: rows.map((r) => ({
        name: r.name.trim(),
        recipeLevel: r.recipeLevel,
        durabilityMax: Math.max(0, Math.trunc(r.durabilityMax ?? 0)),
        requiredProgress: Math.max(0, Math.trunc(r.requiredProgress ?? 0)),
        requiredQuality: Math.max(0, Math.trunc(r.requiredQuality ?? 0)),
        initialQuality: Math.max(0, Math.trunc(r.initialQuality ?? 0)),
      })),
      revision: editRevisionRef.current,
    });
  };

  const showInCopyArea = (payload: CopyAreaPayload, scroll = true) => {
    // Capture the common settings now, so a share link made later
    // still describes the conditions this result was found under.
    setCopyArea({ ...payload, steps: [...payload.steps], shareBase });
    if (scroll) {
      requestAnimationFrame(() => {
        document.getElementById("auto-macro-text")?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches
            ? "auto"
            : "smooth",
          block: "start",
        });
      });
    }
  };

  // With targetRowKey, only that recipe is searched (single-recipe
  // 手数最小 search) and the other rows are left untouched, so one
  // recipe can be pulled out mid-entry.
  // Base stats start blank on a first visit; until all three are
  // entered there is nothing to search with, so the search buttons
  // stay disabled and the guidance below them says what to fill in.
  // (During the guide the trial stats fill these in.)
  const statsMissing = !stats.cp || !stats.craftsmanship || !stats.control;

  const runSearch = async (targetRowKey?: number) => {
    if (searching) return;
    const targetRows =
      targetRowKey === undefined
        ? rows
        : rows.filter((r) => r.key === targetRowKey);
    if (targetRows.length === 0) return;
    const singleTarget = targetRowKey !== undefined;
    const runShared = !singleTarget && sharedSearch;
    const problems: string[] = [];
    if (!stats.cp || !stats.craftsmanship || !stats.control) {
      problems.push("ステータス（最大CP・作業精度・加工精度）");
    }
    targetRows.forEach((r) => {
      const i = rows.indexOf(r);
      const label =
        multi && !singleTarget ? r.name.trim() || `レシピ${i + 1}` : "レシピ";
      if (!difficulties.some((d) => d.label === r.recipeLevel)) {
        problems.push(`${label}の製作難易度`);
      }
      if (!r.durabilityMax) problems.push(`${label}の耐久`);
      if (!r.requiredProgress) problems.push(`${label}の必要工数`);
      if (!r.requiredQuality) problems.push(`${label}の最大品質`);
    });
    if (problems.length > 0) {
      setError(`自動構築には次の入力が必要です：${problems.join("、")}`);
      setIndividualResults(null);
      setSharedResult(null);
      return;
    }
    setError("");
    if (singleTarget) {
      // A per-row build merges into the individual results already
      // on screen (other recipes keep theirs; see the seeding in the
      // individual branch below). A full run starts fresh.
      setSharedResult(null);
    } else {
      setIndividualResults(null);
      setSharedResult(null);
      setSelectedEntryIndex(0);
      setSelectedGroupIndex(0);
    }
    setProgressInfo(null);
    setSearching(true);
    setSearchingRowKey(targetRowKey ?? null);
    if (singleTarget) {
      document
        .getElementById("auto-build-settings")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    cancelRef.current = false;
    // Set only when the search runs to the end (not cancelled, no
    // error): that is what unblocks the guide's 自動構築 step.
    let runFinished = false;
    const maxStepsValue = Math.min(
      60,
      Math.max(5, Math.trunc(maxSteps) || 30),
    );
    try {
      if (!runShared) {
        // Single recipe, 個別モード, or one targeted row: search each
        // target row separately with the common objective. Rows run
        // in parallel through the worker pool when available (each
        // row's passes queue as tasks); entries stay in registration
        // order either way.
        const runStartedAt = performance.now();
        // 最小手数保証の総量ガード: 対象レシピ全体で共有する
        // 認証用探索量のカウンタ (上限に達したレシピは未認証の
        // ままスキップされ、結果にその旨が表示される)。
        const certifyBudget = effectiveCertifyOn
          ? { limit: CERTIFY_RUN_NODE_BUDGET, used: 0 }
          : undefined;
        const workers = await ensureSearchPool(
          undefined,
          effectiveParallelBoostOn ? BOOSTED_WORKER_CAP : undefined,
        );
        const entriesByIndex = new Map<
          number,
          NonNullable<typeof individualResults>["entries"][number]
        >();
        const orderedEntries = () =>
          [...entriesByIndex.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, e]) => e);
        // Per-row builds （このレシピだけ自動構築） merge into the
        // individual results already on screen instead of replacing
        // them: seed the map with the previous entries that still
        // match a current row, so other recipes keep their results
        // (and the result list survives). The target row's own stale
        // entry is dropped; the fresh one replaces it as the search
        // publishes. Entries whose row was edited no longer match
        // and fall away here, as they do in the row status chips.
        const prevElapsedSec = singleTarget
          ? (individualResults?.elapsedSec ?? 0)
          : 0;
        if (singleTarget && individualResults) {
          const targetIndex = rows.indexOf(targetRows[0]!);
          for (const prev of individualResults.entries) {
            const ri = rows.findIndex((r, i) =>
              entryMatchesRow(prev.snapshot, r, i),
            );
            if (ri >= 0 && ri !== targetIndex) entriesByIndex.set(ri, prev);
          }
          const seeded = orderedEntries();
          setIndividualResults(
            seeded.length > 0
              ? {
                  total: seeded.length,
                  elapsedSec: prevElapsedSec,
                  entries: seeded,
                }
              : null,
          );
        }
        let completedRows = 0;
        const rowProgress = new Map<number, SearchRunProgress>();
        const emitRowProgress = () => {
          let explored = 0;
          const activeTasks: SearchRunProgress["activeTasks"] = [];
          for (const info of rowProgress.values()) {
            explored += info.explored;
            activeTasks.push(...info.activeTasks);
          }
          setProgressInfo({
            label:
              targetRows.length > 1
                ? workers > 1
                  ? "個別マクロを並列探索中"
                  : "個別マクロを探索中"
                : "自動構築中",
            // With a single target row, pass the phase detail
            // through so sequential runs (no worker cards) still
            // name the running improvement phase in the summary.
            detail:
              targetRows.length === 1
                ? [...rowProgress.values()][0]?.detail
                : undefined,
            completed: completedRows,
            total: targetRows.length,
            workers,
            explored,
            activeTasks,
          });
        };
        emitRowProgress();
        const searchRow = async (row: (typeof targetRows)[number]) => {
          const i = rows.indexOf(row);
          const difficulty = difficulties.find(
            (d) => d.label === row.recipeLevel,
          );
          if (!difficulty) return;
          const snapshot: SingleSnapshot = {
            name:
              row.name.trim() ||
              (multi || singleTarget ? `レシピ${i + 1}` : ""),
            recipeLevel: row.recipeLevel,
            durabilityMax: Math.trunc(row.durabilityMax ?? 0),
            requiredProgress: Math.trunc(row.requiredProgress ?? 0),
            requiredQuality: Math.trunc(row.requiredQuality ?? 0),
            initialQuality: Math.max(0, Math.trunc(row.initialQuality ?? 0)),
            maxSteps: maxStepsValue,
          };
          const params = {
            cp: stats.cp,
            craftsmanship: stats.craftsmanship,
            control: stats.control,
            durabilityMax: snapshot.durabilityMax,
            requiredProgress: snapshot.requiredProgress,
            requiredQuality: snapshot.requiredQuality,
            cosmicSteadyHandAllowed: cosmic,
          };
          const verifyResult = (candidate: SearchResult): boolean => {
            if (!candidate.found) return false;
            const verify = simulate(params, difficulty, skills, candidate.steps);
            return (
              verify.failStep !== null ||
              verify.completeStep !== candidate.steps.length ||
              verify.totalCp > stats.cp ||
              verify.totalQuality + snapshot.initialQuality <
                snapshot.requiredQuality
            );
          };
          const publishEntries = () => {
            const ordered = orderedEntries();
            setIndividualResults({
              // A full run reports against every target row; a
              // per-row build merges with the results already shown,
              // so its total is the number of recipes holding one.
              total: singleTarget ? ordered.length : targetRows.length,
              elapsedSec:
                prevElapsedSec + (performance.now() - runStartedAt) / 1000,
              parallelWorkers: workers,
              entries: ordered,
            });
          };
          const result = await searchMacro(
            params,
            difficulty,
            skills,
            {
              objective: "steps",
              allowMeister,
              allowCosmicSteadyHand: cosmic,
              maxSteps: maxStepsValue,
              initialQuality: snapshot.initialQuality,
              deepSearch: effectiveDeepSearchOn,
              candidateCpHeadroom: effectiveFoodProposalOn
                ? Math.max(
                    0,
                    Math.min(127, (baseStats.cp ?? 0) + 127 - stats.cp),
                  )
                : 0,
              aggressiveSearch: effectiveAggressiveEvalOn,
              parallelBoost: effectiveParallelBoostOn,
              certify: effectiveCertifyOn,
              certifyBudget,
              progressLabel: snapshot.name || undefined,
            },
            (info) => {
              rowProgress.set(i, info);
              emitRowProgress();
            },
            () => cancelRef.current,
            (interim) => {
              if (cancelRef.current) return;
              if (verifyResult(interim)) return;
              entriesByIndex.set(i, {
                snapshot,
                result: interim,
                verifyFailed: false,
                provisional: true,
              });
              publishEntries();
            },
          );
          if (cancelRef.current) return;
          // Verify with the simulator before showing (same engine the
          // manual tab displays the sequence with after sending it over).
          const verifyFailed = verifyResult(result);
          entriesByIndex.set(i, { snapshot, result, verifyFailed });
          completedRows++;
          emitRowProgress();
          // Show finished recipes as they come in, so a long 個別 run
          // (or cancelling it) still leaves usable results on screen.
          publishEntries();
        };
        if (workers > 1) {
          await Promise.all(targetRows.map((row) => searchRow(row)));
        } else {
          for (const row of targetRows) {
            if (cancelRef.current) break;
            await searchRow(row);
          }
        }
        const entries = targetRows
          .map((r) => entriesByIndex.get(rows.indexOf(r)))
          .filter(
            (
              e,
            ): e is NonNullable<typeof individualResults>["entries"][number] =>
              e !== undefined,
          );
        if (cancelRef.current) {
          setError(
            entries.length > 0
              ? `自動構築を中止しました（${targetRows.length}件中${entries.length}件まで完了）。`
              : "自動構築を中止しました。",
          );
          return;
        }
        const firstFound = entries.find((e) => e.result.found && !e.verifyFailed);
        if (firstFound) {
          // Keep the side pane's selected detail on the same result
          // the copy area shows (in a merged per-row state the first
          // found entry is not necessarily at index 0).
          const fi = orderedEntries().indexOf(firstFound);
          if (fi >= 0) setSelectedEntryIndex(fi);
          const label = singleResultLabel(firstFound.snapshot);
          showInCopyArea(
            {
              label,
              name: firstFound.snapshot.name || label,
              steps: firstFound.result.steps,
              cosmicSteadyHandAllowed: cosmic,
              recipe: {
                recipeLevel: firstFound.snapshot.recipeLevel,
                durabilityMax: firstFound.snapshot.durabilityMax,
                requiredProgress: firstFound.snapshot.requiredProgress,
                requiredQuality: firstFound.snapshot.requiredQuality,
                initialQuality: firstFound.snapshot.initialQuality || null,
              },
            },
            false,
          );
        }
      } else {
        const recipes: SharedRecipeInput[] = rows.map((r, i) => {
          const difficulty = difficulties.find(
            (d) => d.label === r.recipeLevel,
          );
          return {
            name: r.name.trim() || `レシピ${i + 1}`,
            // Validated above.
            difficulty: difficulty as DifficultyDef,
            durabilityMax: Math.trunc(r.durabilityMax ?? 0),
            requiredProgress: Math.trunc(r.requiredProgress ?? 0),
            requiredQuality: Math.trunc(r.requiredQuality ?? 0),
            initialQuality: Math.max(0, Math.trunc(r.initialQuality ?? 0)),
          };
        });
        const tailOverrunValue = tailOverrunOn
          ? Math.min(3, Math.max(1, Math.trunc(tailOverrunCount) || 1))
          : 0;
        const maxStepDiffValue = maxStepDiffOn
          ? Math.max(0, Math.min(60, Math.trunc(maxStepDiffCount) || 0))
          : null;
        const outcome = await searchSharedMacro(
          recipes,
          stats,
          skills,
          {
            allowMeister,
            allowCosmicSteadyHand: cosmic,
            maxSteps: maxStepsValue,
            tailOverrunAllowed: tailOverrunValue,
            maxStepDiff: maxStepDiffValue,
            deepSearch: effectiveDeepSearchOn,
            candidateCpHeadroom: effectiveFoodProposalOn
              ? Math.max(
                  0,
                  Math.min(127, (baseStats.cp ?? 0) + 127 - stats.cp),
                )
              : 0,
            aggressiveSearch: effectiveAggressiveEvalOn,
            parallelBoost: effectiveParallelBoostOn,
            groupingStrategy,
          },
          (info) => setProgressInfo(info),
          () => cancelRef.current,
        );
        if (cancelRef.current) {
          setError("自動構築を中止しました。");
          return;
        }
        setSharedRecipes(recipes);
        setSharedResult(outcome);
        const firstFound = outcome.groups.find((g) => g.found);
        if (firstFound) {
          // Keep the selected group detail on the same group the
          // copy area shows.
          setSelectedGroupIndex(outcome.groups.indexOf(firstFound));
          const label = groupLabel(firstFound, recipes, setName.trim());
          const firstRecipe = recipes[firstFound.recipeIndices[0] ?? -1];
          showInCopyArea(
            {
              label,
              name: label,
              steps: firstFound.steps,
              cosmicSteadyHandAllowed: cosmic,
              recipe: {
                recipeLevel: firstRecipe?.difficulty.label ?? "",
                durabilityMax: firstRecipe?.durabilityMax ?? null,
                requiredProgress: firstRecipe?.requiredProgress ?? null,
                requiredQuality: firstRecipe?.requiredQuality ?? null,
                initialQuality: firstRecipe?.initialQuality || null,
              },
            },
            false,
          );
        }
      }
      runFinished = true;
    } catch (e) {
      setError(
        `自動構築中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setSearching(false);
      setSearchingRowKey(null);
      setProgressInfo(null);
      if (runFinished && guideActive) setGuideRunDone(true);
    }
  };

  const guideSteps: GuideStep[] = [
    {
      target: '[data-guide="auto-stats"]',
      title: "ステータス（素）",
      body: (
        <>
          <p>ゲーム内のステータス画面の値を入れる欄です。</p>
          <p className="mt-1">
            ガイド中はお試しの値（600／5500／5000）が入っています。自分の値に書き換えれば、ガイド終了後もそのまま使えます。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="auto-food-medicine"]',
      title: "食事・薬品",
      body: (
        <>
          <p>製作時に使う食事・薬品のオン／オフです。</p>
          <p className="mt-1">
            自動構築は実効ステータス（食事・薬品込み）で行います。アイテム選択・効果量（％・上限）は下の「食事・薬品のアイテム選択・効果量編集」から変更できます。
          </p>
          <p className="mt-1">
            ガイド中はお試しレシピが成立するよう両方オンにしています（ガイド終了後は元の設定に戻ります）。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="recipe"]',
      title: "レシピの数値",
      body: (
        <>
          <p>ゲーム内のレシピ画面の値を入れる欄です。</p>
          <p className="mt-1">
            製作難易度はレシピのレベルと★の数（「高難易度レシピ」の表記があれば「◆」付き）で選び、耐久・必要工数・最大品質を写します。初期品質はHQ素材で付く分です（使わない場合は0）。
          </p>
          <p className="mt-1">
            ガイド中はお試しレシピ（IL770新式装備、耐久70・必要工数10040・最大品質21200・初期品質10600）が入っています。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="skills"]',
      title: "使えるスキル",
      body: (
        <>
          <p>製作条件に合わせてオン／オフします。</p>
          <p className="mt-1">
            マイスタークラスで製作する場合は「マイスター専用スキルを許可」をオンにします。「コスモステディハンド使用可」は、コンテンツアクション2が使えるコスモエクスプローラーのレシピの場合だけオンにします。
          </p>
          <p className="mt-1">ガイド中はどちらもオフです。</p>
        </>
      ),
    },
    {
      target: '[data-guide="mode"]',
      title: "自動構築モード",
      body: (
        <>
          <p>基本は「個別マクロ」（レシピごとに別々のマクロを探す）です。</p>
          <p className="mt-1">
            「共用マクロ」は登録した複数レシピを1つのマクロで完成させる上級者向けのモードです。
          </p>
          <p className="mt-1">ガイド中は個別マクロになっています。</p>
        </>
      ),
    },
    {
      target: '[data-guide="objective"]',
      title: "最大手数",
      body: (
        <>
          <p>自動構築は「手数最小」で手順を探します。</p>
          <p className="mt-1">
            最大手数は探す手順の上限で、既定30手はマクロ2本分です。
          </p>
          <p className="mt-1">ガイド中は30手になっています。</p>
        </>
      ),
    },
    {
      target: '[data-guide="strength"]',
      title: "探索の強さ",
      body: (
        <>
          <p>探索の精度と時間のバランスを調整する設定です。</p>
          <p className="mt-1">
            「深掘りモード」は途中で残す候補を大幅に増やして短い手順を見つけやすくする設定で、時間はおおむね10倍前後かかります。「積極評価」は手数を減らすことを優先した評価でも探索し、短い方を採用する設定です。どちらも既定はオン（結果優先）です。遅い場合はまず深掘りモードを切り、それでも遅ければ積極評価も切ってください。「並列実行数引き上げ（高速化）」は超ハイスペック向けで、マクロの品質を変えずに探索を速くする設定で、CPUとメモリを多く使うため既定はオフです（実際に増えるかどうかはCPUのスレッド数次第です）。「失敗時の食事・薬品提案」は、構築できなかった場合に食事・薬品を変えると通る組み合わせを提案する設定で、探索が少し重くなるため既定はオフです。「最小手数保証」は、見つけた手順が最小であることを大きな探索量で証明する設定で、非常に時間がかかるため既定はオフです。
          </p>
          <p className="mt-1">
            ガイド中はお試しのため最軽量設定になっていて、ガイドを終えると元の設定に戻ります。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="run"]',
      title: "自動構築を実行する",
      nextDisabled: searching || !guideRunDone,
      nextHint: searching
        ? "探索中です。終わるまでお待ちください。"
        : guideRunDone
          ? "実行できました。「次へ」で結果の見方へ進みます。"
          : "「自動構築する」を押してください。実行が終わるまで「次へ」は進めません。",
      body: (
        <>
          <p>「自動構築する」を押してください。</p>
          <p className="mt-1">
            条件を満たすスキル手順を探します。見つからない場合も、手順が存在しないことの証明にはなりません。
          </p>
        </>
      ),
    },
    {
      target: "#auto-macro-text",
      title: "結果とコピペ欄",
      body: (
        <>
          <p>見つかった手順はこのコピペ欄に表示されます。</p>
          <p className="mt-1">
            1マクロ15行までに分割されているので、「コピー」してゲーム内のマクロに貼り付けます。自分で手順を調整したい場合は、結果の「手動構築レシピに送る」を使います。「共有リンクをコピー」で、ステータスやレシピ条件ごとこのマクロを開けるリンクも作れます。
          </p>
          <p className="mt-1">
            手順が見つからなかった場合は、ステータスや食事・薬品、最大手数を見直して再実行してください（「戻る」で自動構築のステップに戻れます）。
          </p>
        </>
      ),
    },
  ];

  // 探索の強さ lives in the drawer, but the guide's 探索の強さ step
  // explains these very options, so the drawer opens for that step
  // (the pre-guide open/closed state is restored when the guide
  // ends, via the snapshot). The drawer's content carries
  // data-guide="strength", and the guide overlay re-measures its
  // target every frame, so the spotlight lands once the drawer has
  // mounted.
  //
  // While the guide runs, the drawer is open on the strength step
  // only: it closes again as soon as the guide moves off that step.
  // Since step 2.5 the drawer docks inside the app frame, over the
  // side pane — left open, it would sit on top of the next step's
  // target (the 自動構築する button heads the side pane, right
  // where the drawer opens) and block its clicks, stalling the
  // run step. The guide-end restore is not affected: once
  // guideStep is null this effect stays out of the way and
  // endGuide's snapshot value stands.
  const guideOnStrengthStep =
    guideStep !== null &&
    guideSteps[guideStep]?.target === '[data-guide="strength"]';
  useEffect(() => {
    if (guideStep === null) return;
    setDrawerOpen(guideOnStrengthStep);
  }, [guideStep, guideOnStrengthStep]);
  const strengthSummary = [
    `深掘り${effectiveDeepSearchOn ? "オン" : "オフ"}`,
    `積極評価${effectiveAggressiveEvalOn ? "オン" : "オフ"}`,
    `並列実行数引き上げ${effectiveParallelBoostOn ? "オン" : "オフ"}`,
    `失敗時の食事・薬品提案${effectiveFoodProposalOn ? "オン" : "オフ"}`,
    `最小手数保証${effectiveCertifyOn ? "オン" : "オフ"}`,
  ].join("／");

  // The same save buttons appear above the ステータス section
  // (mirroring the manual tab) and below the recipe rows, so saving
  // after entering recipes is not far away.
  const renderSaveButtons = () => (
    <>
          {loadedSet ? (
            <>
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending || rows.length === 0}
                onClick={() => saveCurrentSet(loadedSet.id)}
              >
                {saveSet.isPending && saveSet.variables?.overwrite
                  ? "セットを上書き保存中…"
                  : `セットを上書き保存${dirty ? "（未保存の変更あり）" : ""}`}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending || rows.length === 0}
                onClick={() => saveCurrentSet(null)}
              >
                {saveSet.isPending && !saveSet.variables?.overwrite
                  ? "セットを新規保存中…"
                  : "セットを別名で新規保存"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={btnCls}
              disabled={setMutationPending || rows.length === 0}
              onClick={() => saveCurrentSet(null)}
            >
              {saveSet.isPending
                ? "セットを新規保存中…"
                : "セットに名前を付けて新規保存"}
            </button>
          )}
          <span role="status" className="self-center text-xs text-[var(--dim)]">
            {saveStatus}
          </span>
    </>
  );

  // Selection linkage between the recipe rows (main pane) and the
  // result list (side pane): selecting on one side selects the match
  // on the other (DESIGN.md §9.3). Result entries carry no row key,
  // so matching uses the snapshot values the search ran with.
  const entryMatchesRow = (
    snapshot: SingleSnapshot,
    row: RowDraft,
    rowIndex: number,
  ): boolean =>
    (snapshot.name === row.name.trim() ||
      snapshot.name === `レシピ${rowIndex + 1}`) &&
    snapshot.recipeLevel === row.recipeLevel &&
    snapshot.durabilityMax === Math.trunc(row.durabilityMax ?? 0) &&
    snapshot.requiredProgress === Math.trunc(row.requiredProgress ?? 0) &&
    snapshot.requiredQuality === Math.trunc(row.requiredQuality ?? 0) &&
    snapshot.initialQuality ===
      Math.max(0, Math.trunc(row.initialQuality ?? 0));

  // The copy area follows the same selection: the side pane shows
  // the selected result's detail *and* its macro text (the
  // 「表示中」 label), so switching rows or list items switches the
  // macro too. Results without a usable sequence (not found /
  // verify failed) leave the copy area as it is.
  const showEntryInCopyArea = (
    entry: NonNullable<typeof individualResults>["entries"][number],
  ) => {
    if (!entry.result.found || entry.verifyFailed) return;
    const label = singleResultLabel(entry.snapshot);
    showInCopyArea(
      {
        label,
        name: entry.snapshot.name || label,
        recipes: [
          {
            name: entry.snapshot.name || label,
            recipeLevel: entry.snapshot.recipeLevel,
            durabilityMax: entry.snapshot.durabilityMax,
            requiredProgress: entry.snapshot.requiredProgress,
            requiredQuality: entry.snapshot.requiredQuality,
            initialQuality: entry.snapshot.initialQuality || null,
          },
        ],
        steps: entry.result.steps,
        cosmicSteadyHandAllowed: cosmic,
        recipe: {
          recipeLevel: entry.snapshot.recipeLevel,
          durabilityMax: entry.snapshot.durabilityMax,
          requiredProgress: entry.snapshot.requiredProgress,
          requiredQuality: entry.snapshot.requiredQuality,
          initialQuality: entry.snapshot.initialQuality || null,
        },
      },
      false,
    );
  };

  const showGroupInCopyArea = (group: SharedGroupResult) => {
    if (!group.found) return;
    const label = groupLabel(group, sharedRecipes, setName.trim());
    const firstRecipe = sharedRecipes[group.recipeIndices[0] ?? -1];
    showInCopyArea(
      {
        label,
        name: label,
        recipes: group.recipeIndices.map((recipeIndex) => {
          const r = sharedRecipes[recipeIndex];
          return {
            name: r?.name ?? `レシピ${recipeIndex + 1}`,
            recipeLevel: r?.difficulty.label ?? "",
            durabilityMax: r?.durabilityMax ?? null,
            requiredProgress: r?.requiredProgress ?? null,
            requiredQuality: r?.requiredQuality ?? null,
            initialQuality: r?.initialQuality || null,
          };
        }),
        steps: group.steps,
        cosmicSteadyHandAllowed: cosmic,
        recipe: {
          recipeLevel: firstRecipe?.difficulty.label ?? "",
          durabilityMax: firstRecipe?.durabilityMax ?? null,
          requiredProgress: firstRecipe?.requiredProgress ?? null,
          requiredQuality: firstRecipe?.requiredQuality ?? null,
          initialQuality: firstRecipe?.initialQuality || null,
        },
      },
      false,
    );
  };

  const selectRow = (row: RowDraft) => {
    setCollapsedAll(false);
    setSelectedRowKey(row.key);
    const rowIndex = rows.indexOf(row);
    if (individualResults) {
      const idx = individualResults.entries.findIndex((e) =>
        entryMatchesRow(e.snapshot, row, rowIndex),
      );
      if (idx >= 0) {
        setSelectedEntryIndex(idx);
        showEntryInCopyArea(individualResults.entries[idx]!);
      }
    }
    if (sharedResult) {
      const gi = sharedResult.groups.findIndex((g) =>
        g.recipeIndices.includes(rowIndex),
      );
      if (gi >= 0) {
        setSelectedGroupIndex(gi);
        showGroupInCopyArea(sharedResult.groups[gi]!);
      }
    }
  };

  const selectEntry = (index: number) => {
    setCollapsedAll(false);
    setSelectedEntryIndex(index);
    const entry = individualResults?.entries[index];
    if (!entry) return;
    showEntryInCopyArea(entry);
    const ri = rows.findIndex((r, i) => entryMatchesRow(entry.snapshot, r, i));
    if (ri >= 0) setSelectedRowKey(rows[ri]?.key ?? null);
  };

  const selectGroup = (index: number) => {
    setCollapsedAll(false);
    setSelectedGroupIndex(index);
    const group = sharedResult?.groups[index];
    if (group) showGroupInCopyArea(group);
    const first = group?.recipeIndices[0];
    if (first !== undefined && rows[first]) {
      setSelectedRowKey(rows[first].key);
    }
  };

  // The row whose inputs are expanded. Falls back to the first row
  // when the remembered key is gone (set load, guide trial rows).
  const effectiveSelectedRowKey = rows.some((r) => r.key === selectedRowKey)
    ? selectedRowKey
    : (rows[0]?.key ?? null);

  // The row whose inputs are actually expanded: the selected row,
  // unless the user collapsed the open row (header toggle), in which
  // case no row is expanded while the selection — and the side
  // pane's detail — stay exactly where they were.
  const effectiveExpandedRowKey = collapsedAll
    ? null
    : effectiveSelectedRowKey;

  // Row header click (DESIGN.md §9.3): a closed row opens and
  // selects via selectRow; clicking the open row's header collapses
  // it, leaving the selection untouched.
  const toggleRow = (row: RowDraft) => {
    if (row.key === effectiveExpandedRowKey) {
      setCollapsedAll(true);
    } else {
      selectRow(row);
    }
  };

  // Result status for a recipe row's chip (and its summary line).
  const rowStatus = (
    row: RowDraft,
    rowIndex: number,
  ): { text: string; cls: string } | null => {
    if (individualResults) {
      const entry = individualResults.entries.find((e) =>
        entryMatchesRow(e.snapshot, row, rowIndex),
      );
      if (entry) {
        if (entry.verifyFailed)
          return {
            text: "表示できません",
            cls: "border-[var(--warn)] text-[var(--warn)]",
          };
        if (!entry.result.found)
          return {
            text: "見つかりませんでした",
            cls: "border-[var(--warn)] text-[var(--warn)]",
          };
        return {
          text: entry.provisional
            ? `暫定 ${entry.result.steps.length}手`
            : `${entry.result.steps.length}手`,
          cls: "border-[var(--good)] text-[var(--good)]",
        };
      }
    }
    if (sharedResult) {
      const group = sharedResult.groups.find((g) =>
        g.recipeIndices.includes(rowIndex),
      );
      if (group) {
        return group.found
          ? {
              text: `共用 ${group.steps.length}手`,
              cls: "border-[var(--good)] text-[var(--good)]",
            }
          : {
              text: "見つかりませんでした",
              cls: "border-[var(--warn)] text-[var(--warn)]",
            };
      }
    }
    return null;
  };

  // Unified per-recipe status list (2026-12-25): the run's
  // per-recipe progress (status dot + name + provisional steps)
  // and the post-run result list (name / steps / status) used to
  // show the same recipes twice, stacked, while a multi-recipe
  // individual run was publishing provisional entries. There is
  // now ONE list, in the design sample's dot form: during an
  // individual run it is driven by the run's target rows (so
  // waiting / running recipes have a row from the start and the
  // list never changes height), afterwards by the result entries
  // (rows stay in registration order either way, so the switch is
  // seamless). Clicking a row selects it — the detail below and
  // the macro in the copy area follow, through the same selectRow
  // / selectEntry linkage the recipe rows and the old result list
  // used. A single-recipe run shows the same list with exactly one
  // row — a full run over one row, or a per-row build （このレシピ
  // だけ）, whose list holds only its target row — instead of the
  // old per-worker rows, so single and multi runs read the same
  // way; the one row stays as the result index after the run, just
  // like a multi-recipe list does.
  type StatusItem = {
    key: string | number;
    name: string;
    state:
      | "found"
      | "notFound"
      | "verifyFailed"
      | "provisional"
      | "provisionalNone"
      | "running"
      | "waiting";
    steps?: number;
    selected: boolean;
    onSelect: () => void;
  };
  const clampedEntryIndex =
    individualResults && individualResults.entries.length > 0
      ? Math.min(
          selectedEntryIndex,
          individualResults.entries.length - 1,
        )
      : -1;
  const runningIndividual = searching && !sharedSearch;
  let statusItems: StatusItem[] | null = null;
  if (runningIndividual) {
    const targetCount =
      searchingRowKey === null
        ? rows.length
        : rows.filter((r) => r.key === searchingRowKey).length;
    statusItems = rows.flatMap((row, rowIndex): StatusItem[] => {
      if (searchingRowKey !== null && row.key !== searchingRowKey)
        return [];
      const name = row.name.trim() || `レシピ${rowIndex + 1}`;
      const entry = individualResults?.entries.find((e) =>
        entryMatchesRow(e.snapshot, row, rowIndex),
      );
      const entryIndex = entry
        ? (individualResults?.entries.indexOf(entry) ?? -1)
        : -1;
      // Pool task labels are 「<name>：<pass>」, so match on the
      // prefix; a lone target row needs no label match at all —
      // while this list is up, that row IS the run.
      const active =
        targetCount <= 1 ||
        (progressInfo?.activeTasks.some(
          (t) => t.label === name || t.label.startsWith(`${name}：`),
        ) ??
          false);
      const done = entry !== undefined && !entry.provisional;
      return [
        {
          key: row.key,
          name,
          state: done
            ? entry.verifyFailed
              ? "verifyFailed"
              : entry.result.found
                ? "found"
                : "notFound"
            : entry
              ? entry.result.found
                ? "provisional"
                : "provisionalNone"
              : active
                ? "running"
                : "waiting",
          steps: entry?.result.steps.length,
          selected: entryIndex >= 0 && entryIndex === clampedEntryIndex,
          onSelect: () => selectRow(row),
        },
      ];
    });
  } else if (individualResults && individualResults.entries.length >= 1) {
    statusItems = individualResults.entries.map((entry, i) => {
      const rowIndex = rows.findIndex((r, ri) =>
        entryMatchesRow(entry.snapshot, r, ri),
      );
      return {
        key: rowIndex >= 0 ? rows[rowIndex]!.key : `entry-${i}`,
        name: entry.snapshot.name || entry.snapshot.recipeLevel,
        state: entry.verifyFailed
          ? "verifyFailed"
          : entry.provisional
            ? entry.result.found
              ? "provisional"
              : "provisionalNone"
            : entry.result.found
              ? "found"
              : "notFound",
        steps: entry.result.steps.length,
        selected: i === clampedEntryIndex,
        onSelect: () => selectEntry(i),
      };
    });
  }
  const statusDotCls = (state: StatusItem["state"]): string =>
    state === "found"
      ? "border-[var(--good)] bg-[var(--good)]"
      : state === "notFound" || state === "verifyFailed"
        ? "border-[var(--bad)] bg-[var(--bad)]"
        : state === "waiting"
          ? "border-[var(--border-strong)]"
          : "border-[var(--accent)] bg-[var(--accent)]";
  const statusMeta = (item: StatusItem): ReactNode => {
    switch (item.state) {
      case "found":
        return (
          <span className="num flex-none text-sm font-bold">
            {item.steps}手
          </span>
        );
      case "provisional":
        return (
          <span className="flex-none text-xs text-[var(--dim)]">
            暫定 {item.steps}手
          </span>
        );
      case "provisionalNone":
        return (
          <span className="flex-none text-xs text-[var(--dim)]">
            暫定結果なし
          </span>
        );
      case "notFound":
        return (
          <span className="flex-none text-xs text-[var(--dim)]">
            見つかりませんでした
          </span>
        );
      case "verifyFailed":
        return (
          <span className="flex-none text-xs text-[var(--dim)]">
            表示できません
          </span>
        );
      case "running":
        return (
          <span className="flex-none text-xs text-[var(--dim)]">
            実行中
          </span>
        );
      case "waiting":
        return (
          <span className="flex-none text-xs text-[var(--dim)]">―</span>
        );
    }
  };

  return (
    <>
      {/* Supporting pane (DESIGN.md §9.1/§9.3): at lg the inputs
          (set header, stats, recipes, build settings) stay in the
          main column and the run / progress / results / copy area
          move to a sticky side column. Below lg both wrappers are
          plain blocks, keeping the current reading order. */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,360px)] lg:items-start lg:gap-0">
        <div className="min-w-0 p-4 sm:p-6">
      <div className="mb-4">
        {/* Guide button pinned top-right (float); the set controls
            flow beside it when they fit and wrap below when narrow. */}
        <div className="float-right mb-2 ml-2">{guideButton}</div>
        <div className="flex flex-wrap items-center gap-2 overflow-hidden">
          <label
            id="recipe-set-select-label"
            className="sr-only"
            htmlFor="recipe-set-select"
          >
            保存済みレシピセット
          </label>
          <Dropdown
            id="recipe-set-select"
            ariaLabelledBy="recipe-set-select-label"
            className="min-w-0 basis-full sm:max-w-xs sm:flex-1 sm:basis-auto"
            disabled={setMutationPending}
            value={
              selectedSetId === null || deletedSetIds.has(selectedSetId)
                ? ""
                : String(selectedSetId)
            }
            onChange={(v) => {
              const set = visibleRecipeSets.find((s) => s.id === Number(v));
              if (set) loadSet(set);
            }}
            options={[
              ...(selectedSetId === null || deletedSetIds.has(selectedSetId)
                ? [{ value: "", label: "（未保存のセット）" }]
                : []),
              ...visibleRecipeSets.map((s) => ({
                value: String(s.id),
                label: `${s.name}（${s.items.length}レシピ）${s.id < 0 ? "（保存中…）" : ""}`,
              })),
            ]}
          />
          {confirmNewSet && dirty ? (
            <>
              <span className="text-sm text-[var(--bad)]">
                未保存の変更があります。破棄して新規セットにしますか？
              </span>
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending}
                onClick={newSet}
              >
                破棄して新規セット
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending}
                onClick={() => setConfirmNewSet(false)}
              >
                やめる
              </button>
            </>
          ) : (
            <button
              type="button"
              className={btnCls}
              disabled={setMutationPending}
              onClick={() => {
                // Guard against losing unsaved input (e.g. several
                // recipes typed in but not yet saved as a set).
                if (dirty) setConfirmNewSet(true);
                else newSet();
              }}
            >
              新規セット
            </button>
          )}
          {selectedSetId !== null &&
            (confirmDelete ? (
              <>
                <span className="text-sm text-[var(--bad)]">
                  {deleteSet.isPending
                    ? "セットを削除中…"
                    : "セットを削除しますか？"}
                </span>
                <button
                  type="button"
                  className={btnCls}
                  disabled={setMutationPending}
                  onClick={() =>
                    deleteSet.mutate({
                      id: selectedSetId,
                      revision: editRevisionRef.current,
                    })
                  }
                >
                  {deleteSet.isPending ? "削除中…" : "削除する"}
                </button>
                <button
                  type="button"
                  className={btnCls}
                  disabled={setMutationPending}
                  onClick={() => setConfirmDelete(false)}
                >
                  やめる
                </button>
              </>
            ) : (
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending}
                onClick={() => setConfirmDelete(true)}
              >
                セットを削除
              </button>
            ))}
        </div>
        {statsDifferFromSet && (
          <p className="mt-2 clear-both text-xs text-[var(--dim)]">
            <span
              className="rounded border border-[var(--border)] px-1 py-px"
              title="作業ステータス（CP・作業精度・加工精度・食事／薬品）がセット保存時の値と異なります"
            >
              変更あり
            </span>
          </p>
        )}

        <div className="mt-3">
          <label
            htmlFor="recipe-set-name"
            className="mb-1 block text-xs text-[var(--dim)]"
          >
            セット名
          </label>
          <input
            id="recipe-set-name"
            {...FIELDS.saveRecipeSet.name}
            className={inputCls}
            value={setName}
            placeholder="例：コスモエクスプローラーEX+用"
            onChange={(e) => {
              markDirty();
              setSetName(e.target.value);
            }}
          />
        </div>

        <div className="mt-2 flex flex-wrap gap-2">
          {renderSaveButtons()}
          <span className="flex items-center gap-1">
            <label id="auto-sort-criterion-label" htmlFor="auto-sort-criterion" className="text-xs text-[var(--dim)]">
              並び替え
            </label>
            <Dropdown
              id="auto-sort-criterion"
              ariaLabelledBy="auto-sort-criterion-label"
              fieldClassName="px-2 py-1.5 text-sm"
              listSize="sm"
              value={sortCriterion}
              onChange={(v) =>
                setSortCriterion(
                  v as
                    | "difficulty"
                    | "name"
                    | "durability"
                    | "progress"
                    | "quality",
                )
              }
              options={[
                { value: "difficulty", label: "製作難易度順" },
                { value: "name", label: "名前順" },
                { value: "durability", label: "耐久順" },
                { value: "progress", label: "必要工数順" },
                { value: "quality", label: "最大品質順" },
              ]}
            />
            <button
              type="button"
              className={btnCls}
              disabled={rows.length < 2}
              onClick={sortRows}
            >
              並び替え
            </button>
          </span>
          {rows.length >= MAX_RECIPE_SET_ITEMS && (
            <span className="self-center text-xs text-[var(--dim)]">
              レシピは最大{MAX_RECIPE_SET_ITEMS}件までです
            </span>
          )}
        </div>
      </div>
      <div className="mt-8 border-t border-[var(--border-subtle)] pt-6">
        {statsSection}
      </div>
      <section
        aria-label="レシピ"
        className="mt-8 border-t border-[var(--border-subtle)] pt-6"
      >
        <h2 className="mb-1 text-base font-bold">レシピ</h2>
        <Note label="自動構築の仕様・注意" className="mb-2">
              条件を満たすスキル手順をビームサーチで探します。最適な手順が必ず見つかる保証はなく、見つからなくても存在しないことの証明にはなりません。条件によっては数十秒〜数分かかることがあります（途中で中止できます）。遅い場合は「探索の強さ」で深掘りモード・積極評価を切ってください。詳しい仕様は「計算ロジック解説」タブにあります。
            </Note>
        <ol className="mt-3 space-y-3">
          {rows.map((row, i) => {
            const expanded = row.key === effectiveExpandedRowKey;
            const status = rowStatus(row, i);
            return (
            <li
              key={row.key}
              data-guide={i === 0 ? "recipe" : undefined}
              className={`rounded-[var(--radius-md)] border-[1.5px] ${
                expanded
                  ? "border-[var(--accent)] bg-[var(--surface-alt)]"
                  : "border-[var(--border-subtle)] bg-[var(--surface)]"
              }`}
            >
              {/* Row header: always visible, and the toggle target
                  (DESIGN.md §9.3). The row carries no padding of its
                  own; the button owns the header zone outright, with
                  an explicit w-full — a <button> at width:auto sizes
                  to its content instead of filling the row (measured
                  on the real page at 222×36px over the name only,
                  even with negative margins — 2026-12-26, user
                  report), which left most of the frame dead. A
                  collapsed row's button also wraps the summary line,
                  so the whole row frame toggles; an expanded row's
                  button is the header band above the inputs, which
                  live in the padded block below, outside the button,
                  so editing them never collapses the row. Clicking a
                  closed row opens and selects it (with its linked
                  result); clicking the open row collapses it,
                  leaving the selection untouched. The button
                  also opts out of the global 36px min-height
                  for controls (theme.css @layer base) via
                  min-h-0: expanded, its natural height is only
                  32px (12px top padding + the 20px title row),
                  so the min-height stretched it to 36px and
                  Chrome centered the contents in the surplus,
                  dropping the title row 2px below its collapsed
                  position (title top measured 15px expanded vs
                  13px collapsed from the row's top border, in
                  the user's screenshots and in headless Chrome
                  — 2026-12-26, user report). A full-width row
                  header needs no tap-target floor; with min-h-0
                  both states put the title at the same 13px. */}
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => toggleRow(row)}
                className={`block w-full min-h-0 px-3 pt-3 text-left sm:px-4 ${
                  expanded ? "" : "pb-3"
                }`}
              >
                <span className="flex items-center gap-2">
                  <span className="num shrink-0 text-sm font-bold text-[var(--dim)]">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">
                    {row.name.trim() || `レシピ${i + 1}`}
                  </span>
                  {status && (
                    <span
                      className={`num flex-none rounded-full border px-1.5 py-px text-[11px] font-bold ${status.cls}`}
                    >
                      {status.text}
                    </span>
                  )}
                  <span
                    aria-hidden="true"
                    className="flex-none text-xs text-[var(--dim)]"
                  >
                    {expanded ? "▴" : "▾"}
                  </span>
                </span>
                {!expanded && (
                  <span className="num mt-1 block truncate pl-6 text-[13px] text-[var(--dim)]">
                    {row.recipeLevel || "製作難易度 未選択"}
                    {`／耐久 ${row.durabilityMax ?? "—"}／必要工数 ${row.requiredProgress ?? "—"}／最大品質 ${row.requiredQuality ?? "—"}／初期品質 ${row.initialQuality ?? 0}`}
                  </span>
                )}
              </button>
              {expanded && (
                <div className="px-3 pb-3 sm:px-4">
              <div className="mt-2 flex items-center gap-2">
                <label className="sr-only" htmlFor={`auto-name-${row.key}`}>
                  レシピ{i + 1}の名前
                </label>
                <input
                  id={`auto-name-${row.key}`}
                  {...FIELDS.saveRecipeSet.items.name}
                  className={`${inputCls} min-w-0 flex-1`}
                  value={row.name}
                  placeholder={`レシピ${i + 1}の名前（任意）`}
                  onChange={(e) => updateRow(row.key, { name: e.target.value })}
                />
                <button
                  type="button"
                  className={smallBtnCls}
                  aria-label={`レシピ${i + 1}を複製`}
                  disabled={rows.length >= MAX_RECIPE_SET_ITEMS}
                  onClick={() => {
                    markDirty();
                    setRows((prev) => {
                      const next = [...prev];
                      next.splice(i + 1, 0, { ...row, key: blankRow().key });
                      return next;
                    });
                  }}
                >
                  複製
                </button>
                <button
                  type="button"
                  className={smallBtnCls}
                  aria-label={`レシピ${i + 1}を削除`}
                  disabled={rows.length <= 1}
                  onClick={() => {
                    markDirty();
                    setRows((prev) => prev.filter((r) => r.key !== row.key));
                  }}
                >
                  ✕
                </button>
              </div>
              {/* Recipe figures on one row, same as the manual tab
                  (2026-12-26): digit-sized fields in a wrapping
                  flex row. */}
              <div className="mt-2 flex flex-wrap items-start gap-2">
                <div className="w-48 min-w-36 max-w-full shrink">
                  <label
                    htmlFor={`auto-diff-${row.key}`}
                    className="mb-1 block text-xs text-[var(--dim)]"
                  >
                    製作難易度
                  </label>
                  <Dropdown
                    id={`auto-diff-${row.key}`}
                    ariaLabel={`レシピ${i + 1} 製作難易度`}
                    fieldClassName="num px-2 py-1.5 text-base"
                    value={row.recipeLevel}
                    onChange={(v) =>
                      updateRow(row.key, { recipeLevel: v })
                    }
                    options={[
                      { value: "", label: "（未選択）" },
                      ...(row.recipeLevel !== "" &&
                      !difficulties.some((d) => d.label === row.recipeLevel)
                        ? [{ value: row.recipeLevel, label: row.recipeLevel }]
                        : []),
                      ...difficulties.map((d) => ({
                        value: d.label,
                        label: DIFFICULTY_NOTES[d.label]
                          ? `${d.label}（${DIFFICULTY_NOTES[d.label]}）`
                          : d.label,
                      })),
                    ]}
                  />
                </div>
                <RowNum
                  id={`auto-dur-${row.key}`}
                  label="耐久"
                  ariaLabel={`レシピ${i + 1} 耐久`}
                  value={row.durabilityMax}
                  widthCls="w-20"
                  field={FIELDS.saveRecipeSet.items.durabilityMax}
                  onChange={(v) => updateRow(row.key, { durabilityMax: v })}
                />
                <RowNum
                  id={`auto-prog-${row.key}`}
                  label="必要工数"
                  ariaLabel={`レシピ${i + 1} 必要工数`}
                  value={row.requiredProgress}
                  widthCls="w-28"
                  field={FIELDS.saveRecipeSet.items.requiredProgress}
                  onChange={(v) => updateRow(row.key, { requiredProgress: v })}
                />
                <RowNum
                  id={`auto-qual-${row.key}`}
                  label="最大品質"
                  ariaLabel={`レシピ${i + 1} 最大品質`}
                  value={row.requiredQuality}
                  widthCls="w-28"
                  field={FIELDS.saveRecipeSet.items.requiredQuality}
                  onChange={(v) => updateRow(row.key, { requiredQuality: v })}
                />
                <RowNum
                  id={`auto-init-${row.key}`}
                  label="初期品質"
                  ariaLabel={`レシピ${i + 1} 初期品質`}
                  value={row.initialQuality}
                  placeholder="0"
                  widthCls="w-28"
                  field={FIELDS.saveRecipeSet.items.initialQuality}
                  onChange={(v) => updateRow(row.key, { initialQuality: v })}
                />
              </div>
              <div className="mt-1.5 flex justify-end">
                <button
                  type="button"
                  className={smallBtnCls}
                  aria-label={`レシピ${i + 1}だけ自動構築`}
                  disabled={searching || statsMissing}
                  onClick={() => void runSearch(row.key)}
                >
                  {searchingRowKey === row.key
                    ? "自動構築中…"
                    : "このレシピだけ自動構築"}
                </button>
              </div>
                </div>
              )}
            </li>
            );
          })}
        </ol>
        <Note label="製作難易度の選び方（Lv100）" className="mt-1">
          ゲーム内の製作レベルに合わせて選択します。「高難易度レシピ」は「100◆」、コスモEX+高難易度は「100★★★★◆」を選択してください。ただし、マスターシップミッションの係数は「100★〜★★★★」を使用します。
        </Note>

        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={btnCls}
            disabled={rows.length >= MAX_RECIPE_SET_ITEMS}
            onClick={() => {
              markDirty();
              const added = blankRow(currentRecipe.recipeLevel);
              setRows((prev) => [...prev, added]);
              setSelectedRowKey(added.key);
              setCollapsedAll(false);
            }}
          >
            レシピ行を追加
          </button>
          <button
            type="button"
            className={btnCls}
            disabled={
              rows.length >= MAX_RECIPE_SET_ITEMS || manualStepCount === 0
            }
            onClick={() => {
              markDirty();
              onCosmicChange(currentRecipe.cosmicSteadyHandAllowed);
              const added = {
                ...blankRow(currentRecipe.recipeLevel),
                name: currentRecipe.name,
                durabilityMax: currentRecipe.durabilityMax,
                requiredProgress: currentRecipe.requiredProgress,
                requiredQuality: currentRecipe.requiredQuality,
                initialQuality: currentRecipe.initialQuality,
              };
              setRows((prev) => [...prev, added]);
              setSelectedRowKey(added.key);
              setCollapsedAll(false);
            }}
          >
            手動構築レシピから追加
          </button>
          {renderSaveButtons()}
        </div>

        <div data-guide="skills" className="mt-4 border-t border-[var(--border-subtle)] pt-3">
          <h3 className="text-sm font-bold">使用できるスキル</h3>
          <div className="mt-2 flex items-start gap-2">
            <input
              id="auto-meister"
              type="checkbox"
              className="mt-1"
              checked={allowMeister}
              disabled={searching}
              onChange={(e) => {
                markDirty();
                setAllowMeister(e.target.checked);
              }}
            />
            <div className="text-sm">
              <label htmlFor="auto-meister" className="font-bold">
                マイスター専用スキルを許可
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                マイスタークラスで製作する場合にオンにしてください（候補にクイックイノベーション・一心不乱を含めます。設計変更は対象外）。セットと一緒に保存されます。
              </span>
            </div>
          </div>
          <div className="mt-2 flex items-start gap-2">
            <input
              id="auto-cosmic"
              type="checkbox"
              className="mt-1"
              checked={cosmic}
              onChange={(e) => {
                markDirty();
                onCosmicChange(e.target.checked);
              }}
            />
            <div className="text-sm">
              <label htmlFor="auto-cosmic" className="font-bold">
                コスモステディハンド使用可
              </label>
              <Note label="コスモステディハンドとは・複数レシピでの扱い">
                コンテンツアクション2が使えるレシピの場合にオンにします。CP消費なし・1製作1回までで、続く3ターンのアクションが確実に成功するため、効果中に限りヘイスティタッチ／デアリングタッチ／突貫作業も候補に含めます。
                設定はレシピセット全体で共通です。全レシピで使える場合のみオンにし、混在する場合はオフにしてください。セットと一緒に保存されます。
              </Note>
            </div>
          </div>
        </div>

      </section>

      <section
        id="auto-build-settings"
        aria-label="構築設定"
        className="mt-8 border-t border-[var(--border-subtle)] pt-6"
      >
        <h2 className="mb-1 text-base font-bold">構築設定</h2>
        <div data-guide="mode" className="mb-3 flex flex-wrap items-center gap-2">
          <span id="auto-mode-label" className="text-sm font-bold">
            自動構築モード
          </span>
          <div
            role="group"
            aria-labelledby="auto-mode-label"
            className="flex overflow-hidden rounded-md border border-[var(--border-strong)]"
          >
            {(
              [
                ["individual", "個別マクロ"],
                ["shared", "共用マクロ"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                disabled={searching}
                className={`px-4 py-1.5 text-sm disabled:opacity-50 ${
                  mode === value
                    ? "bg-[var(--accent)] font-bold text-[var(--on-accent)] hover:bg-[var(--accent-hover)]"
                    : "bg-[var(--surface-alt)] text-[var(--text)] hover:bg-[var(--bg)]"
                }`}
                onClick={() => {
                  if (mode === value) return;
                  setMode(value);
                  setIndividualResults(null);
                  setSharedResult(null);
                  setSelectedEntryIndex(0);
                  setSelectedGroupIndex(0);
                  setError("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="text-xs text-[var(--dim)]">
            {mode === "shared"
              ? "複数レシピ向け（上級者向け）：全レシピを1つのマクロで完成"
              : "レシピごとに別々のマクロを自動構築"}
          </span>
        </div>

        <div data-guide="objective">
          <h3 className="text-sm font-bold">手数の設定</h3>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="auto-max-steps"
                className="mb-1 block text-xs text-[var(--dim)]"
              >
                最大手数
              </label>
              <CountInput
                id="auto-max-steps"
                min={5}
                max={60}
                className={`${inputCls} w-24`}
                value={maxSteps}
                disabled={searching || guideActive}
                onCommit={onMaxStepsChange}
              />
            </div>
            <span className="pb-2 text-xs text-[var(--dim)]">
              既定30手（マクロ2本分）。設定は保存されます
            </span>
          </div>

          {sharedSearch && (
            <div className="mt-3 flex items-start gap-2">
              <input
                id="auto-tail-overrun"
                type="checkbox"
                className="mt-1"
                checked={tailOverrunOn}
                disabled={searching}
                onChange={(e) => onTailOverrunOnChange(e.target.checked)}
              />
              <div className="text-sm">
                <label htmlFor="auto-tail-overrun" className="font-bold">
                  末尾の作業アクションのはみ出しを許容
                </label>
                <span className="mt-1 flex items-center gap-1 text-xs text-[var(--dim)]">
                  空振りはレシピごとに
                  <label
                    htmlFor="auto-tail-overrun-count"
                    className="sr-only"
                  >
                    許容する空振り回数
                  </label>
                  <CountInput
                    id="auto-tail-overrun-count"
                    min={1}
                    max={3}
                    className="num w-16 shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)]"
                    value={tailOverrunCount}
                    disabled={searching || !tailOverrunOn}
                    onCommit={onTailOverrunCountChange}
                  />
                  回まで
                </span>
                <Note label="末尾はみ出しとは">
                  既定では全レシピが同じ最終手で完成する共用マクロだけを探します。オンにすると、品質に届いた後の作業アクション連打の途中で先に完成し、残りの行が「現在の状態では使用できません」の空振りになる形も認めます。数値条件のばらつきを吸収できるため、まとめられる組み合わせが増えることがあります。品質に届く前に完成する形は、オンでも認めません。
                </Note>
              </div>
            </div>
          )}

          {sharedSearch && (
            <div className="mt-3 flex items-start gap-2">
              <input
                id="auto-max-step-diff-on"
                type="checkbox"
                className="mt-1"
                checked={maxStepDiffOn}
                disabled={searching}
                onChange={(e) => onMaxStepDiffOnChange(e.target.checked)}
              />
              <div className="text-sm">
                <label htmlFor="auto-max-step-diff-on" className="font-bold">
                  個別マクロとの手数差を制限する
                </label>
                <span className="mt-1 flex items-center gap-1 text-xs text-[var(--dim)]">
                  個別マクロ比＋
                  <label htmlFor="auto-max-step-diff" className="sr-only">
                    許容する手数差
                  </label>
                  <CountInput
                    id="auto-max-step-diff"
                    min={0}
                    max={60}
                    className="num w-16 shrink-0 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)]"
                    value={maxStepDiffCount}
                    disabled={searching || !maxStepDiffOn}
                    onCommit={onMaxStepDiffCountChange}
                  />
                  手まで
                </span>
                <Note label="手数差の制限の仕様">
                  共用マクロは、レシピごとに単独で探した個別マクロ（手数最小）より手数が増えることがあります。オンにすると、どれか1レシピでも「共用マクロの手数
                  −
                  個別マクロの手数」が指定値を超えた共用案は採用せず、より小さい組み合わせを試します。判定は平均ではなく、最も増えたレシピの手数差で行います（例：＋3手までに制限すると、1レシピだけ＋7手になる4レシピ共用は採用されず、そのレシピを外した組み合わせや、＋3手以内に収まる2件の組み合わせが候補になります）。
                  採用しなかった共用案は結果の下部に畳んで表示します。個別マクロの手数も自動構築の結果のため、本当に最短とは限りません。
                </Note>
              </div>
            </div>
          )}

          {sharedSearch && (
            <div className="mt-3 text-sm">
              <p className="font-bold">グループ分け方式</p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                設定は保存されます。
              </p>
              <div
                role="radiogroup"
                aria-label="グループ分け方式"
                className="mt-1.5 space-y-1"
              >
                {(
                  [
                    [
                      "mid",
                      `中規模優先（既定）：${rows.length}件中最大${midGroupingSizeCap(rows.length)}件の組み合わせから試す`,
                    ],
                    [
                      "legacy",
                      `大規模優先：${rows.length}件全件から大きい組み合わせ順に試す`,
                    ],
                    ["both", "両方：2つの方式を試して良い方を採用"],
                  ] as [GroupingStrategy, string][]
                ).map(([value, label]) => (
                  <label
                    key={value}
                    className="flex items-start gap-2 py-0.5"
                  >
                    <input
                      type="radio"
                      name="auto-grouping-strategy"
                      className="mt-1 shrink-0"
                      checked={groupingStrategy === value}
                      disabled={searching}
                      onChange={() => onGroupingStrategyChange(value)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <Note label="グループ分け方式の仕様">
              「中規模優先」（既定）は組み合わせの大きさを登録レシピ数の半分程度までに絞って試します。「大規模優先」は全レシピ共用から大きい順に試します。「両方」は2方式を実行してグループ数が少ない方を採用しますが、探索時間は増えます。
            </Note>
            </div>
          )}

        </div>

        {/* 詳細設定 (探索の強さ・最小手数保証) lives in a non-modal
            drawer (DESIGN.md §9.2): these settings stay at their
            defaults in normal use, so they leave the settings flow;
            the trigger keeps an information scent (what is inside,
            and the current values as a summary). */}
        <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold">
              詳細設定（探索の強さ・最小手数保証）
            </span>
            <button
              type="button"
              className={btnCls}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              詳細設定を開く
            </button>
          </div>
          <p className="num mt-1 text-xs text-[var(--dim)]">
            現在の設定：{strengthSummary}
          </p>
        </div>
        {drawerOpen && (
          // Step 2.5: the drawer opens inside the app frame instead
          // of at the browser window's edge (the design sample's
          // grammar). The wrapper spans the frame — it positions
          // against App's relative frame container, since no
          // ancestor between here and there is positioned — and is
          // click-through; the panel sticks to the viewport top
          // while the page scrolls, so it reads as a panel docked
          // to the frame's right edge at full viewport height.
          // Still non-modal (DESIGN.md §9.2): the tool stays
          // usable, and the guide's per-frame re-measured
          // spotlight keeps tracking the panel.
          <div className="pointer-events-none absolute inset-0 z-40">
          <div
            role="complementary"
            aria-label="詳細設定（探索の強さ・最小手数保証）"
            className="drawer-panel pointer-events-auto sticky top-0 ml-auto h-[100dvh] w-[min(360px,92%)] overflow-y-auto rounded-l-[var(--radius-lg)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-base font-bold">
                詳細設定（探索の強さ・最小手数保証）
              </h3>
              <button
                type="button"
                className={smallBtnCls}
                onClick={() => setDrawerOpen(false)}
              >
                閉じる
              </button>
            </div>
            <div data-guide="strength">
            <p className="mt-1 text-xs text-[var(--dim)]">
              深掘りモードと積極評価は既定でオン、並列実行数引き上げ・失敗時の食事・薬品提案・最小手数保証は既定でオフです。遅い場合は、まず時間のかかる深掘りモードを切り、それでも遅ければ積極評価も切ってください。設定は保存されます。{guideActive && "（ガイド中はお試しのため最軽量設定です。ガイドを終えると元の設定に戻ります）"}
            </p>
          <div className="mt-2 flex items-start gap-2">
            <input
              id="auto-deep-search"
              type="checkbox"
              className="mt-1"
              checked={effectiveDeepSearchOn}
              disabled={searching || guideActive}
              onChange={(e) => onDeepSearchChange(e.target.checked)}
            />
            <div className="text-sm">
              <label htmlFor="auto-deep-search" className="font-bold">
                深掘りモード
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                探索の途中で残す候補を大幅に増やし、より短い手順を見つけやすくします（単一・個別・共用すべてに適用）。
              </span>
              <Note label="深掘りモードの仕様・所要時間">
                途中で残す候補の上限を、進み具合の似た候補同士の枠あたり7件から200件に広げるため、深掘りオフ時には途中で候補から外れてしまう手順も残り、より短いマクロが見つかることがあります。
                代わりに自動構築時間はおおむね10倍前後になり、単一レシピでも数秒〜十数秒、共用マクロで組み合わせを多く試す場合は数分かかることがあります（途中で中止できます）。深掘り時は深掘りオフ時の自動構築も実行して良い方を採用するため、結果が悪くなることはありません。
                なお単一レシピでは、深掘りの代わりに、見つかった手順より1手短い目標手数での再探索と改善パスを自動で行います。
              </Note>
            </div>
          </div>
          <div className="mt-2 flex items-start gap-2">
            <input
              id="auto-aggressive-eval"
              type="checkbox"
              className="mt-1"
              checked={effectiveAggressiveEvalOn}
              disabled={searching || guideActive}
              onChange={(e) => onAggressiveEvalChange(e.target.checked)}
            />
            <div className="text-sm">
              <label htmlFor="auto-aggressive-eval" className="font-bold">
                積極評価
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                手数最小（共用マクロ含む）では、通常の評価に加えて「手数を減らすことを優先し、CPの消費をあまり気にしない」評価と、インナークワイエットの価値を比例で見る「線形評価」でも探索し、最も短い方を採用します。探索時間は増えます。
              </span>
              <Note label="積極評価の仕様・所要時間">
              手数の少なさを重視した評価でも探索し、通常の評価と良い方を採用します。オフにすると速くなりますが、CPに余裕がある条件で手数が増えることがあります。既定はオンです。
            </Note>
            </div>
          </div>
          <div className="mt-3 flex items-start gap-2">
            <input
              id="auto-parallel-boost"
              type="checkbox"
              className="mt-1"
              checked={effectiveParallelBoostOn}
              disabled={searching || guideActive}
              onChange={(e) => onParallelBoostChange(e.target.checked)}
            />
            <div className="text-sm">
              <label htmlFor="auto-parallel-boost" className="font-bold">
                並列実行数引き上げ（高速化）
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                超ハイスペック向け。マクロの品質は変わらず、探索が速くなります。CPUとメモリを多く使う高負荷な設定です。すべての並列探索に適用されます。
                {parallelWorkerCapWithBoost > parallelWorkerCapWithoutBoost
                  ? `現在の環境では上限${parallelWorkerCapWithoutBoost}件 → ${parallelWorkerCapWithBoost}件で、メモリ予算も引き上げられます。`
                  : `現在の環境では上限${parallelWorkerCapWithoutBoost}件のままですが、メモリ予算は引き上げられます。`}
              </span>
              <Note label="並列実行数引き上げの仕様・注意">
              結果は変わらず、探索が速くなります。代わりにCPUとメモリを多く使います。既定はオフです。CPUやメモリに余裕がある場合にオンにしてください。並列実行が使えない環境では、オンでも自動的に1つずつ順に実行します。
            </Note>
            </div>
          </div>
          <div className="mt-3 flex items-start gap-2">
            <input
              id="auto-food-proposal"
              type="checkbox"
              className="mt-1"
              checked={effectiveFoodProposalOn}
              disabled={searching || guideActive}
              onChange={(e) => onFoodProposalChange(e.target.checked)}
            />
            <div className="text-sm">
              <label htmlFor="auto-food-proposal" className="font-bold">
                失敗時の食事・薬品提案
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                構築できなかった場合に、食事・薬品を変えると通る組み合わせを提案します。探索中に惜しい手順の候補を保持するため、探索が少し重くなります。既定はオフです。
              </span>
            </div>
          </div>
          <div className="mt-3 flex items-start gap-2">
            <input
              id="auto-certify"
              type="checkbox"
              className="mt-1"
              checked={effectiveCertifyOn}
              disabled={searching || guideActive}
              onChange={(e) => onCertifyChange(e.target.checked)}
            />
            <div className="text-sm">
              <label htmlFor="auto-certify" className="font-bold">
                最小手数保証
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                見つけた手順より短い手順が存在しないことを大きな探索量で証明します。探索量は1レシピあたり1目標2500万通りまで、対象レシピ全体の合計で1億通りまでで、上限に達したレシピは未認証のまま終わります。条件によっては数分〜数十分かかることがあります。既定はオフです。
              </span>
            </div>
          </div>
            </div>
          </div>
          </div>
        )}

      </section>
        </div>
        {/* Side column: the wash background and the divider live
            on this full-height outer column (stretched to the grid
            row), while the sticky / internal-scroll behaviour
            lives on the inner box. When the sticky box alone
            carried the background, the wash ended where its content
            ended and the frame's white surface showed below it
            whenever the main column was the taller one. */}
        <div className="min-w-0 border-t border-[var(--border-subtle)] bg-[var(--surface-alt)] lg:self-stretch lg:border-l lg:border-t-0">
        <div className="min-w-0 p-4 sm:p-6 lg:sticky lg:top-0 lg:max-h-[100dvh] lg:overflow-y-auto lg:px-4 lg:py-6 [&>*:first-child]:mt-0">

      <section aria-label="構築実行" className="mt-6">
        <h2 className="mb-2 text-[13px] font-bold text-[var(--dim)]">構築実行</h2>
        <div data-guide="run">
          {searching ? (
            <button
              type="button"
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2.5 text-sm font-bold hover:bg-[var(--surface-alt)]"
              onClick={() => {
                cancelRef.current = true;
                cancelSearchPool();
              }}
            >
              自動構築を中止
            </button>
          ) : (
            <button
              type="button"
              className="w-full rounded-md bg-[var(--accent)] px-4 py-3 text-base font-bold text-[var(--on-accent)] hover:bg-[var(--accent-hover)] active:bg-[var(--accent-active)] disabled:opacity-50"
              disabled={statsMissing}
              onClick={() => void runSearch()}
            >
              {sharedSearch
                ? "共用マクロを自動構築する"
                : multi
                  ? "個別マクロを自動構築する"
                  : "自動構築する"}
            </button>
          )}
          {statsMissing && (
            <p role="status" className="mt-2 text-sm text-[var(--warn)]">
              まず上の「ステータス」に最大CP・作業精度・加工精度（素）を入力してください。入力した値はこのブラウザに保存されます。
            </p>
          )}
        </div>

        {searching && (
          <div
            role="status"
            aria-live="polite"
            className="num mt-4 text-sm"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-bold">
                {progressInfo?.label ?? "自動構築中"}
                {effectiveDeepSearchOn
                  ? "（深掘りモード）"
                  : ""}
              </span>
              <span className="text-xs text-[var(--dim)]">
                経過 {Math.floor(searchElapsedSec / 60)}:
                {String(searchElapsedSec % 60).padStart(2, "0")}
              </span>
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--track)]"
              role="progressbar"
              aria-label="自動構築の進捗"
              aria-valuemin={0}
              aria-valuemax={progressInfo?.total || undefined}
              aria-valuenow={
                progressInfo && progressInfo.total > 0
                  ? progressInfo.completed
                  : undefined
              }
            >
              {progressInfo && progressInfo.total > 0 ? (
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{
                    width: `${Math.min(100, (progressInfo.completed / progressInfo.total) * 100)}%`,
                  }}
                />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--accent)]" />
              )}
            </div>
            <p className="mt-2 min-h-[2rem] text-[13px] leading-snug">
              <span className="font-bold">
                {progressInfo && progressInfo.total > 0
                  ? `${progressInfo.completed}/${progressInfo.total}件完了`
                  : progressInfo
                    ? `試行${progressInfo.completed}件完了`
                    : "探索を開始しています"}
              </span>
              <span className="text-[var(--dim)]">
                {progressInfo
                  ? `／${progressInfo.explored.toLocaleString()}通りを評価／${
                      progressInfo.workers > 1
                        ? `並列${progressInfo.workers}件で実行中`
                        : "並列探索なし"
                    }`
                  : ""}
                {progressInfo?.detail ? `／${progressInfo.detail}` : ""}
                {progressInfo && searchMemoryLimited()
                  ? "／メモリ使用量を抑えるため一部の探索は順番待ち中"
                  : ""}
              </span>
            </p>
            {progressInfo &&
              progressInfo.workers > 1 &&
              sharedSearch && (
              <ul
                className="mt-3 space-y-1.5"
                aria-label="並列探索の状況"
              >
                {Array.from(
                  {
                    length: Math.min(
                      15,
                      Math.max(
                        progressInfo.workers,
                        progressInfo.activeTasks.length,
                      ),
                    ),
                  },
                  (_, i) => progressInfo.activeTasks[i] ?? null,
                ).map((task, i) =>
                  task ? (
                    <li
                      key={i}
                      className="flex min-w-0 items-center gap-2 text-[13px]"
                    >
                      <span
                        aria-hidden="true"
                        className="h-[9px] w-[9px] flex-none rounded-full border-2 border-[var(--accent)] bg-[var(--accent)]"
                      />
                      <span
                        className="min-w-0 truncate font-bold"
                        title={task.label}
                      >
                        {task.label}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-right text-xs text-[var(--dim)]"
                        title={
                          task.detail ??
                          (task.depth > 0
                            ? `${task.depth}手目まで／候補${task.beamSize.toLocaleString()}件／${task.explored.toLocaleString()}通りを評価`
                            : "探索を開始しています")
                        }
                      >
                        {task.detail ??
                          (task.depth > 0
                            ? `${task.depth}手目まで／候補${task.beamSize.toLocaleString()}件／${task.explored.toLocaleString()}通りを評価`
                            : "探索を開始しています")}
                      </span>
                    </li>
                  ) : (
                    <li
                      key={i}
                      className="flex min-w-0 items-center gap-2 text-[13px] text-[var(--dim)]"
                    >
                      <span
                        aria-hidden="true"
                        className="h-[9px] w-[9px] flex-none rounded-full border-2 border-[var(--border-strong)]"
                      />
                      <span className="font-bold">待機中</span>
                      <span className="text-xs">未使用</span>
                    </li>
                  ),
                )}
              </ul>
            )}
          </div>
        )}
        {error && (
          <p
            role="alert"
            className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2 text-sm font-bold text-[var(--warn)]"
          >
            {error}
          </p>
        )}

        {/* The one per-recipe list (see statusItems above): live
            progress during a run, the result index after it. It
            sits between the progress block and the result detail,
            so a row click switches the detail and the copy area
            below without anything moving. */}
        {statusItems && (
          <ul
            className="mt-3 space-y-0.5"
            aria-label="レシピごとの進捗と結果"
          >
            {statusItems.map((item) => (
              <StatusListRow
                key={item.key}
                name={item.name}
                dotCls={statusDotCls(item.state)}
                nameCls={
                  item.state === "running"
                    ? "font-bold"
                    : item.selected
                      ? "font-semibold"
                      : item.state === "waiting"
                        ? "text-[var(--dim)]"
                        : ""
                }
                meta={statusMeta(item)}
                selected={item.selected}
                sig={`${item.state}:${item.steps ?? ""}`}
                onSelect={item.onSelect}
              />
            ))}
          </ul>
        )}

        {individualResults && individualResults.entries.length > 0 && (
          <div>
            {individualResults.total > 1 && (
              <>
                <p
                  className={`mt-4 text-sm font-bold ${
                    individualResults.entries.every(
                      (e) => e.result.found && !e.verifyFailed,
                    ) &&
                    individualResults.entries.length ===
                      individualResults.total
                      ? "text-[var(--good)]"
                      : "text-[var(--warn)]"
                  }`}
                >
                  個別マクロの自動構築（手数最小）：
                  {individualResults.total}件中
                  {
                    individualResults.entries.filter(
                      (e) => e.result.found && !e.verifyFailed,
                    ).length
                  }
                  件でマクロが見つかりました。
                </p>
                <p className="num mt-1 text-xs text-[var(--dim)]">
                  合計
                  {individualResults.entries
                    .reduce((sum, e) => sum + e.result.explored, 0)
                    .toLocaleString()}
                  通りを評価／
                  {(individualResults.elapsedSec ?? 0).toFixed(1)}
                  秒
                  {individualResults.parallelWorkers &&
                  individualResults.parallelWorkers > 1
                    ? `（並列${individualResults.parallelWorkers}件）`
                    : ""}
                  。
                </p>
              </>
            )}
            {/* The selected entry's detail (DESIGN.md §9.3); the
                per-recipe list that selects it is the unified
                status list above; a single result keeps its one
                list row above the detail. */}
            {(() => {
              const i = Math.min(
                selectedEntryIndex,
                individualResults.entries.length - 1,
              );
              const entry = individualResults.entries[i];
              if (!entry) return null;
              return entry.verifyFailed ? (
                <div className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2">
                  <p className="text-sm font-bold text-[var(--warn)]">
                    {(individualResults.total > 1 || entry.snapshot.name) &&
                      `${entry.snapshot.name}：`}
                    自動構築の結果がシミュレーションで条件を満たさなかったため、表示しませんでした。
                  </p>
                </div>
              ) : (
                <SingleResult
                  provisional={entry.provisional}
                  title={
                    individualResults.total > 1 || entry.snapshot.name
                      ? `${entry.snapshot.name}（${entry.snapshot.recipeLevel}）`
                      : undefined
                  }
                  result={entry.result}
                  snapshot={entry.snapshot}
                  cpLimit={stats.cp}
                  stats={stats}
                  cosmic={cosmic}
                  allowMeister={allowMeister}
                  baseStats={baseStats}
                  foodProposalOn={effectiveFoodProposalOn}
                  skills={skills}
                  difficulties={difficulties}
                  onShowInCopyArea={(steps) => {
                    const label = singleResultLabel(entry.snapshot);
                    showInCopyArea({
                      label,
                      name: entry.snapshot.name || label,
                      recipes: [
                        {
                          name: entry.snapshot.name || label,
                          recipeLevel: entry.snapshot.recipeLevel,
                          durabilityMax: entry.snapshot.durabilityMax,
                          requiredProgress:
                            entry.snapshot.requiredProgress,
                          requiredQuality: entry.snapshot.requiredQuality,
                          initialQuality:
                            entry.snapshot.initialQuality || null,
                        },
                      ],
                      steps,
                      cosmicSteadyHandAllowed: cosmic,
                      recipe: {
                        recipeLevel: entry.snapshot.recipeLevel,
                        durabilityMax: entry.snapshot.durabilityMax,
                        requiredProgress: entry.snapshot.requiredProgress,
                        requiredQuality: entry.snapshot.requiredQuality,
                        initialQuality:
                          entry.snapshot.initialQuality || null,
                      },
                    });
                  }}
                  onLoadToManual={() =>
                    onLoadToManual({
                      name:
                        entry.snapshot.name ||
singleResultLabel(entry.snapshot),
                      steps: entry.result.steps,
                      cosmicSteadyHandAllowed: cosmic,
                      recipe: {
                        recipeLevel: entry.snapshot.recipeLevel,
                        durabilityMax: entry.snapshot.durabilityMax,
                        requiredProgress: entry.snapshot.requiredProgress,
                        requiredQuality: entry.snapshot.requiredQuality,
                        initialQuality: entry.snapshot.initialQuality || null,
                      },
                    })
                  }
                />
              );
            })()}
          </div>
        )}

        {sharedResult && (
          <div className="mt-3">
            <p
              className={`text-sm font-bold ${
                sharedResult.fullSetCovered
                  ? "text-[var(--good)]"
                  : "text-[var(--warn)]"
              }`}
            >
              {sharedResult.fullSetCovered
                ? `全${sharedRecipes.length}レシピを1つのマクロで共用できます。`
                : sharedResult.allCovered &&
                    sharedResult.rejectedGroups.length > 0
                  ? `個別マクロとの手数差の制限（+${sharedResult.maxStepDiff}手まで）を超える共用案を採用せず、全${sharedRecipes.length}レシピを分割案（${sharedResult.groups.length}グループ）で対応します。`
                  : sharedResult.allCovered
                    ? `全${sharedRecipes.length}レシピを1つのマクロにはまとめられませんでした。分割案（${sharedResult.groups.length}グループ）を提示します。`
                    : "一部のレシピは単独でも条件を満たすマクロが見つかりませんでした（存在しないことの証明ではありません）。"}
            </p>
            <p className="num mt-1 text-xs text-[var(--dim)]">
              合計{sharedResult.explored.toLocaleString()}通りを評価／
              {(sharedResult.elapsedMs / 1000).toFixed(1)}秒
              {sharedResult.parallelWorkers > 1
                ? `（並列${sharedResult.parallelWorkers}件）`
                : "（並列探索なし）"}
。
            </p>
            {sharedResult.strategyComparison.length > 1 && (
              <p className="num mt-1 text-xs text-[var(--dim)]">
                グループ分けの比較：
                {sharedResult.strategyComparison
                  .map(
                    (entry) =>
                      `${entry.strategy === "legacy" ? "大規模優先" : "中規模優先"} ${entry.groupCount}グループ（手数差合計${
                        entry.stepDiffTotal >= 0 ? "+" : ""
                      }${entry.stepDiffTotal}手）`,
                  )
                  .join("／")}
                →{" "}
                {sharedResult.groupingStrategyUsed === "legacy"
                  ? "大規模優先"
                  : "中規模優先"}
                を採用
              </p>
            )}
            {sharedResult.rejectedGroups.length > 0 && (
              <details className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2">
                <summary className="cursor-pointer py-1 text-sm font-bold text-[var(--warn)]">
                  手数差の制限（+{sharedResult.maxStepDiff}手まで）で採用しなかった共用案：
                  {sharedResult.rejectedGroups.length}件（開いて内訳を見る）
                </summary>
                <p className="mt-0.5 text-xs text-[var(--dim)]">
                  共用マクロ自体は見つかりましたが、最も手数が増えたレシピの手数差が制限を超えたため採用せず、
                  より小さい組み合わせを試しました。制限を緩めれば採用される可能性があります。
                </p>
                {sharedResult.rejectedGroups.map((rejected, ri) => (
                  <RejectedGroupResult
                    key={ri}
                    rejected={rejected}
                    recipes={sharedRecipes}
                  />
                ))}
              </details>
            )}
            {/* Several groups: list + selected detail, as with the
                individual results (DESIGN.md §9.3). */}
            {sharedResult.groups.length > 1 && (
              <ul className="mt-3 space-y-2" aria-label="共用マクロの結果一覧">
                {sharedResult.groups.map((group, gi) => {
                  const sel =
                    gi ===
                    Math.min(
                      selectedGroupIndex,
                      sharedResult.groups.length - 1,
                    );
                  const names = group.recipeIndices.map(
                    (ri) => sharedRecipes[ri]?.name ?? `レシピ${ri + 1}`,
                  );
                  return (
                    <li key={gi}>
                      <button
                        type="button"
                        aria-pressed={sel}
                        onClick={() => selectGroup(gi)}
                        className={`flex w-full items-baseline gap-2 border-[1.5px] px-3 py-2.5 text-left ${
                          sel
                            ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                            : "border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">
                          マクロ{gi + 1}：{names.join("＋")}
                        </span>
                        {group.found && (
                          <span className="num flex-none text-sm font-bold">
                            {group.steps.length}手
                          </span>
                        )}
                        <span className="flex-none text-xs text-[var(--dim)]">
                          {group.found ? "完了" : "見つかりませんでした"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {(() => {
              const gi = Math.min(
                selectedGroupIndex,
                sharedResult.groups.length - 1,
              );
              const group = sharedResult.groups[gi];
              if (!group) return null;
              return (
                <GroupResult
                  group={group}
                  groupNumber={gi + 1}
                  groupCount={sharedResult.groups.length}
                  recipes={sharedRecipes}
                  individualSteps={sharedResult.individualSteps}
                  setName={setName.trim()}
                  cpLimit={stats.cp}
                  stats={stats}
                  baseStats={baseStats}
                  foodProposalOn={effectiveFoodProposalOn}
                  skills={skills}
                  cosmic={cosmic}
                  onShowInCopyArea={(payload) => showInCopyArea(payload)}
                  onLoadToManual={onLoadToManual}
                />
              );
            })()}
          </div>
        )}
      </section>

      <MacroTextSection
        idPrefix="auto"
        title="マクロテキスト（コピペ欄）"
        steps={copyArea?.steps ?? []}
        skills={skills}
        splitSeOn={splitSeOn}
        onSplitSeChange={onSplitSeChange}
        sourceLabel={copyArea ? `表示中：${copyArea.label}` : undefined}
        emptyText="自動構築の結果がここに表示されます。編集する場合は、結果の「手動構築レシピに送る」を使ってください。"
      />
      {copyArea && (
        <div className="mt-2">
          <ShareLinkButton
            idPrefix="auto"
            skills={skills}
            difficulties={difficulties}
            snapshot={
              copyArea.shareBase
                ? {
                    ...copyArea.shareBase,
                    name: copyArea.name,
                    recipeLevel: copyArea.recipe.recipeLevel,
                    durabilityMax: copyArea.recipe.durabilityMax,
                    requiredProgress: copyArea.recipe.requiredProgress,
                    requiredQuality: copyArea.recipe.requiredQuality,
                    initialQuality: copyArea.recipe.initialQuality,
                    steps: copyArea.steps,
                  }
                : null
            }
          />
          <ShareLinkNote />
        </div>
      )}
      {copyArea && (
        <ProductionPlan steps={copyArea.steps} skills={skills} />
      )}
      {copyArea && (
        <CopyAreaReverse
          copyArea={copyArea}
          difficulties={difficulties}
          skills={skills}
          stats={stats}
          baseStats={baseStats}
          cosmic={cosmic}
          splitSeOn={splitSeOn}
        />
      )}
          </div>
        </div>
      </div>

      {guideStep !== null && (
        <GuideOverlay
          steps={guideSteps}
          stepIndex={guideStep}
          onStepChange={setGuideStep}
          onClose={endGuide}
        />
      )}
    </>
  );
}

function singleResultLabel(snapshot: SingleSnapshot): string {
  return snapshot.name
    ? `${snapshot.name}（手数最小）`
    : `自動構築 ${snapshot.recipeLevel}（手数最小）`;
}

function groupLabel(
  group: SharedGroupResult,
  recipes: SharedRecipeInput[],
  setName: string,
): string {
  const names = group.recipeIndices.map(
    (i) => recipes[i]?.name ?? `レシピ${i + 1}`,
  );
  return setName
    ? `共用：${setName}（${names.join("＋")}）`
    : `共用マクロ（${names.join("＋")}）`;
}


/** 必要能力値（逆算） for the macro in the copy-paste area, in the
 *  same format as the manual tab. For a shared macro the range is
 *  the intersection over every covered recipe: the craftsmanship
 *  lower bound comes from the hardest progress requirement, the
 *  upper bound from the recipe that would complete during its
 *  quality phase first. */

/** 食事・薬品の組み合わせ検査 (opt-in): checks the current HQ
 *  presets against the reverse-calculated requirements, so changing
 *  food/medicine can be tried before gear or materia. Presets as of
 *  2026-12-18: food アリペブレHQ (CP+26% cap100 / 加工精度+5%
 *  cap115) and セビーチェHQ (CP+26% cap96 / 作業精度+5% cap150);
 *  medicine 魔匠の薬液HQ (CP+7% cap27), 名匠の薬液HQ (作業精度+3%
 *  cap63), 巨匠の薬液HQ (加工精度+3% cap63). No current
 *  作業精度+加工精度 food exists. Bonuses are percent of base,
 *  floored and capped, food and medicine summed. */
/** Minimal HQ food/medicine combinations (from base stats) whose
 *  effective stats meet the reverse-calculated requirements:
 *  dropping the food or the medicine must make it fail. Cheapest
 *  first (none, medicine only, food only, both). */
function minimalCombos(
  base: { cp: number; craftsmanship: number; control: number },
  cpRequired: number,
  craftsmanshipMin: number | null,
  craftsmanshipMax: number | null,
  controlMin: number | null,
) {
  const bonus = (
    value: number,
    effect: { percent: number; cap: number } | null,
  ) =>
    effect ? Math.min(effect.cap, Math.floor((value * effect.percent) / 100)) : 0;
  const none = {
    name: "なし",
    cp: null,
    craftsmanship: null,
    control: null,
    badges: [],
  };
  const all = [none, ...FOOD_PRESETS].flatMap((food, fi) =>
    [none, ...MEDICINE_PRESETS].map((medicine, mi) => {
      const effective = {
        cp: base.cp + bonus(base.cp, food.cp) + bonus(base.cp, medicine.cp),
        craftsmanship:
          base.craftsmanship +
          bonus(base.craftsmanship, food.craftsmanship) +
          bonus(base.craftsmanship, medicine.craftsmanship),
        control:
          base.control +
          bonus(base.control, food.control) +
          bonus(base.control, medicine.control),
      };
      const ok =
        effective.cp >= cpRequired &&
        (craftsmanshipMin === null ||
          (effective.craftsmanship >= craftsmanshipMin &&
            (craftsmanshipMax === null ||
              effective.craftsmanship <= craftsmanshipMax))) &&
        (controlMin === null || effective.control >= controlMin);
      const cost = (fi > 0 ? 2 : 0) + (mi > 0 ? 1 : 0);
      return { fi, mi, food: food.name, medicine: medicine.name, effective, ok, cost };
    }),
  );
  const okAt = (fi: number, mi: number) =>
    all.find((c) => c.fi === fi && c.mi === mi)?.ok ?? false;
  return all
    .filter(
      (c) =>
        c.ok &&
        (c.fi === 0 || !okAt(0, c.mi)) &&
        (c.mi === 0 || !okAt(c.fi, 0)),
    )
    .sort((a, b) => a.cost - b.cost);
}

function FoodMedicineCombos({
  baseStats,
  cpRequired,
  craftsmanshipMin,
  craftsmanshipMax,
  controlMin,
}: {
  baseStats: {
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
  };
  cpRequired: number;
  craftsmanshipMin: number | null;
  craftsmanshipMax: number | null;
  controlMin: number | null;
}) {
  const [on, setOn] = useState(false);
  const base = {
    cp: baseStats.cp ?? 0,
    craftsmanship: baseStats.craftsmanship ?? 0,
    control: baseStats.control ?? 0,
  };
  const combos = minimalCombos(
    base,
    cpRequired,
    craftsmanshipMin,
    craftsmanshipMax,
    controlMin,
  );
  return (
    <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
      <label className="flex items-center gap-1 text-sm font-bold">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => setOn(e.target.checked)}
        />
        食事・薬品の組み合わせで通るか調べる
      </label>
      {on &&
        (base.cp === 0 && base.craftsmanship === 0 && base.control === 0 ? (
          <p className="mt-1 text-sm text-[var(--dim)]">
            素のステータスが未入力のため調べられません。
          </p>
        ) : combos.length === 0 ? (
          <p className="mt-1 text-sm">
            現在のプリセット（食事4種・薬品3種、HQ）のどの組み合わせでも必要能力値に届きません。
          </p>
        ) : (
          <>
          <p className="mt-1 text-xs text-[var(--dim)]">
            通る最小限の組み合わせ（食事・薬品を外すと通らなくなるもの）
          </p>
          <ul className="num mt-1 space-y-0.5 text-sm">
            {combos.map((c) => (
              <li key={`${c.food}/${c.medicine}`}>
                食事 {c.food}／薬品 {c.medicine}
                <span className="ml-2 text-[var(--dim)]">
                  実効 CP{c.effective.cp}／作業精度{c.effective.craftsmanship}
                  ／加工精度{c.effective.control}
                </span>
              </li>
            ))}
          </ul>
          </>
        ))}
    </div>
  );
}

function CopyAreaReverse({
  copyArea,
  difficulties,
  skills,
  stats,
  baseStats,
  cosmic,
  splitSeOn,
}: {
  copyArea: CopyAreaPayload;
  difficulties: (DifficultyDef & { id: number })[];
  skills: SkillDef[];
  stats: { cp: number; craftsmanship: number; control: number };
  baseStats: {
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
  };
  cosmic: boolean;
  splitSeOn: boolean;
}) {
  const [copyNotice, setCopyNotice] = useState("");
  const recipes = copyArea.recipes ?? [
    {
      name: copyArea.name,
      recipeLevel: copyArea.recipe.recipeLevel,
      durabilityMax: copyArea.recipe.durabilityMax,
      requiredProgress: copyArea.recipe.requiredProgress,
      requiredQuality: copyArea.recipe.requiredQuality,
      initialQuality: copyArea.recipe.initialQuality,
    },
  ];
  const reverse = reverseRequirementsMulti(
    { ...stats, cosmicSteadyHandAllowed: cosmic },
    recipes.map((r) => ({
      name: r.name,
      difficulty: difficulties.find((d) => d.label === r.recipeLevel),
      durabilityMax: r.durabilityMax,
      requiredProgress: r.requiredProgress,
      requiredQuality: r.requiredQuality,
      initialQuality: r.initialQuality,
    })),
    skills,
    copyArea.steps,
  );
  const multi = recipes.length > 1;
  const craft = reverse.craftsmanship;
  const craftImpossible =
    craft !== null && craft.max !== null && craft.max < craft.min;
  const craftRange = craft
    ? `${craft.min}${craft.max !== null && !craftImpossible ? `～${craft.max}` : ""}`
    : "";
  const specLine = (r: (typeof recipes)[number]) =>
    `${r.name} 初期耐久 ${r.durabilityMax ?? "未入力"}／必要工数 ${r.requiredProgress ?? "未入力"}／最大品質 ${r.requiredQuality ?? "未入力"}／初期品質 ${r.initialQuality ?? 0}`;
  const lodestoneLines = [
    `[size=18][b]${copyArea.name.trim() || "無題マクロ"}[/b][/size]`,
    "",
    "[b]必要能力値[/b]",
    `[color=#9900FF]CP：[b]${reverse.cpRequired}[/b][/color]`,
    ...(craft
      ? [`[color=#009900]作業精度：[b]${craftRange}[/b][/color]`]
      : []),
    ...(reverse.control
      ? [
          `[color=#0066FF]加工精度：[b]${reverse.control.min}[/b][/color]`,
          "",
          "[b]必要初期品質[/b]",
          `[color=#FF00FF][b]${reverse.control.initialQualityNeeded}[/b][/color]`,
        ]
      : []),
    "",
    "[b]マクロコマンド[/b]",
    `[hb]${buildMacroChunks(copyArea.steps, skills, splitSeOn)
      .map((chunk) => chunk.join("\n"))
      .join("\n\n")}[/hb]`,
  ];
  const copyText = async (lines: string[], label: string) => {
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopyNotice(`${label}をコピーしました`);
    } catch {
      setCopyNotice("コピーできませんでした。テキストを選択してコピーしてください");
    }
  };
  return (
    <section aria-label="必要能力値（逆算）" className="mt-6">
      <details>
        <summary className="cursor-pointer text-sm font-bold">
          必要能力値（逆算）
        </summary>
        <dl className="num mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-[var(--dim)]">CP</dt>
          <dd>
            <strong>{reverse.cpRequired}</strong>
            {stats.cp > 0 && (stats.cp >= reverse.cpRequired ? (
              <span className="ml-2 text-[var(--good)]">
                現在のCP（実効）{stats.cp} で足ります
              </span>
            ) : (
              <span className="ml-2 font-bold text-[var(--bad)]">
                現在のCP（実効）{stats.cp} では不足
              </span>
            ))}
          </dd>
          <dt className="text-[var(--dim)]">作業精度</dt>
          <dd>
            {craft ? (
              <>
                <strong>{craftRange}</strong>
                {!multi && craft.max !== null && !craftImpossible && (
                  <>
                    <br />
                    <span className="text-[var(--dim)]">
                      （{craft.max + 1}以上は品質作業の途中で完成）
                    </span>
                  </>
                )}
                {stats.craftsmanship > 0 && (stats.craftsmanship < craft.min ? (
                  <span className="ml-2 font-bold text-[var(--bad)]">
                    現在（実効）{stats.craftsmanship} は下限未満
                  </span>
                ) : craft.max !== null && stats.craftsmanship > craft.max ? (
                  <span className="ml-2 font-bold text-[var(--bad)]">
                    現在（実効）{stats.craftsmanship}{" "}
                    は上限超過（品質作業の途中で完成）
                  </span>
                ) : craft.wasted.length > 0 ? (
                  <span className="ml-2 font-bold text-[var(--warn)]">
                    現在（実効）{stats.craftsmanship} は末尾はみ出しで完成（
                    {craft.wasted
                      .map((w) => `${w.name} 空振り${w.steps}回`)
                      .join("／")}
                    ）
                  </span>
                ) : (
                  <span className="ml-2 text-[var(--good)]">
                    現在（実効）{stats.craftsmanship} は範囲内
                  </span>
                ))}
              </>
            ) : (
              <span className="text-[var(--dim)]">逆算できませんでした</span>
            )}
          </dd>
          <dt className="text-[var(--dim)]">加工精度</dt>
          <dd>
            {reverse.control ? (
              <>
                <strong>{reverse.control.min}</strong>
                {stats.control > 0 && (stats.control >= reverse.control.min ? (
                  <span className="ml-2 text-[var(--good)]">
                    現在（実効）{stats.control} で足ります
                  </span>
                ) : (
                  <span className="ml-2 font-bold text-[var(--warn)]">
                    現在（実効）{stats.control} では不足
                  </span>
                ))}
              </>
            ) : (
              <span className="text-[var(--dim)]">逆算できませんでした</span>
            )}
          </dd>
          {reverse.control && (
            <>
              <dt className="text-[var(--dim)]">必要初期品質</dt>
              <dd>
                <strong>{reverse.control.initialQualityNeeded}</strong>
              </dd>
            </>
          )}
          <dt className="text-[var(--dim)]">必要耐久値</dt>
          <dd>
            {reverse.perRecipe
              .map(
                (pr) =>
                  `${multi ? `${pr.name} ` : ""}${pr.requiredDurability ?? "—"}${pr.durabilityMax !== null ? `／最大${pr.durabilityMax}` : ""}`,
              )
              .join("、")}
          </dd>
        </dl>
        {reverse.warnings.map((w) => (
          <p
            key={w}
            className="mt-2 rounded-md bg-[var(--warn-bg)] px-3 py-1 text-sm font-bold text-[var(--warn)]"
          >
            {w}
          </p>
        ))}
        <FoodMedicineCombos
          baseStats={baseStats}
          cpRequired={reverse.cpRequired}
          craftsmanshipMin={craft?.min ?? null}
          craftsmanshipMax={craft?.max ?? null}
          controlMin={reverse.control?.min ?? null}
        />
        {(
          [
            ["Lodestone日記用テキスト", lodestoneLines],
          ] as const
        ).map(([label, lines]) => (
          <div key={label} className="mt-3">
            <div className="mb-1 flex items-center gap-2">
              <span className="text-sm font-bold">{label}</span>
              <button
                type="button"
                className={smallBtnCls}
                aria-label={`${label}をコピー`}
                onClick={() => void copyText([...lines], label)}
              >
                コピー
              </button>
            </div>
            <textarea
              aria-label={label}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-[var(--radius-sm)] border-[1.5px] border-[var(--border-strong)] bg-[var(--surface)] p-3 font-mono text-[12.5px] leading-[1.7] text-[var(--text)]"
              rows={lines.join("\n").split("\n").length}
              readOnly
              value={lines.join("\n")}
            />
          </div>
        ))}
        {copyNotice && (
          <p role="status" className="mt-1 text-sm text-[var(--dim)]">
            {copyNotice}
          </p>
        )}
      </details>
    </section>
  );
}

/** Failure proposal without re-searching: reverse-calculate the
 *  closest sequence the search saw, then check which HQ
 *  food/medicine combinations (from base stats) would make that
 *  exact sequence pass. A combination that would pass with a
 *  different sequence is not shown. Works for a shared group too,
 *  including a recipe excluded from grouping. */
function ClosestComboProposal({
  sequence,
  candidateSequences,
  recipes,
  stats,
  cosmic,
  baseStats,
  skills,
}: {
  sequence: string[];
  candidateSequences?: string[][];
  recipes: {
    name: string;
    difficulty: DifficultyDef | undefined;
    durabilityMax: number;
    requiredProgress: number;
    requiredQuality: number;
    initialQuality: number;
  }[];
  stats: { cp: number; craftsmanship: number; control: number };
  cosmic: boolean;
  baseStats: {
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
  };
  skills: SkillDef[];
}) {
  const base = {
    cp: baseStats.cp ?? 0,
    craftsmanship: baseStats.craftsmanship ?? 0,
    control: baseStats.control ?? 0,
  };
  if (
    sequence.length === 0 ||
    (base.cp === 0 && base.craftsmanship === 0 && base.control === 0)
  ) {
    return null;
  }
  // Check the closest sequence plus the near-miss candidates: the
  // single closest state can be quality-heavy and need absurd
  // craftsmanship, while a balanced candidate passes with food.
  const sequences = [
    sequence,
    ...(candidateSequences ?? []).filter(
      (seq) => seq.join("\n") !== sequence.join("\n"),
    ),
  ];
  const byCombo = new Map<
    string,
    ReturnType<typeof minimalCombos>[number] & { steps: number }
  >();
  for (const seq of sequences) {
    const reverse = reverseRequirementsMulti(
      { ...stats, cosmicSteadyHandAllowed: cosmic },
      recipes,
      skills,
      seq,
    );
    const craft = reverse.craftsmanship;
    if (craft && craft.max !== null && craft.max < craft.min) continue;
    for (const combo of minimalCombos(
      base,
      reverse.cpRequired,
      craft?.min ?? null,
      craft?.max ?? null,
      reverse.control?.min ?? null,
    )) {
      if (combo.fi === 0 && combo.mi === 0) continue;
      const key = `${combo.fi}/${combo.mi}`;
      if (!byCombo.has(key)) byCombo.set(key, { ...combo, steps: seq.length });
    }
  }
  const found = [...byCombo.values()];
  const foundAt = (fi: number, mi: number) =>
    found.some((f) => f.fi === fi && f.mi === mi);
  const combos = found
    .filter(
      (c) =>
        (c.fi === 0 || !foundAt(0, c.mi)) &&
        (c.mi === 0 || !foundAt(c.fi, 0)),
    )
    .sort((a, b) => a.cost - b.cost);
  if (combos.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-sm font-bold">
        食事・薬品を変えると通る組み合わせ（最も近かった手順などから判定）：
      </p>
      <ul className="num mt-1 space-y-0.5 text-sm">
        {combos.map((c) => (
          <li key={`${c.food}/${c.medicine}`}>
            食事 {c.food}／薬品 {c.medicine}
            <span className="ml-2 text-[var(--dim)]">
              実効 CP{c.effective.cp}／作業精度{c.effective.craftsmanship}
              ／加工精度{c.effective.control}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-[var(--dim)]">
        再探索はせず、探索中に保持した候補手順の必要能力値を逆算して判定しています。候補外の手順なら通る組み合わせは表示されません。
      </p>
    </div>
  );
}

/** One row of the unified per-recipe status list (progress during
 *  a run, results after it). Selection is shown by the accent
 *  frame alone (plus the semibold name), never by a fill: --flash
 *  and --accent-soft are near-identical tints, so when the first
 *  finished row was auto-selected its sustained fill read as a
 *  flash that never ended. With the fill gone, a tinted row
 *  unambiguously means "this row just updated". The flash is a
 *  trial (2026-12-25): when the row's progress signature changes
 *  — a state transition or a better provisional step count — the
 *  row briefly tints with --flash so an update is felt without
 *  watching the numbers. Selection is NOT part of the signature,
 *  so selecting a row never flashes it. It is deliberately
 *  restrained: at most one flash per row per 800ms, none on
 *  first appearance, none under reduced-motion, and driven
 *  through the Web Animations API so a re-render (or the row
 *  holding keyboard focus) is never disturbed. If it reads as
 *  noise on the real device it comes back out. */
function StatusListRow(props: {
  name: string;
  dotCls: string;
  nameCls: string;
  meta: ReactNode;
  selected: boolean;
  sig: string;
  onSelect: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const prevSigRef = useRef<string | null>(null);
  const lastFlashRef = useRef(0);
  const sig = props.sig;
  useEffect(() => {
    const prev = prevSigRef.current;
    prevSigRef.current = sig;
    if (prev === null || prev === sig) return;
    const now = performance.now();
    if (now - lastFlashRef.current < 800) return;
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    const flash = getComputedStyle(el)
      .getPropertyValue("--flash")
      .trim();
    if (!flash) return;
    lastFlashRef.current = now;
    el.animate(
      [{ backgroundColor: flash }, { backgroundColor: "rgba(0, 0, 0, 0)" }],
      { duration: 1000, easing: "ease" },
    );
  }, [sig]);
  return (
    <li>
      <button
        ref={ref}
        type="button"
        aria-pressed={props.selected}
        onClick={props.onSelect}
        className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] border px-2 py-[6px] text-left text-[13.5px] ${
          props.selected
            ? "border-[var(--accent)]"
            : "border-transparent hover:bg-[var(--surface)]"
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-[9px] w-[9px] flex-none rounded-full border-2 ${props.dotCls}`}
        />
        <span className={`min-w-0 flex-1 truncate ${props.nameCls}`}>
          {props.name}
        </span>
        {props.meta}
      </button>
    </li>
  );
}

function SingleResult({
  title,
  provisional,
  result,
  snapshot,
  cpLimit,
  stats,
  cosmic,
  allowMeister,
  baseStats,
  foodProposalOn,
  skills,
  difficulties,
  onShowInCopyArea,
  onLoadToManual,
}: {
  /** Recipe heading, shown in 個別モード where results are listed. */
  title?: string;
  /** Anytime provisional result: same frame as the final result so
   *  the layout does not jump when the search completes; only the
   *  label and frame style differ. */
  provisional?: boolean;
  result: SearchResult;
  snapshot: SingleSnapshot;
  cpLimit: number;
  stats: { cp: number; craftsmanship: number; control: number };
  cosmic: boolean;
  allowMeister: boolean;
  baseStats: {
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
  };
  foodProposalOn: boolean;
  skills: SkillDef[];
  difficulties: (DifficultyDef & { id: number })[];
  onShowInCopyArea: (steps: string[]) => void;
  onLoadToManual: () => void;
}) {
  if (!result.found) {
    return (
      <div className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2">
        <p className="text-sm font-bold text-[var(--warn)]">
          {title && `${title}：`}
          条件を満たすマクロは見つかりませんでした
          （存在しないことの証明ではありません）。
        </p>
        {foodProposalOn && result.closest && (
          <p className="num mt-1 text-sm">
            最も目標に近かった状態：工数 {result.closest.progress}
            （必要 {snapshot.requiredProgress}）／品質{" "}
            {result.closest.quality + snapshot.initialQuality}
            （必要 {snapshot.requiredQuality}）／{result.closest.steps}手時点
          </p>
        )}
        <p className="mt-1 text-sm">
          条件を緩める場合の提案：CP上限を上げる、初期品質（HQ素材）を上げる、
          作業精度・加工精度を上げる
          {!allowMeister && "、マイスター専用スキルを許可する"}
          {!cosmic &&
            "、コスモステディハンドが使えるレシピなら「使用可」をオンにする"}
          、最大手数を増やす、のいずれかを試してください。
        </p>
        {result.closest && (
          <ClosestComboProposal
            sequence={result.closest.sequence}
            candidateSequences={result.closest.candidateSequences}
            recipes={[
              {
                name: snapshot.name,
                difficulty: difficulties.find(
                  (d) => d.label === snapshot.recipeLevel,
                ),
                durabilityMax: snapshot.durabilityMax,
                requiredProgress: snapshot.requiredProgress,
                requiredQuality: snapshot.requiredQuality,
                initialQuality: snapshot.initialQuality,
              },
            ]}
            stats={stats}
            cosmic={cosmic}
            baseStats={baseStats}
            skills={skills}
          />
        )}
        <p className="num mt-1 text-xs text-[var(--dim)]">
          {result.explored.toLocaleString()}通りを評価／
          {(result.elapsedMs / 1000).toFixed(1)}秒
        </p>
      </div>
    );
  }

  // Reached-quality figures: reached quality (initial included), its
  // margin over the requirement, and the initial quality this sequence
  // needs to reach the requirement exactly.
  const reachedQuality = result.totalQuality + snapshot.initialQuality;
  const qualityMargin = reachedQuality - snapshot.requiredQuality;
  const neededInitialQuality = Math.max(
    0,
    snapshot.requiredQuality - result.totalQuality,
  );
  const qualityShort = false;

  return (
    <div
      className={`mt-4 ${
        provisional
          ? "rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] p-3"
          : ""
      }`}
    >
      {title && <p className="text-sm font-bold">{title}</p>}
      {/* Result detail in the design sample's form (step 2.5): the
          step count in extra-large type, the remaining figures in
          a tidy two-column grid. The header block is keyed by the
          step sequence and carries the flash class, so a replaced
          result — a provisional update, the final landing, or a
          selection change — visibly pulses without moving layout.
          A provisional result keeps its dashed frame so the two
          states stay distinguishable. */}
      <div
        key={`${provisional ? "provisional" : "final"}:${result.steps.join("|")}`}
        className="result-flash mt-1 flex items-baseline gap-3"
      >
        <span className="num text-[40px] font-bold leading-[1.1]">
          {result.steps.length}
          <span className="text-[17px] font-semibold">手</span>
        </span>
        <span
          className={`text-[13px] ${
            provisional ? "text-[var(--dim)]" : "text-[var(--good)]"
          }`}
        >
          {provisional ? "暫定結果（探索中）" : "見つかりました"}
          {result.certified && !provisional && (
            <>
              <br />
              最小手数を認証済み
            </>
          )}
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
        <div>
          <dt className="text-xs text-[var(--dim)]">使用CP</dt>
          <dd className="num text-base font-bold">
            {result.totalCp} / {cpLimit}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">実行時間</dt>
          <dd className="num text-base font-bold">
            約{formatSeconds(result.timeSeconds)}秒
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">工数</dt>
          <dd className="num text-base font-bold">
            {result.totalProgress} / {snapshot.requiredProgress}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">品質</dt>
          <dd className="num text-base font-bold">
            {reachedQuality} / {snapshot.requiredQuality}
          </dd>
        </div>
      </dl>
      {snapshot.initialQuality > 0 && (
        <p className="mt-1.5 text-xs text-[var(--dim)]">
          品質は初期品質 {snapshot.initialQuality} 込み
        </p>
      )}
      {result.certified !== undefined && !provisional && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          {result.certified
            ? "最小手数を認証済み：本ツールの探索範囲では、これより短い手順は存在しません。"
            : result.certifyBudgetExhausted
              ? "最小手数保証は、対象レシピ全体の探索量上限（1億通り）に達したため、このレシピでは完了しませんでした。手順が最小でない可能性が残ります。"
              : "最小手数の認証は未完了です（探索量の上限に達しました）。手順が最小でない可能性が残ります。"}
        </p>
      )}
      <p className="mt-1 text-sm leading-relaxed">{result.steps.join(" → ")}</p>
      <p className="num mt-1 text-xs text-[var(--dim)]">
        {result.explored.toLocaleString()}通りを評価／
        {(result.elapsedMs / 1000).toFixed(1)}秒。
        {provisional &&
          "深掘りなどの残りの探索で更新されることがあります。"}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={accentBtnCls}
          onClick={() => onShowInCopyArea(result.steps)}
        >
          コピペ欄に反映
        </button>
        <button type="button" className={btnCls} onClick={onLoadToManual}>
          手動構築レシピに送る
        </button>
      </div>
    </div>
  );
}

function RowNum({
  id,
  label,
  ariaLabel,
  value,
  placeholder,
  field,
  widthCls,
  onChange,
}: {
  id: string;
  label: string;
  ariaLabel: string;
  value: number | null;
  placeholder?: string;
  field?: Record<string, string | number | boolean | undefined>;
  /** Replaces inputCls's w-full; recipe figures are sized to their
   *  digit count instead of the grid cell (2026-12-25). */
  widthCls?: string;
  onChange: (v: number | null) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs text-[var(--dim)]">
        {label}
      </label>
      <input
        id={id}
        aria-label={ariaLabel}
        type="number"
        inputMode="numeric"
        {...field}
        className={widthCls ? inputCls.replace("w-full", widthCls) : inputCls}
        value={value === null || Number.isNaN(value) ? "" : value}
        placeholder={placeholder}
        onChange={(e) => {
          const raw = e.target.value;
          onChange(raw === "" ? null : Number(raw));
        }}
      />
    </div>
  );
}

/** Signed step difference, e.g. +8手 / ±0手. Negative is possible in
 *  principle: both searches are heuristic, so the individual search can
 *  occasionally miss a sequence as short as the shared one. */
function formatStepDiff(diff: number): string {
  return diff > 0 ? `+${diff}手` : diff < 0 ? `${diff}手` : "±0手";
}

/** Breakdown of a shared macro found but rejected by the step-difference
 *  limit: the combination, its length, and each recipe's difference
 *  versus its individual macro, with the exceeding ones marked. */
function RejectedGroupResult({
  rejected,
  recipes,
}: {
  rejected: SharedRejectedGroup;
  recipes: SharedRecipeInput[];
}) {
  const names = rejected.recipeIndices.map(
    (i) => recipes[i]?.name ?? `レシピ${i + 1}`,
  );
  const exceedingNames = rejected.perRecipe
    .filter((p) => p.exceeds)
    .map((p) => recipes[p.recipeIndex]?.name ?? `レシピ${p.recipeIndex + 1}`);
  return (
    <div className="num mt-2 rounded-md bg-[var(--surface)] px-2 py-1.5 text-sm">
      <p className="font-bold">
        {rejected.recipeIndices.length}レシピ共用（{names.join("＋")}）は
        {rejected.sharedSteps}手／CP {rejected.totalCp}で見つかりましたが、
        最大手数差{formatStepDiff(rejected.maxStepDiff)}（
        {exceedingNames.join("、")}）が制限の+
        {rejected.limit}手までを超えるため採用しませんでした。
      </p>
      <ul className="mt-1 space-y-0.5">
        {rejected.perRecipe.map((p, k) => (
          <li key={k}>
            {names[k]}：
            {p.individualSteps === null || p.diff === null ? (
              <>個別マクロは見つかりませんでした（手数差は表示できません）</>
            ) : (
              <>
                個別マクロ {p.individualSteps}手／共用 {rejected.sharedSteps}手
                <span className={p.exceeds ? "font-bold text-[var(--bad)]" : ""}>
                  （{formatStepDiff(p.diff)}
                  {p.exceeds && "・制限超過"}）
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GroupResult({
  group,
  groupNumber,
  groupCount,
  recipes,
  individualSteps,
  setName,
  cpLimit,
  stats,
  baseStats,
  foodProposalOn,
  skills,
  cosmic,
  onShowInCopyArea,
  onLoadToManual,
}: {
  group: SharedGroupResult;
  groupNumber: number;
  groupCount: number;
  recipes: SharedRecipeInput[];
  /** Individual-macro step count per recipe (same index space as
   *  recipes); null when no individual macro was found. From the
   *  singles-first search inside the shared search, so it uses the
   *  same common / deep-search settings. */
  individualSteps: (number | null)[];
  setName: string;
  cpLimit: number;
  stats: { cp: number; craftsmanship: number; control: number };
  baseStats: {
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
  };
  foodProposalOn: boolean;
  skills: SkillDef[];
  cosmic: boolean;
  onShowInCopyArea: (payload: CopyAreaPayload) => void;
  onLoadToManual: (payload: LoadToManualPayload) => void;
}) {
  const names = group.recipeIndices.map(
    (i) => recipes[i]?.name ?? `レシピ${i + 1}`,
  );
  const title =
    groupCount > 1 ? `マクロ${groupNumber}：${names.join("＋")}` : names.join("＋");
  const label = groupLabel(group, recipes, setName);

  if (!group.found) {
    return (
      <div className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2">
        <p className="text-sm font-bold text-[var(--warn)]">
          {title}：
          {group.recipeIndices.length === 1
            ? "単独でも条件を満たすマクロは見つかりませんでした（共用の組み合わせからは外しています。存在しないことの証明ではありません）。"
            : "条件を満たすマクロは見つかりませんでした（存在しないことの証明ではありません）。"}
        </p>
        {foodProposalOn && group.closest && (
          <ul className="num mt-1 space-y-0.5 text-sm">
            {group.closest.perRecipe.map((c, k) => {
              const recipe = recipes[group.recipeIndices[k] ?? -1];
              return (
                <li key={k}>
                  {names[k]}：最も目標に近かった状態 工数 {c.progress}
                  （必要 {recipe?.requiredProgress}）／品質 {c.quality}
                  （必要 {recipe?.requiredQuality}）／{group.closest?.steps}手時点
                </li>
              );
            })}
          </ul>
        )}
        <ul className="num mt-1 space-y-0.5 text-sm">
          {group.recipeIndices.map((recipeIndex, k) => {
            const individual = individualSteps[recipeIndex] ?? null;
            return (
              <li key={k}>
                {names[k]}：
                {individual === null
                  ? "個別マクロも見つかりませんでした（手数差は表示できません）"
                  : `個別マクロ ${individual}手（共用マクロが見つからないため手数差は表示できません）`}
              </li>
            );
          })}
        </ul>
        <p className="mt-1 text-sm">
          条件を緩める場合の提案：CP上限を上げる、初期品質（HQ素材）を上げる、
          作業精度・加工精度を上げる、マイスター専用スキルを許可する、
          最大手数を増やす、のいずれかを試してください。
        </p>
        {group.closest && (
          <ClosestComboProposal
            sequence={group.closest.sequence}
            candidateSequences={group.closest.candidateSequences}
            recipes={group.recipeIndices.flatMap((recipeIndex) => {
              const recipe = recipes[recipeIndex];
              return recipe
                ? [
                    {
                      name: recipe.name,
                      difficulty: recipe.difficulty,
                      durabilityMax: recipe.durabilityMax,
                      requiredProgress: recipe.requiredProgress,
                      requiredQuality: recipe.requiredQuality,
                      initialQuality: recipe.initialQuality,
                    },
                  ]
                : [];
            })}
            stats={stats}
            cosmic={cosmic}
            baseStats={baseStats}
            skills={skills}
          />
        )}
      </div>
    );
  }

  const analysis = group.analysis;
  // Bottlenecks and waste, for judging 「1つで十分／無駄が多い／分割すべき」.
  const tightestQuality = analysis.reduce((a, b) =>
    b.qualityOver < a.qualityOver ? b : a,
  );
  const widestQuality = analysis.reduce((a, b) =>
    b.qualityOver > a.qualityOver ? b : a,
  );
  const tightestWindow = analysis.reduce((a, b) =>
    b.headroomBeforeFinal < a.headroomBeforeFinal ? b : a,
  );
  const tightestDurability = analysis.reduce((a, b) =>
    (b.durabilitySlack ?? Infinity) < (a.durabilitySlack ?? Infinity) ? b : a,
  );
  const widestDurability = analysis.reduce((a, b) =>
    (b.durabilitySlack ?? -Infinity) > (a.durabilitySlack ?? -Infinity)
      ? b
      : a,
  );
  const maxWasted = Math.max(0, ...analysis.map((a) => a.wastedSteps ?? 0));
  const widestWasted = analysis.reduce((a, b) =>
    (b.wastedSteps ?? 0) > (a.wastedSteps ?? 0) ? b : a,
  );
  // Step cost of sharing versus each recipe's own macro, for judging
  // whether this group is worth sharing at all.
  const stepDiffs = analysis.flatMap((a, k) => {
    const individual = individualSteps[group.recipeIndices[k] ?? -1] ?? null;
    return individual === null
      ? []
      : [{ name: a.name, diff: group.steps.length - individual }];
  });
  const maxStepDiff = stepDiffs.reduce<(typeof stepDiffs)[number] | null>(
    (a, b) => (a === null || b.diff > a.diff ? b : a),
    null,
  );
  const minStepDiff = stepDiffs.reduce<(typeof stepDiffs)[number] | null>(
    (a, b) => (a === null || b.diff < a.diff ? b : a),
    null,
  );
  // The manual tab simulates one recipe; carry the group's first recipe.
  const firstRecipe = recipes[group.recipeIndices[0] ?? -1];

  return (
    <div className="mt-4">
      <p className="text-sm font-bold">{title}</p>
      {/* Result detail in the design sample's form (step 2.5),
          same as SingleResult: extra-large step count plus a
          two-column figure grid; the header flashes when the
          displayed group changes. The per-recipe analysis blocks
          below stay as white panels on the supporting pane's
          washed surface. */}
      <div
        key={group.steps.join("|")}
        className="result-flash mt-1 flex items-baseline gap-3"
      >
        <span className="num text-[40px] font-bold leading-[1.1]">
          {group.steps.length}
          <span className="text-[17px] font-semibold">手</span>
        </span>
        <span className="text-[13px] text-[var(--good)]">見つかりました</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5">
        <div>
          <dt className="text-xs text-[var(--dim)]">使用CP</dt>
          <dd className="num text-base font-bold">
            {group.totalCp} / {cpLimit}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">実行時間</dt>
          <dd className="num text-base font-bold">
            約{formatSeconds(group.timeSeconds)}秒
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">対象レシピ</dt>
          <dd className="num text-base font-bold">
            {group.recipeIndices.length}件
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">状態</dt>
          <dd className="text-base font-bold">完了</dd>
        </div>
      </dl>
      <p className="mt-2 text-sm leading-relaxed">{group.steps.join(" → ")}</p>

      <div className="mt-2 space-y-1.5">
        {analysis.map((a, k) => {
          const recipe = recipes[group.recipeIndices[k] ?? -1];
          const individual =
            individualSteps[group.recipeIndices[k] ?? -1] ?? null;
          return (
            <div
              key={k}
              className="num rounded-md bg-[var(--surface)] px-2 py-1.5 text-sm"
            >
              <span className="font-bold">{a.name}</span>
              <span className="text-[var(--dim)]">
                （{recipe?.difficulty.label}）
              </span>
              <span className="block sm:inline">
                {" "}
                工数 {a.reachedProgress}／必要 {a.requiredProgress}
                （+{a.progressOver}、完成手直前の余裕 {a.headroomBeforeFinal}）
              </span>
              {(analysis.length > 1 || (a.wastedSteps ?? 0) > 0) && (
                <span className="block sm:inline">
                  {" "}
                  完成 {a.completeStep ?? "—"}手目／{group.steps.length}手
                  （空振り {a.wastedSteps ?? "—"}回）
                </span>
              )}
              <span className="block sm:inline">
                {" "}
                品質 {a.reachedQuality}／必要 {a.requiredQuality}
                （+{a.qualityOver}
                {(recipe?.initialQuality ?? 0) > 0 &&
                  `、初期品質 ${recipe?.initialQuality} 込み`}
                ）
              </span>
              <span className="block sm:inline">
                {" "}
                耐久 必要 {a.requiredDurability ?? "—"}／最大 {a.durabilityMax}
                （余り {a.durabilitySlack ?? "—"}）
              </span>
              <span className="block">
                {analysis.length === 1 ? (
                  <>
                    このレシピ単独のマクロです（{group.steps.length}手）
                  </>
                ) : individual === null ? (
                  <>個別マクロは見つかりませんでした（手数差は表示できません）</>
                ) : (
                  <>
                    個別マクロ {individual}手／共用 {group.steps.length}手
                    <span className="font-bold">
                      （{formatStepDiff(group.steps.length - individual)}）
                    </span>
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>

      {analysis.length > 1 && (
        <ul className="num mt-2 list-disc space-y-0.5 pl-5 text-sm">
          <li>
            品質の余裕が最も小さいレシピ：{tightestQuality.name}（余裕 +{tightestQuality.qualityOver}）
            ／品質の超過が最大なのは{widestQuality.name}（+{widestQuality.qualityOver}）
          </li>
          <li>
            完成手直前の工数の余裕が最も小さいレシピ：{tightestWindow.name}
            （完成手直前で必要工数まで残り {tightestWindow.headroomBeforeFinal}）
            {maxWasted > 0 &&
              `／末尾はみ出し：空振りの最大は${widestWasted.name}（${widestWasted.wastedSteps}回、${widestWasted.completeStep}手目で完成）`}
          </li>
          <li>
            耐久の余りが最も小さいレシピ：{tightestDurability.name}
            （余り {tightestDurability.durabilitySlack ?? "—"}）
            ／耐久の余りの最大は{widestDurability.name}
            （{widestDurability.durabilitySlack ?? "—"}）
          </li>
          {maxStepDiff && minStepDiff && (
            <li>
              個別マクロとの手数差：最大は{maxStepDiff.name}（
              {formatStepDiff(maxStepDiff.diff)}）／最小は{minStepDiff.name}（
              {formatStepDiff(minStepDiff.diff)}）
            </li>
          )}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={accentBtnCls}
          onClick={() =>
            onShowInCopyArea({
              label,
              name: label,
              recipes: group.recipeIndices.map((recipeIndex, k) => {
                const r = recipes[recipeIndex];
                return {
                  name: names[k] ?? `レシピ${recipeIndex + 1}`,
                  recipeLevel: r?.difficulty.label ?? "",
                  durabilityMax: r?.durabilityMax ?? null,
                  requiredProgress: r?.requiredProgress ?? null,
                  requiredQuality: r?.requiredQuality ?? null,
                  initialQuality: r?.initialQuality || null,
                };
              }),
              steps: group.steps,
              cosmicSteadyHandAllowed: cosmic,
              recipe: {
                recipeLevel: firstRecipe?.difficulty.label ?? "",
                durabilityMax: firstRecipe?.durabilityMax ?? null,
                requiredProgress: firstRecipe?.requiredProgress ?? null,
                requiredQuality: firstRecipe?.requiredQuality ?? null,
                initialQuality: firstRecipe?.initialQuality || null,
              },
            })
          }
        >
          コピペ欄に反映
        </button>
        <button
          type="button"
          className={btnCls}
          onClick={() =>
            onLoadToManual({
              name: label,
              steps: group.steps,
              cosmicSteadyHandAllowed: cosmic,
              recipe: {
                recipeLevel: firstRecipe?.difficulty.label ?? "",
                durabilityMax: firstRecipe?.durabilityMax ?? null,
                requiredProgress: firstRecipe?.requiredProgress ?? null,
                requiredQuality: firstRecipe?.requiredQuality ?? null,
                initialQuality: firstRecipe?.initialQuality || null,
              },
            })
          }
        >
          手動構築レシピに送る
        </button>
      </div>
    </div>
  );
}
