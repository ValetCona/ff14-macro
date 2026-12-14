// 自動構築 tab: single-recipe, shared-macro and per-recipe search
// unified. Recipe rows are registered (and can be saved as a set); one
// row always runs the single-recipe search (search.ts: searchMacro,
// objective selectable). With two or more rows the 自動構築モード switch
// chooses: 共用マクロ runs the shared-macro search (searchSharedMacro,
// 手数最小) that completes every recipe at the same final step — or,
// with the 末尾はみ出し toggle on, at different points of the final
// progress-action run with a bounded number of wasted lines; an
// optional step-difference limit rejects groups whose worst recipe
// would cost more extra steps than the limit versus its individual
// macro, falling through to smaller combinations and reporting the
// rejected breakdown — while
// 個別マクロ searches each recipe separately (objective selectable,
// common to all recipes; no 末尾はみ出し option, which only makes sense
// for a shared macro). Stats, food /
// medicine, マイスター permission and コスモステディハンド are common
// settings shared with the manual tab (owned by App). A found sequence
// goes to the copy-paste area at the bottom of this tab, or to the manual
// tab as a new macro for hand editing.

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FIELDS } from "./fields";
import { simulate, type DifficultyDef, type SkillDef } from "./calc";
import { MacroTextSection, formatSeconds } from "./MacroText";
import { ShareLinkButton, ShareLinkNote } from "./ShareLink";
import type { ShareSnapshot } from "./share";
import { GuideOverlay, type GuideStep } from "./Guide";
import { Note } from "./Note";
import {
  midGroupingSizeCap,
  searchMacro,
  searchSharedMacro,
  type GroupingStrategy,
  type SearchObjective,
  type SearchResult,
  type SearchRunProgress,
  type SharedGroupResult,
  type SharedRecipeInput,
  type SharedRejectedGroup,
  type SharedSearchOutcome,
} from "./search";
import { cancelSearchPool, ensureSearchPool } from "./searchPool";

type State = ApiResponse<typeof api, "getState">;
type RecipeSet = State["recipeSets"][number];

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)] num";
const btnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-50";
const smallBtnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-2 py-1 text-xs text-[var(--text)] disabled:opacity-40";
const accentBtnCls =
  "rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)] disabled:opacity-50";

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

/** Recipe settings carried into the manual tab with a found sequence. */
export interface LoadToManualPayload {
  name: string;
  steps: string[];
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
}

export interface AutoBuildProps {
  difficulties: (DifficultyDef & { id: number })[];
  skills: SkillDef[];
  /** Effective stats (base + food/medicine) from the common settings. */
  stats: { cp: number; craftsmanship: number; control: number };
  recipeSets: RecipeSet[];
  /** Manual tab's recipe, for the initial row / 「手動構築のレシピ設定から追加」. */
  currentRecipe: {
    name: string;
    recipeLevel: string;
    durabilityMax: number | null;
    requiredProgress: number | null;
    requiredQuality: number | null;
    initialQuality: number | null;
  };
  /** コスモステディハンド使用可, shared with the manual tab. Saved with
   *  the recipe set; loading a set restores it. */
  cosmic: boolean;
  onCosmicChange: (on: boolean) => void;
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
}

export function AutoBuild({
  difficulties,
  skills,
  stats,
  recipeSets,
  currentRecipe,
  cosmic,
  onCosmicChange,
  splitSeOn,
  onSplitSeChange,
  deepSearchOn,
  onDeepSearchChange,
  aggressiveEvalOn,
  onAggressiveEvalChange,
  groupingStrategy,
  onGroupingStrategyChange,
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
  // Start with one row carrying the manual tab's recipe, so the common
  // single-recipe case needs no re-entry.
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
  const [objective, setObjective] = useState<SearchObjective>("steps");
  const [allowMeister, setAllowMeister] = useState(false);
  // 末尾はみ出し許容 (shared search only): recipes may complete at
  // different points of the final progress-action run, wasting up to
  // this many lines after their own completion.
  const [tailOverrunOn, setTailOverrunOn] = useState(false);
  const [tailOverrunCount, setTailOverrunCount] = useState(2);
  // 個別マクロとの手数差の制限 (shared search only): off = no limit
  // (previous behaviour). When on, a group is rejected if any recipe's
  // step difference versus its individual macro exceeds the count
  // (maximum criterion), and smaller combinations are tried instead.
  // The count is kept while toggled off so re-enabling restores it.
  const [maxStepDiffOn, setMaxStepDiffOn] = useState(false);
  const [maxStepDiffCount, setMaxStepDiffCount] = useState(2);
  // 深掘りモード / 積極評価 are 軽量化オプション owned by App (saved in
  // the stat profile, both default on): deepSearchOn raises the beam
  // search's per-bucket cap (20 -> 200) in every search this tab runs
  // (single / 個別 / 共用, including the single-recipe searches inside
  // grouping); aggressiveEvalOn adds the aggressive second pass for
  // 手数最小. Turning them off lightens the search on slow devices.
  const [maxSteps, setMaxSteps] = useState(30);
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
    }[];
  } | null>(null);
  const [sharedResult, setSharedResult] = useState<SharedSearchOutcome | null>(
    null,
  );
  const [sharedRecipes, setSharedRecipes] = useState<SharedRecipeInput[]>([]);
  const [error, setError] = useState("");
  // Copy-paste area at the bottom of the tab: the last found sequence
  // (or the one picked with 「コピペ欄に反映」).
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
    objective: SearchObjective;
    allowMeister: boolean;
    maxSteps: number;
    cosmic: boolean;
    selectedSetId: number | null;
    setName: string;
    dirty: boolean;
  } | null>(null);
  const guideActive = guideStep !== null;
  const effectiveDeepSearchOn = guideActive ? false : deepSearchOn;
  const effectiveAggressiveEvalOn = guideActive ? false : aggressiveEvalOn;

  const startGuide = () => {
    guideSnapshotRef.current = {
      rows,
      mode,
      objective,
      allowMeister,
      maxSteps,
      cosmic,
      selectedSetId,
      setName,
      dirty,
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
    setMode("individual");
    setObjective("steps");
    setAllowMeister(false);
    if (cosmic) onCosmicChange(false);
    setMaxSteps(30);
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
    setObjective(snapshot.objective);
    setAllowMeister(snapshot.allowMeister);
    setMaxSteps(snapshot.maxSteps);
    if (snapshot.cosmic !== cosmic) onCosmicChange(snapshot.cosmic);
    setSelectedSetId(snapshot.selectedSetId);
    setSetName(snapshot.setName);
    setDirty(snapshot.dirty);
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

  const markDirty = () => {
    editRevisionRef.current += 1;
    setDirty(true);
    setSaveStatus("");
  };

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
      items: RecipeSet["items"];
      revision: number;
    }) =>
      api.saveRecipeSet({
        id: vars.id,
        name: vars.name,
        cosmicSteadyHandAllowed: vars.cosmicSteadyHandAllowed,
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
    saveSet.mutate({
      id,
      overwrite: id !== null,
      name: setName.trim() || "無題セット",
      cosmicSteadyHandAllowed: cosmic,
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
  // search with the objective currently shown: 手数最小 in 共用モード,
  // where the objective select is fixed to it) and the other rows are
  // left untouched, so one recipe can be pulled out mid-entry.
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
    const runObjective: SearchObjective = sharedSearch ? "steps" : objective;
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
    setIndividualResults(null);
    setSharedResult(null);
    setProgressInfo(null);
    setSearching(true);
    setSearchingRowKey(targetRowKey ?? null);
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
        const workers = await ensureSearchPool();
        const entriesByIndex = new Map<
          number,
          NonNullable<typeof individualResults>["entries"][number]
        >();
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
          const result = await searchMacro(
            params,
            difficulty,
            skills,
            {
              objective: runObjective,
              allowMeister,
              allowCosmicSteadyHand: cosmic,
              maxSteps: maxStepsValue,
              initialQuality: snapshot.initialQuality,
              deepSearch: effectiveDeepSearchOn,
              aggressiveSearch: effectiveAggressiveEvalOn,
              progressLabel: snapshot.name || undefined,
            },
            (info) => {
              rowProgress.set(i, info);
              emitRowProgress();
            },
            () => cancelRef.current,
          );
          if (cancelRef.current) return;
          // Verify with the simulator before showing (same engine the
          // manual tab displays the sequence with after sending it over).
          let verifyFailed = false;
          if (result.found) {
            const verify = simulate(params, difficulty, skills, result.steps);
            verifyFailed =
              verify.failStep !== null ||
              // Completion must be the final step (no post-completion
              // quality, which cannot happen in game).
              verify.completeStep !== result.steps.length ||
              verify.totalCp > stats.cp ||
              // 品質の余裕最大 may legitimately finish below the quality
              // target; its result reports the required initial quality.
              (result.objective !== "quality" &&
                verify.totalQuality + snapshot.initialQuality <
                  snapshot.requiredQuality);
          }
          entriesByIndex.set(i, { snapshot, result, verifyFailed });
          completedRows++;
          emitRowProgress();
          // Show finished recipes as they come in, so a long 個別 run
          // (or cancelling it) still leaves usable results on screen.
          setIndividualResults({
            total: targetRows.length,
            elapsedSec: (performance.now() - runStartedAt) / 1000,
            parallelWorkers: workers,
            entries: targetRows
              .map((r) => entriesByIndex.get(rows.indexOf(r)))
              .filter(
                (
                  e,
                ): e is NonNullable<
                  typeof individualResults
                >["entries"][number] => e !== undefined,
              ),
          });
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
          const label = singleResultLabel(
            firstFound.snapshot,
            firstFound.result.objective,
          );
          showInCopyArea(
            {
              label,
              name: firstFound.snapshot.name || label,
              steps: firstFound.result.steps,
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
        const outcome = await searchSharedMacro(
          recipes,
          stats,
          skills,
          {
            allowMeister,
            allowCosmicSteadyHand: cosmic,
            maxSteps: maxStepsValue,
            tailOverrunAllowed: tailOverrunOn
              ? Math.min(3, Math.max(1, Math.trunc(tailOverrunCount) || 1))
              : 0,
            maxStepDiff: maxStepDiffOn
              ? Math.max(0, Math.min(60, Math.trunc(maxStepDiffCount) || 0))
              : null,
            deepSearch: effectiveDeepSearchOn,
            aggressiveSearch: effectiveAggressiveEvalOn,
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
          const label = groupLabel(firstFound, recipes, setName.trim());
          const firstRecipe = recipes[firstFound.recipeIndices[0] ?? -1];
          showInCopyArea(
            {
              label,
              name: label,
              steps: firstFound.steps,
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
            自動構築は実効ステータス（食事・薬品込み）で行います。効果量（％・上限）は下の「食事・薬品の効果量を編集」から変更できます。
          </p>
          <p className="mt-1">
            ガイド中はお試しレシピが成立するよう両方オンにしています（ガイド終了後は元の設定に戻ります）。
          </p>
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
      target: '[data-guide="objective"]',
      title: "目的と最大手数",
      body: (
        <>
          <p>基本は「手数最小」です。</p>
          <p className="mt-1">
            ほかにも、到達品質を最大にする「品質の余裕最大」、マクロの実行時間が最も短い手順を探す「実行時間最小」があります。最大手数の既定30手はマクロ2本分です。
          </p>
          <p className="mt-1">ガイド中は手数最小・30手になっています。</p>
        </>
      ),
    },
    {
      target: '[data-guide="strength"]',
      title: "探索の強さ（軽量化設定）",
      body: (
        <>
          <p>探索の精度と時間のバランスを調整する設定です。</p>
          <p className="mt-1">
            「深掘りモード」は途中で残す候補を大幅に増やして短い手順を見つけやすくする設定で、時間はおおむね10倍前後かかります。「積極評価」は手数を減らすことを優先した評価でも探索し、短い方を採用する設定です。どちらも既定はオン（結果優先）です。遅い場合はまず深掘りモードを切り、それでも遅ければ積極評価も切ってください。
          </p>
          <p className="mt-1">
            ガイド中はお試しのため両方オフの最軽量設定になっていて、ガイドを終えると元の設定に戻ります。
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
            1マクロ15行までに分割されているので、「コピー」してゲーム内のマクロに貼り付けます。自分で手順を調整したい場合は、結果の「手動構築タブへ送る」を使います。「共有リンクをコピー」で、ステータスやレシピ条件ごとこのマクロを開けるリンクも作れます。
          </p>
          <p className="mt-1">
            手順が見つからなかった場合は、ステータスや食事・薬品、最大手数を見直して再実行してください（「戻る」で自動構築のステップに戻れます）。
          </p>
        </>
      ),
    },
  ];

  return (
    <>
      <section
        aria-label="自動構築"
        className="mt-4 rounded-lg border border-[var(--border)] p-3"
      >
        <h2 className="mb-1 text-base font-bold">自動構築</h2>
        <Note label="自動構築の仕様・注意" className="mb-2">
          <p>
            登録したレシピに対して、条件を満たすスキル手順を探します。探索方法はビームサーチ（途中の候補手順を評価して有望なものだけを残しながら1手ずつ伸ばしていく方法）です。詳しい仕様は「計算ロジック解説」タブにあります。
          </p>
          <p className="mt-2">
            <strong>モード：</strong>
            「個別マクロ」（既定。レシピごとに別々のマクロを探します。目的は全レシピ共通）と「共用マクロ」（複数レシピ向け・上級者向け。全レシピを1つのマクロで完成させます。目的は手数最小に固定で、共用マクロ専用の設定が増えます）から選べます。
          </p>
          <p className="mt-2">
            <strong>ステータスと対象スキル：</strong>
            実効ステータス（CP {stats.cp}／作業精度{" "}
            {stats.craftsmanship}／加工精度 {stats.control}
            、食事・薬品込み）で探します。
            {cosmic
              ? "コスモステディハンドの効果中は、ヘイスティタッチ／デアリングタッチ／突貫作業も候補に含めます（効果外では使いません）。"
              : "成功率が100%でないスキル（ヘイスティタッチ／デアリングタッチ／突貫作業）は候補に含めません。"}
            匠の早業・設計変更・経過観察は候補から除外し、秘訣／集中加工／集中作業は一心不乱の効果中のみ使います。
          </p>
          <p className="mt-2">
            <strong>目的：</strong>
            「手数最小」は最も短い手順、「実行時間最小」はマクロの&lt;wait.X&gt;の合計が最も短い手順、「品質の余裕最大」はCP上限内で到達品質が最大になる手順です。品質の余裕最大では、品質が必要値に届かない場合も到達品質と必要初期品質を表示します。
          </p>
          <p className="mt-2">
            <strong>共用マクロの条件：</strong>
            品質は各レシピで必要値に届けばよく、超過しても構いません。品質に届く前に完成する手順は認めず、既定では全レシピが同じ最終手で完成する形を探します。末尾はみ出しの許容や手数差の制限など、共用マクロ専用の設定は、共用マクロを選んだときに表示されます。
          </p>
          <p className="mt-2">
            <strong>グループ分け：</strong>
            全レシピを1つにまとめられない場合は、グループに分けた分割案を提示します（単独でも手順が見つからないレシピは別に表示します）。分割の試し方は「グループ分け方式」で選べます。結果には、レシピごとに個別マクロより何手増えるかも表示します。
          </p>
          <p className="mt-2">
            <strong>並列探索：</strong>
            互いに独立した探索は並列に実行します（同時に実行する数はCPUのスレッド数から決め、最大6）。並列に実行しても、採用される結果は1つずつ順に実行した場合と同じになるよう調整しています。並列実行が使えない環境では、自動的に1つずつ順に実行します。
          </p>
          <p className="mt-2">
            <strong>注意：</strong>
            探索は候補を絞り込みながら進めるため、最適な手順が必ず見つかる保証はなく、手順が見つからなくても存在しないことの証明にはなりません。条件によっては数十秒〜数分かかることがあります（途中で中止できます）。遅い場合は「探索の強さ」の2設定を切ってください。
          </p>
        </Note>
        <div data-guide="mode" className="mb-3 flex flex-wrap items-center gap-2">
          <span id="auto-mode-label" className="text-sm font-bold">
            自動構築モード
          </span>
          <div
            role="group"
            aria-labelledby="auto-mode-label"
            className="flex overflow-hidden rounded-md border border-[var(--border)]"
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
                    ? "bg-[var(--accent)] font-bold text-[var(--on-accent)]"
                    : "bg-[var(--surface-alt)] text-[var(--text)]"
                }`}
                onClick={() => {
                  if (mode === value) return;
                  setMode(value);
                  setIndividualResults(null);
                  setSharedResult(null);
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

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="recipe-set-select">
            保存済みレシピセット
          </label>
          <select
            id="recipe-set-select"
            className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-base sm:max-w-xs"
            disabled={setMutationPending}
            value={
              selectedSetId === null || deletedSetIds.has(selectedSetId)
                ? ""
                : selectedSetId
            }
            onChange={(e) => {
              const set = visibleRecipeSets.find(
                (s) => s.id === Number(e.target.value),
              );
              if (set) loadSet(set);
            }}
          >
            {(selectedSetId === null || deletedSetIds.has(selectedSetId)) && (
              <option value="">（未保存のセット）</option>
            )}
            {visibleRecipeSets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}（{s.items.length}レシピ）
                {s.id < 0 ? "（保存中…）" : ""}
              </option>
            ))}
          </select>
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
        <p className="mt-2 text-xs text-[var(--dim)]">
          {loadedSet
            ? dirty
              ? `読み込み中：「${loadedSet.name}」— 未保存の変更があります（「上書き保存」でこのセットに反映されます）`
              : `読み込み中：「${loadedSet.name}」`
            : "未保存の新規セットです。"}
        </p>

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

        <ol className="mt-3 space-y-2">
          {rows.map((row, i) => (
            <li
              key={row.key}
              data-guide={i === 0 ? "recipe" : undefined}
              className="rounded-md border border-[var(--border)] bg-[var(--surface-alt)] p-2"
            >
              <div className="flex items-center gap-2">
                <span className="num shrink-0 text-sm font-bold text-[var(--dim)]">
                  {i + 1}
                </span>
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
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                <div>
                  <label
                    htmlFor={`auto-diff-${row.key}`}
                    className="mb-1 block text-xs text-[var(--dim)]"
                  >
                    製作難易度
                  </label>
                  <select
                    id={`auto-diff-${row.key}`}
                    aria-label={`レシピ${i + 1} 製作難易度`}
                    className={inputCls}
                    value={row.recipeLevel}
                    onChange={(e) =>
                      updateRow(row.key, { recipeLevel: e.target.value })
                    }
                  >
                    <option value="">（未選択）</option>
                    {row.recipeLevel !== "" &&
                      !difficulties.some((d) => d.label === row.recipeLevel) && (
                        <option value={row.recipeLevel}>{row.recipeLevel}</option>
                      )}
                    {difficulties.map((d) => (
                      <option key={d.id} value={d.label}>
                        {DIFFICULTY_NOTES[d.label]
                          ? `${d.label}（${DIFFICULTY_NOTES[d.label]}）`
                          : d.label}
                      </option>
                    ))}
                  </select>
                </div>
                <RowNum
                  id={`auto-dur-${row.key}`}
                  label="耐久"
                  ariaLabel={`レシピ${i + 1} 耐久`}
                  value={row.durabilityMax}
                  field={FIELDS.saveRecipeSet.items.durabilityMax}
                  onChange={(v) => updateRow(row.key, { durabilityMax: v })}
                />
                <RowNum
                  id={`auto-prog-${row.key}`}
                  label="必要工数"
                  ariaLabel={`レシピ${i + 1} 必要工数`}
                  value={row.requiredProgress}
                  field={FIELDS.saveRecipeSet.items.requiredProgress}
                  onChange={(v) => updateRow(row.key, { requiredProgress: v })}
                />
                <RowNum
                  id={`auto-qual-${row.key}`}
                  label="最大品質"
                  ariaLabel={`レシピ${i + 1} 最大品質`}
                  value={row.requiredQuality}
                  field={FIELDS.saveRecipeSet.items.requiredQuality}
                  onChange={(v) => updateRow(row.key, { requiredQuality: v })}
                />
                <RowNum
                  id={`auto-init-${row.key}`}
                  label="初期品質"
                  ariaLabel={`レシピ${i + 1} 初期品質`}
                  value={row.initialQuality}
                  placeholder="0"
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
            </li>
          ))}
        </ol>
        <Note label="製作難易度の選び方（Lv100）" className="mt-1">
          ゲーム内の表記で選びます。「高難易度レシピ」の表記がなければ「100」または「100★〜★★★★」、「高難易度レシピ」なら「100◆」、コスモEX+高難易度なら「100★★★★◆」です。
        </Note>

        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={btnCls}
            onClick={() => {
              markDirty();
              setRows((prev) => [...prev, blankRow(currentRecipe.recipeLevel)]);
            }}
          >
            レシピ行を追加
          </button>
          <button
            type="button"
            className={btnCls}
            onClick={() => {
              markDirty();
              setRows((prev) => [
                ...prev,
                {
                  ...blankRow(currentRecipe.recipeLevel),
                  name: currentRecipe.name,
                  durabilityMax: currentRecipe.durabilityMax,
                  requiredProgress: currentRecipe.requiredProgress,
                  requiredQuality: currentRecipe.requiredQuality,
                  initialQuality: currentRecipe.initialQuality,
                },
              ]);
            }}
          >
            手動構築のレシピ設定から追加
          </button>
          {loadedSet ? (
            <>
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending || rows.length === 0}
                onClick={() => saveCurrentSet(loadedSet.id)}
              >
                {saveSet.isPending && saveSet.variables?.overwrite
                  ? "上書き保存中…"
                  : `上書き保存${dirty ? "（未保存の変更あり）" : ""}`}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={setMutationPending || rows.length === 0}
                onClick={() => saveCurrentSet(null)}
              >
                {saveSet.isPending && !saveSet.variables?.overwrite
                  ? "新規保存中…"
                  : "別名で新規保存"}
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
                ? "新規保存中…"
                : "名前を付けて新規保存"}
            </button>
          )}
          <span role="status" className="self-center text-xs text-[var(--dim)]">
            {saveStatus}
          </span>
        </div>

        <div data-guide="skills" className="mt-4 border-t border-[var(--border)] pt-3">
          <h3 className="text-sm font-bold">使用できるスキル</h3>
          <div className="mt-2 flex items-start gap-2">
            <input
              id="auto-meister"
              type="checkbox"
              className="mt-1"
              checked={allowMeister}
              disabled={searching}
              onChange={(e) => setAllowMeister(e.target.checked)}
            />
            <div className="text-sm">
              <label htmlFor="auto-meister" className="font-bold">
                マイスター専用スキルを許可
              </label>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                マイスタークラスで製作する場合にオンにしてください（候補にクイックイノベーション・一心不乱を含めます。設計変更は対象外）。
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
                コスモステディハンド使用可（手動構築と共通）
              </label>
              <Note label="コスモステディハンドとは・複数レシピでの扱い">
                コンテンツアクション2が使えるレシピの場合にオンにします。CP消費なし・1製作1回までで、続く3ターンのアクションが確実に成功するため、効果中に限りヘイスティタッチ／デアリングタッチ／突貫作業も候補に含めます。
                設定はレシピセット全体で共通です。全レシピで使える場合のみオンにし、混在する場合はオフにしてください。セットと一緒に保存されます。
              </Note>
            </div>
          </div>
        </div>

        <div data-guide="objective" className="mt-4 border-t border-[var(--border)] pt-3">
          <h3 className="text-sm font-bold">目的と手数の設定</h3>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor="auto-objective"
                className="mb-1 block text-xs text-[var(--dim)]"
              >
                目的{sharedSearch && "（共用マクロは手数最小固定）"}
                {multi && !sharedSearch && "（全レシピ共通）"}
              </label>
              <select
                id="auto-objective"
                className={inputCls}
                value={sharedSearch ? "steps" : objective}
                disabled={searching || sharedSearch}
                onChange={(e) =>
                  setObjective(e.target.value as SearchObjective)
                }
              >
                <option value="steps">手数最小</option>
                <option value="quality">品質の余裕最大</option>
                <option value="time">実行時間最小</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="auto-max-steps"
                className="mb-1 block text-xs text-[var(--dim)]"
              >
                最大手数
              </label>
              <input
                id="auto-max-steps"
                type="number"
                min={5}
                max={60}
                className={`${inputCls} w-24`}
                value={maxSteps}
                disabled={searching}
                onChange={(e) => setMaxSteps(Number(e.target.value))}
              />
            </div>
            <span className="pb-2 text-xs text-[var(--dim)]">
              既定30手（マクロ2本分）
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
                onChange={(e) => setTailOverrunOn(e.target.checked)}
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
                  <input
                    id="auto-tail-overrun-count"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={3}
                    className="num w-16 shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)]"
                    value={tailOverrunCount}
                    disabled={searching || !tailOverrunOn}
                    onChange={(e) =>
                      setTailOverrunCount(Number(e.target.value))
                    }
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
                onChange={(e) => setMaxStepDiffOn(e.target.checked)}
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
                  <input
                    id="auto-max-step-diff"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={60}
                    className="num w-16 shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)]"
                    value={maxStepDiffCount}
                    disabled={searching || !maxStepDiffOn}
                    onChange={(e) =>
                      setMaxStepDiffCount(Number(e.target.value))
                    }
                  />
                  手まで
                </span>
                <Note label="手数差の制限の仕様">
                  共用マクロは、レシピごとに単独で探した個別マクロ（手数最小）より手数が増えることがあります。オンにすると、どれか1レシピでも「共用マクロの手数
                  −
                  個別マクロの手数」が指定値を超えた共用案は採用せず、より小さい組み合わせを試します。判定は平均ではなく、最も増えたレシピの手数差で行います（例：＋2手までに制限すると、1レシピだけ＋7手になる4レシピ共用は採用されず、そのレシピを外した組み合わせや、＋2手以内に収まる2件の組み合わせが候補になります）。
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
                「中規模優先」（既定）は、試す組み合わせの大きさを登録レシピ数の半分程度までに絞ります（上限は「レシピ数の半分（切り上げ）＋1件、最大10件」。例：7件なら最大5件、20件なら最大10件。残りが上限以下になったら、その全件共用も試します）。数値条件の近さ（個別マクロの手数の近さ、必要な作業・加工効率のばらつき、最小耐久）で有望な組み合わせから試します。数値条件が他と大きく離れたレシピは単独や小さいグループへ回りやすくなります。代わりに、上限を超える大きなグループ（例：7件中6件共用）は試しません。
                「大規模優先」は、全レシピ共用から始めて大きい組み合わせ順に試します。似たレシピばかりなら有利ですが、レシピ数が多く数値条件がばらばらな場合、まとまる見込みの薄い大きな組み合わせを試して試行回数の上限を使い切り、中規模の組み合わせを試す前に2件の組み合わせと単独へ進んでしまうことがあります。
                「両方」は2つの方式をどちらも実行し、グループ数が少ない方を採用します（同じ組み合わせは再び探索しません）。同数の場合は個別マクロとの手数差の合計が小さい方です。代わりに探索時間は増えます。
              </Note>
            </div>
          )}

        </div>

        <div data-guide="strength" className="mt-4 border-t border-[var(--border)] pt-3">
          <h3 className="text-sm font-bold">
            探索の強さ
          </h3>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            下の2つは既定でオンです。遅い場合は、まず時間のかかる深掘りモードを切り、それでも遅ければ積極評価も切ってください。設定は保存されます。{guideActive && "（ガイド中はお試しのため両方オフです。ガイドを終えると元の設定に戻ります）"}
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
                途中で残す候補の上限を、進み具合の似た候補同士の枠あたり20件から200件に広げるため、深掘りオフ時には途中で候補から外れてしまう手順も残り、より短いマクロが見つかることがあります。
                代わりに自動構築時間はおおむね10倍前後になり、単一レシピでも数秒〜十数秒、共用マクロで組み合わせを多く試す場合は数分かかることがあります（途中で中止できます）。深掘り時は深掘りオフ時の自動構築も実行して良い方を採用するため、結果が悪くなることはありません。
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
                手数最小（共用マクロ含む）では、通常の評価に加えて「手数を減らすことを優先し、CPの消費をあまり気にしない」評価でも探索し、短い方を採用します。探索時間は増えます。
              </span>
              <Note label="積極評価の仕様・所要時間">
                通常の評価は、手数の少なさだけでなくCPの効率も見て候補を残します。そのためCPに余裕がある条件では、CPを節約する候補ばかりが残り、CPを多く使って手数を減らす構成が途中で候補から外れて、手数の多い結果になることがあります。
                積極評価は、手数の少なさと残り耐久・インナークワイエット・バフの価値を重視し、CP消費の重みを下げた評価です。通常の評価と両方を実行して、良い方（手数が少ない方、同点ならCPが小さい方）を採用します。CPが厳しい条件では積極評価だけでは手順を取りこぼすことがあるため、両方を実行します。
                オフにすると通常の評価のみ実行します（速くなりますが、CPに余裕がある条件で手数が増えることがあります）。目的「品質の余裕最大」「実行時間最小」には影響しません。
              </Note>
            </div>
          </div>
        </div>

        <div data-guide="run" className="mt-4 flex flex-wrap items-center gap-3">
          {searching ? (
            <button
              type="button"
              className={btnCls}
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
              className={accentBtnCls}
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
            <span role="status" className="text-sm text-[var(--warn)]">
              まず上の「ステータス」に最大CP・作業精度・加工精度（素）を入力してください。入力した値はこのブラウザに保存されます。
            </span>
          )}
        </div>

        {searching && (
          <div
            role="status"
            aria-live="polite"
            className="num mt-3 rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-sm"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-bold">
                {progressInfo?.label ?? "自動構築中"}
                {effectiveDeepSearchOn ? "（深掘りモード）" : ""}
              </span>
              <span className="text-[var(--dim)]">
                経過 {Math.floor(searchElapsedSec / 60)}:
                {String(searchElapsedSec % 60).padStart(2, "0")}
              </span>
            </div>
            <div
              className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--border)]"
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
            <p className="mt-1.5 text-xs text-[var(--dim)]">
              {progressInfo && progressInfo.total > 0
                ? `${progressInfo.completed}/${progressInfo.total}件完了`
                : progressInfo
                  ? `試行${progressInfo.completed}件完了`
                  : "探索を開始しています"}
              {progressInfo
                ? `／${progressInfo.explored.toLocaleString()}通りを評価／${
                    progressInfo.workers > 1
                      ? `並列${progressInfo.workers}件で実行中`
                      : "並列探索なし"
                  }`
                : ""}
              {progressInfo?.detail ? `／${progressInfo.detail}` : ""}
            </p>
            {progressInfo && progressInfo.activeTasks.length > 0 && (
              <ul
                className="mt-2 grid gap-1.5 sm:grid-cols-2"
                aria-label="並列探索の状況"
              >
                {progressInfo.activeTasks.slice(0, 6).map((task, i) => (
                  <li
                    key={i}
                    className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
                  >
                    <p className="truncate text-xs font-bold" title={task.label}>
                      {task.label}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--dim)]">
                      {task.depth > 0
                        ? `${task.depth}手目まで／候補${task.beamSize.toLocaleString()}件／${task.explored.toLocaleString()}通りを評価`
                        : "探索を開始しています"}
                    </p>
                  </li>
                ))}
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

        {individualResults && individualResults.entries.length > 0 && (
          <div>
            {individualResults.total > 1 && (
              <>
                <p
                  className={`mt-3 rounded-md px-3 py-2 text-sm font-bold ${
                    individualResults.entries.every(
                      (e) => e.result.found && !e.verifyFailed,
                    ) &&
                    individualResults.entries.length ===
                      individualResults.total
                      ? "bg-[var(--buff-bg)] text-[var(--good)]"
                      : "bg-[var(--warn-bg)] text-[var(--warn)]"
                  }`}
                >
                  個別マクロの自動構築（{objectiveLabel(objective)}）：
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
            {individualResults.entries.map((entry, i) =>
              entry.verifyFailed ? (
                <div
                  key={i}
                  className="mt-3 rounded-md bg-[var(--warn-bg)] px-3 py-2"
                >
                  <p className="text-sm font-bold text-[var(--warn)]">
                    {(individualResults.total > 1 || entry.snapshot.name) &&
                      `${entry.snapshot.name}：`}
                    自動構築の結果がシミュレーションで条件を満たさなかったため、表示しませんでした。
                  </p>
                </div>
              ) : (
                <SingleResult
                  key={i}
                  title={
                    individualResults.total > 1 || entry.snapshot.name
                      ? `${entry.snapshot.name}（${entry.snapshot.recipeLevel}）`
                      : undefined
                  }
                  result={entry.result}
                  snapshot={entry.snapshot}
                  cpLimit={stats.cp}
                  cosmic={cosmic}
                  allowMeister={allowMeister}
                  onShowInCopyArea={(steps) => {
                    const label = singleResultLabel(
                      entry.snapshot,
                      entry.result.objective,
                    );
                    showInCopyArea({
                      label,
                      name: entry.snapshot.name || label,
                      steps,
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
                        singleResultLabel(
                          entry.snapshot,
                          entry.result.objective,
                        ),
                      steps: entry.result.steps,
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
              ),
            )}
          </div>
        )}

        {sharedResult && (
          <div className="mt-3">
            <p
              className={`rounded-md px-3 py-2 text-sm font-bold ${
                sharedResult.fullSetCovered
                  ? "bg-[var(--buff-bg)] text-[var(--good)]"
                  : "bg-[var(--warn-bg)] text-[var(--warn)]"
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
            {sharedResult.groups.map((group, gi) => (
              <GroupResult
                key={gi}
                group={group}
                groupNumber={gi + 1}
                groupCount={sharedResult.groups.length}
                recipes={sharedRecipes}
                individualSteps={sharedResult.individualSteps}
                setName={setName.trim()}
                cpLimit={stats.cp}
                onShowInCopyArea={(payload) => showInCopyArea(payload)}
                onLoadToManual={onLoadToManual}
              />
            ))}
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
        emptyText="自動構築の結果がここに表示されます。編集する場合は、結果の「手動構築タブへ送る」を使ってください。"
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

function objectiveLabel(objective: SearchObjective): string {
  return objective === "quality"
    ? "品質の余裕最大"
    : objective === "time"
      ? "実行時間最小"
      : "手数最小";
}

function singleResultLabel(
  snapshot: SingleSnapshot,
  objective: SearchObjective,
): string {
  return snapshot.name
    ? `${snapshot.name}（${objectiveLabel(objective)}）`
    : `自動構築 ${snapshot.recipeLevel}（${objectiveLabel(objective)}）`;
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

function SingleResult({
  title,
  result,
  snapshot,
  cpLimit,
  cosmic,
  allowMeister,
  onShowInCopyArea,
  onLoadToManual,
}: {
  /** Recipe heading, shown in 個別モード where results are listed. */
  title?: string;
  result: SearchResult;
  snapshot: SingleSnapshot;
  cpLimit: number;
  cosmic: boolean;
  allowMeister: boolean;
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
        {result.closest && (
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
        <p className="num mt-1 text-xs text-[var(--dim)]">
          {result.explored.toLocaleString()}通りを評価／
          {(result.elapsedMs / 1000).toFixed(1)}秒
        </p>
      </div>
    );
  }

  // 品質の余裕最大 figures: reached quality (initial included), its
  // margin over the requirement, and the initial quality this sequence
  // needs to reach the requirement exactly.
  const reachedQuality = result.totalQuality + snapshot.initialQuality;
  const qualityMargin = reachedQuality - snapshot.requiredQuality;
  const neededInitialQuality = Math.max(
    0,
    snapshot.requiredQuality - result.totalQuality,
  );
  const qualityShort = result.objective === "quality" && qualityMargin < 0;

  return (
    <div
      className={`mt-3 rounded-md px-3 py-2 ${
        qualityShort ? "bg-[var(--warn-bg)]" : "bg-[var(--buff-bg)]"
      }`}
    >
      {title && <p className="text-sm font-bold">{title}</p>}
      <p
        className={`num text-sm font-bold ${
          qualityShort ? "text-[var(--warn)]" : "text-[var(--good)]"
        }`}
      >
        見つかりました：{result.steps.length}手／CP {result.totalCp}
        （上限 {cpLimit}）／工数 {result.totalProgress}
        （必要 {snapshot.requiredProgress}）／
        {result.objective === "quality" ? "到達品質" : "品質"} {reachedQuality}
        （必要 {snapshot.requiredQuality}
        {snapshot.initialQuality > 0 &&
          `、初期品質 ${snapshot.initialQuality} 込み`}
        ）
        {result.objective === "quality" &&
          (qualityMargin >= 0
            ? `／余裕 +${qualityMargin}（必要初期品質 ${neededInitialQuality}）`
            : `／必要初期品質 ${neededInitialQuality}（初期品質 ${snapshot.initialQuality} では ${-qualityMargin} 不足）`)}
        ／実行時間 約{formatSeconds(result.timeSeconds)}秒
      </p>
      <p className="mt-1 text-sm leading-relaxed">{result.steps.join(" → ")}</p>
      <p className="num mt-1 text-xs text-[var(--dim)]">
        {result.explored.toLocaleString()}通りを評価／
        {(result.elapsedMs / 1000).toFixed(1)}秒。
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
          手動構築タブへ送る（新規マクロとして読み込む）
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
  onChange,
}: {
  id: string;
  label: string;
  ariaLabel: string;
  value: number | null;
  placeholder?: string;
  field?: Record<string, string | number | boolean | undefined>;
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
        className={inputCls}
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
        {group.closest && (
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
    <div className="mt-3 rounded-md bg-[var(--buff-bg)] px-3 py-2">
      <p className="num text-sm font-bold text-[var(--good)]">
        {title}：{group.steps.length}手／CP {group.totalCp}（上限 {cpLimit}）
        ／実行時間 約{formatSeconds(group.timeSeconds)}秒
      </p>
      <p className="mt-1 text-sm leading-relaxed">{group.steps.join(" → ")}</p>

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
              steps: group.steps,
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
          手動構築タブへ送る（新規マクロとして読み込む）
        </button>
      </div>
    </div>
  );
}
