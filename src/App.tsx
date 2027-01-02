import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  normalizeDifficultyLabel,
  type ApiResponse,
} from "./api";
import { FIELDS } from "./fields";
import {
effectiveDifficulty,
MEISTER_SKILLS,
reverseRequirements,
simulate,
type BuffState,
type ReverseResult,
type SimResult,
type StepResult,
} from "./calc";
import { AutoBuild, type LoadToManualPayload } from "./AutoBuild";
import { GuideOverlay, type GuideStep } from "./Guide";
import { LogicDoc } from "./LogicDoc";
import {
  buildMacroChunks,
  MacroTextSection,
  ProductionPlan,
} from "./MacroText";
import { copyText } from "./clipboard";
import { Dropdown } from "./Dropdown";
import { BackupSection } from "./Backup";
import {
  FOOD_PRESETS,
  MEDICINE_PRESETS,
  type EffectPreset,
} from "./presets";
import { ShareLinkButton } from "./ShareLink";
import {
  decodeShareToken,
  shareTokenFromHash,
  type DecodedShare,
  type ShareSnapshot,
} from "./share";
import fcLogo from "./assets/fc-logo.svg";

// Display-only annotations for the difficulty dropdown. Lv100 normal
// recipes pick 100 / 100 ★〜★★★★ as marked (one shared coefficient,
// Cosmic Exploration normal included), so only the ◆ entries — the
// aggregated high-difficulty set and the Cosmic EX+ exception — need
// explaining.
const DIFFICULTY_NOTES: Record<string, string> = {
  "100 ◆": "高難易度レシピ",
  "100 ★★★★◆": "コスモエクスプローラーEX+高難易度",
};

type State = ApiResponse<typeof api, "getState">;
type Macro = State["macros"][number];
type Profile = State["profile"];
type Effect = Profile["food"];

// Editable copy of the stat profile; numeric effect fields may be empty
// while typing (treated as 0 when saving / calculating).
interface EffectDraft {
  name: string;
  cpPercent: number | null;
  cpCap: number | null;
  craftsmanshipPercent: number | null;
  craftsmanshipCap: number | null;
  controlPercent: number | null;
  controlCap: number | null;
}

interface ProfileDraft {
  baseCp: number;
  baseCraftsmanship: number;
  baseControl: number;
  classLevel: number;
  food: EffectDraft;
  medicine: EffectDraft;
  foodOn: boolean;
  medicineOn: boolean;
  // マクロ分割SE: append an /echo <se.7> line to each macro chunk.
  macroSplitSeOn: boolean;
  // Auto-build 軽量化オプション: 深掘りモード / 積極評価 toggles,
  // both default on; turning them off lightens the search.
  deepSearchOn: boolean;
  aggressiveEvalOn: boolean;
  // Shared-macro grouping strategy: "mid" (default, 中規模優先） runs
  // only the mid-size-first cover, "legacy" （大規模優先） only the
  // largest-first cover, "both" runs both and adopts fewer groups.
  groupingStrategy: "mid" | "legacy" | "both";
  // 並列実行数引き上げ (default off, spec-dependent): raise the
  // worker cap from 6 to threads-1 (max 15).
  parallelBoostOn: boolean;
  // 失敗時の食事・薬品提案 (default off): keep near-miss candidates
  // (incl. CP-headroom side beam) during search.
  foodProposalOn: boolean;
  certifyOn: boolean;
  // Search preferences saved independently of recipe sets.
  autoMaxSteps: number;
  sharedTailOverrunOn: boolean;
  sharedTailOverrunCount: number;
  sharedMaxStepDiffOn: boolean;
  sharedMaxStepDiffCount: number;
}

function toProfileDraft(p: Profile): ProfileDraft {
  return {
    baseCp: p.baseCp,
    baseCraftsmanship: p.baseCraftsmanship,
    baseControl: p.baseControl,
    classLevel: p.classLevel ?? 100,
    food: { ...p.food },
    medicine: { ...p.medicine },
    foodOn: p.foodOn,
    medicineOn: p.medicineOn,
    macroSplitSeOn: p.macroSplitSeOn,
    deepSearchOn: p.deepSearchOn,
    aggressiveEvalOn: p.aggressiveEvalOn,
    groupingStrategy: p.groupingStrategy,
    parallelBoostOn: p.parallelBoostOn,
    foodProposalOn: p.foodProposalOn ?? false,
    certifyOn: p.certifyOn ?? false,
    autoMaxSteps: p.autoMaxSteps,
    sharedTailOverrunOn: p.sharedTailOverrunOn,
    sharedTailOverrunCount: p.sharedTailOverrunCount,
    sharedMaxStepDiffOn: p.sharedMaxStepDiffOn,
    sharedMaxStepDiffCount: p.sharedMaxStepDiffCount,
  };
}

function effectFromDraft(e: EffectDraft): Effect {
  return {
    name: e.name,
    cpPercent: e.cpPercent ?? 0,
    cpCap: Math.trunc(e.cpCap ?? 0),
    craftsmanshipPercent: e.craftsmanshipPercent ?? 0,
    craftsmanshipCap: Math.trunc(e.craftsmanshipCap ?? 0),
    controlPercent: e.controlPercent ?? 0,
    controlCap: Math.trunc(e.controlCap ?? 0),
  };
}

function fromProfileDraft(p: ProfileDraft): Profile {
  return {
    baseCp: Math.trunc(p.baseCp),
    baseCraftsmanship: Math.trunc(p.baseCraftsmanship),
    baseControl: Math.trunc(p.baseControl),
    classLevel: Math.min(100, Math.max(1, Math.trunc(p.classLevel) || 100)),
    food: effectFromDraft(p.food),
    medicine: effectFromDraft(p.medicine),
    foodOn: p.foodOn,
    medicineOn: p.medicineOn,
    macroSplitSeOn: p.macroSplitSeOn,
    deepSearchOn: p.deepSearchOn,
    aggressiveEvalOn: p.aggressiveEvalOn,
    groupingStrategy: p.groupingStrategy,
    parallelBoostOn: p.parallelBoostOn,
    foodProposalOn: p.foodProposalOn,
    certifyOn: p.certifyOn,
    autoMaxSteps: Math.min(
      60,
      Math.max(5, Math.trunc(p.autoMaxSteps) || 30),
    ),
    sharedTailOverrunOn: p.sharedTailOverrunOn,
    sharedTailOverrunCount: Math.min(
      3,
      Math.max(1, Math.trunc(p.sharedTailOverrunCount) || 2),
    ),
    sharedMaxStepDiffOn: p.sharedMaxStepDiffOn,
    sharedMaxStepDiffCount: Math.min(
      60,
      Math.max(0, Math.trunc(p.sharedMaxStepDiffCount) || 0),
    ),
  };
}

interface Stats {
  cp: number;
  craftsmanship: number;
  control: number;
}

// Food/medicine bonus: percent of the base stat, floored, capped.
// Food and medicine are each computed from the base stat and summed
// (verified: base CP620/加工5058 + アリペブレHQ + 魔匠の薬液HQ
// = CP747 / 加工5173).
function statBonus(base: number, percent: number | null, cap: number | null): number {
  if (!base || !percent || !cap) return 0;
  return Math.min(cap, Math.floor((base * percent) / 100));
}

function effectBonuses(effect: EffectDraft, base: Stats): Stats {
  return {
    cp: statBonus(base.cp, effect.cpPercent, effect.cpCap),
    craftsmanship: statBonus(
      base.craftsmanship,
      effect.craftsmanshipPercent,
      effect.craftsmanshipCap,
    ),
    control: statBonus(base.control, effect.controlPercent, effect.controlCap),
  };
}

/** "CP+100／加工精度+115" from actual bonuses, or the formula when the
 *  base stat is not entered yet. */
function bonusText(effect: EffectDraft, bonuses: Stats): string {
  const parts: string[] = [];
  if (bonuses.cp > 0) parts.push(`CP+${bonuses.cp}`);
  if (bonuses.craftsmanship > 0) parts.push(`作業精度+${bonuses.craftsmanship}`);
  if (bonuses.control > 0) parts.push(`加工精度+${bonuses.control}`);
  if (parts.length > 0) return parts.join("／");
  const formula: string[] = [];
  if (effect.cpPercent) formula.push(`CP +${effect.cpPercent}% (上限${effect.cpCap ?? 0})`);
  if (effect.craftsmanshipPercent)
    formula.push(`作業精度 +${effect.craftsmanshipPercent}% (上限${effect.craftsmanshipCap ?? 0})`);
  if (effect.controlPercent)
    formula.push(`加工精度 +${effect.controlPercent}% (上限${effect.controlCap ?? 0})`);
  return formula.length > 0 ? formula.join("／") : "効果なし";
}

interface Draft {
  id: number | null;
  name: string;
  recipeLevel: string;
  cp: number | null;
  craftsmanship: number | null;
  control: number | null;
  /** Crafter class level (drives the difficulty factor rule). */
  classLevel: number;
  durabilityMax: number | null;
  requiredProgress: number | null;
  requiredQuality: number | null;
  initialQuality: number | null;
  cosmicSteadyHandAllowed: boolean;
  meisterAllowed: boolean;
  // cp / craftsmanship / control are base (素) stats; food/medicine
  // bonuses are added for calculation when these are on.
  foodOn: boolean;
  medicineOn: boolean;
  steps: string[];
  // Food / medicine effect values carried by a share link, applied
  // for display instead of the saved profile so opening a link never
  // overwrites the recipient's own settings. Null = use the profile.
  // Not persisted with the macro (only the toggles are saved).
  foodEffect: EffectDraft | null;
  medicineEffect: EffectDraft | null;
}

// A new macro starts from the saved base stats and the last food/medicine
// toggle state; everything else is blank.
function blankDraft(profile?: Profile): Draft {
  return {
    id: null,
    name: "",
    recipeLevel: "",
    cp: profile?.baseCp || null,
    craftsmanship: profile?.baseCraftsmanship || null,
    control: profile?.baseControl || null,
    classLevel: profile?.classLevel ?? 100,
    durabilityMax: null,
    requiredProgress: null,
    requiredQuality: null,
    initialQuality: null,
    cosmicSteadyHandAllowed: false,
    meisterAllowed: false,
    foodOn: profile?.foodOn ?? false,
    medicineOn: profile?.medicineOn ?? false,
    steps: [],
    foodEffect: null,
    medicineEffect: null,
  };
}

function toDraft(m: Macro): Draft {
  return {
    id: m.id,
    name: m.name,
    recipeLevel: m.recipeLevel,
    cp: m.cp || null,
    craftsmanship: m.craftsmanship || null,
    control: m.control || null,
    classLevel: m.classLevel ?? 100,
    durabilityMax: m.durabilityMax || null,
    requiredProgress: m.requiredProgress,
    requiredQuality: m.requiredQuality,
    initialQuality: m.initialQuality,
    cosmicSteadyHandAllowed: m.cosmicSteadyHandAllowed,
    meisterAllowed: m.meisterAllowed,
    foodOn: m.foodOn,
    medicineOn: m.medicineOn,
    steps: [...m.steps],
    foodEffect: null,
    medicineEffect: null,
  };
}

/** Normalized values sent to saveMacro (and mirrored into the list). */
function macroSaveValues(d: Draft) {
  return {
    name: d.name.trim() || "無題マクロ",
    recipeLevel: d.recipeLevel,
    cp: Math.trunc(d.cp ?? 0) || 0,
    craftsmanship: Math.trunc(d.craftsmanship ?? 0) || 0,
    control: Math.trunc(d.control ?? 0) || 0,
    classLevel: Math.min(100, Math.max(1, Math.trunc(d.classLevel) || 100)),
    durabilityMax: Math.max(0, Math.trunc(d.durabilityMax ?? 0) || 0),
    requiredProgress: d.requiredProgress,
    requiredQuality: d.requiredQuality,
    initialQuality: d.initialQuality,
    cosmicSteadyHandAllowed: d.cosmicSteadyHandAllowed,
    meisterAllowed: d.meisterAllowed,
    foodOn: d.foodOn,
    medicineOn: d.medicineOn,
    steps: [...d.steps],
  };
}

/** Draft for a macro opened from a share link: an unsaved new macro
 *  (id null). The link's food / medicine effect values become a
 *  display override only when they differ from the recipient's saved
 *  profile, which is never overwritten by opening a link. */
function draftFromShare(
  snapshot: ShareSnapshot,
  profile: ProfileDraft | null,
): Draft {
  const sameEffect = (a: EffectDraft | undefined, b: ShareSnapshot["food"]) =>
    a !== undefined &&
    (a.name ?? "") === b.name &&
    (a.cpPercent ?? 0) === b.cpPercent &&
    (a.cpCap ?? 0) === b.cpCap &&
    (a.craftsmanshipPercent ?? 0) === b.craftsmanshipPercent &&
    (a.craftsmanshipCap ?? 0) === b.craftsmanshipCap &&
    (a.controlPercent ?? 0) === b.controlPercent &&
    (a.controlCap ?? 0) === b.controlCap;
  return {
    id: null,
    name: snapshot.name,
    recipeLevel: normalizeDifficultyLabel(snapshot.recipeLevel),
    cp: snapshot.cp,
    craftsmanship: snapshot.craftsmanship,
    control: snapshot.control,
    classLevel: snapshot.classLevel ?? 100,
    durabilityMax: snapshot.durabilityMax,
    requiredProgress: snapshot.requiredProgress,
    requiredQuality: snapshot.requiredQuality,
    initialQuality: snapshot.initialQuality,
    cosmicSteadyHandAllowed: snapshot.cosmicSteadyHandAllowed,
    meisterAllowed: snapshot.meisterAllowed ?? false,
    foodOn: snapshot.foodOn,
    medicineOn: snapshot.medicineOn,
    steps: [...snapshot.steps],
    foodEffect: sameEffect(profile?.food, snapshot.food)
      ? null
      : { ...snapshot.food },
    medicineEffect: sameEffect(profile?.medicine, snapshot.medicine)
      ? null
      : { ...snapshot.medicine },
  };
}

/** Snapshot of the macro being edited, for the share link. */
function snapshotFromDraft(
  draft: Draft,
  food: EffectDraft,
  medicine: EffectDraft,
): ShareSnapshot {
  return {
    name: draft.name.trim(),
    recipeLevel: draft.recipeLevel,
    cp: draft.cp,
    craftsmanship: draft.craftsmanship,
    control: draft.control,
    classLevel: draft.classLevel,
    durabilityMax: draft.durabilityMax,
    requiredProgress: draft.requiredProgress,
    requiredQuality: draft.requiredQuality,
    initialQuality: draft.initialQuality,
    cosmicSteadyHandAllowed: draft.cosmicSteadyHandAllowed,
    meisterAllowed: draft.meisterAllowed,
    foodOn: draft.foodOn,
    medicineOn: draft.medicineOn,
    food: effectFromDraft(food),
    medicine: effectFromDraft(medicine),
    steps: [...draft.steps],
  };
}

const inputCls =
  "w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-base text-[var(--text)] num";
const btnCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] hover:bg-[var(--surface-alt)] disabled:opacity-50";
const smallBtnCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--surface-alt)] disabled:opacity-40";

/** Lodestone diary template: the same reverse-calculated requirements
 *  in diary markup, ready to paste into a Lodestone blog post, in the
 *  format of the user's own macro posts. 作業精度 uses the lower bound
 *  of the range. The macro commands are the same chunks as the macro
 *  text area (マクロ分割SE reflected), blank-line separated inside
 *  [hb]...[/hb]. Sections whose reverse value is unavailable (recipe
 *  difficulty / required progress / max quality not entered) are
 *  omitted rather than filled with placeholders. */
function lodestoneTextLines(
  reverse: ReverseResult,
  macroName: string,
  macroChunks: string[][],
): string[] {
  const lines = [
    `[size=18][b]${macroName.trim() || "無題マクロ"}[/b][/size]`,
    "",
    "[b]必要能力値[/b]",
    `[color=#9900FF]CP：[b]${reverse.cpRequired}[/b][/color]`,
  ];
  if (reverse.craftsmanship) {
    const c = reverse.craftsmanship;
    lines.push(
      `[color=#009900]作業精度：[b]${c.min}[/b][/color]` +
        `（作業アクション効率：100 → 工数：[b]${c.unitAtMin}[/b]進む）`,
    );
  }
  if (reverse.control) {
    lines.push(
      `[color=#0066FF]加工精度：[b]${reverse.control.min}[/b][/color]` +
        `（加工アクション効率：100 → 品質：[b]${reverse.control.unitAtMin}[/b]上昇）`,
      "",
      "[b]必要初期品質[/b]",
      `[color=#FF00FF][b]${reverse.control.initialQualityNeeded}[/b][/color]`,
    );
  }
  lines.push("", "[b]マクロコマンド[/b]");
  const macroBody = macroChunks.map((chunk) => chunk.join("\n")).join("\n\n");
  lines.push(`[hb]${macroBody}[/hb]`);
  return lines;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/** Buff chips with full in-game names; the number is the remaining
 *  turns. */
function buffChips(b: BuffState): { label: string; title: string }[] {
  const chips: { label: string; title: string }[] = [];
  if (b.muscle > 0) chips.push({ label: `確信${b.muscle}`, title: "確信の残りターン" });
  if (b.veneration > 0)
    chips.push({
      label: `ヴェネレーション${b.veneration}`,
      title: "ヴェネレーションの残りターン",
    });
  if (b.innovation > 0)
    chips.push({
      label: `イノベーション${b.innovation}`,
      title: "イノベーションの残りターン",
    });
  if (b.greatStrides > 0)
    chips.push({
      label: `グレートストライド${b.greatStrides}`,
      title: "グレートストライドの残りターン",
    });
  if (b.manipulation > 0)
    chips.push({
      label: `マニピュレーション${b.manipulation}`,
      title: "マニピュレーションの残りターン",
    });
  if (b.wasteNot > 0)
    chips.push({
      label: `倹約／長期倹約${b.wasteNot}`,
      title: "倹約／長期倹約の残りターン",
    });
  if (b.trainedPerfection)
    chips.push({
      label: "匠の絶技",
      title: "匠の絶技：次の耐久消費が0",
    });
  if (b.heartAndSoul)
    chips.push({ label: "一心不乱", title: "一心不乱：秘訣／集中加工／集中作業が状態に関わらず使用可能" });
  if (b.finalAppraisal > 0)
    chips.push({ label: `最終確認${b.finalAppraisal}`, title: "最終確認の残りターン" });
  if (b.cosmicSteadyHand > 0)
    chips.push({
      label: `コスモステディハンド${b.cosmicSteadyHand}`,
      title: "コスモステディハンドの残りターン（アクションが確実に成功）",
    });
  if (b.expedience)
    chips.push({
      label: "匠の好機",
      title: "匠の好機：ヘイスティタッチがデアリングタッチに変化",
    });
  return chips;
}

/** Remove the consumed share hash without reloading (the static
 *  hosting never sees the hash, and replaceState makes no request).
 *  Inside the Muse shell location.pathname can carry the full
 *  public URL instead of a path (see shareBaseUrl in share.ts);
 *  replaceState with that absolute URL throws when it is not
 *  same-origin with the document, so fall back to a bare "#",
 *  which always resolves against the current document. */
function clearShareHash() {
  try {
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  } catch {
    try {
      window.history.replaceState(null, "", "#");
    } catch {
      // Leave the hash; the snapshot is already loaded either way.
    }
  }
}

/** Notice for a macro opened from a share link, including the
 *  fallbacks for skills / difficulty labels this build does not know
 *  (master changes must not make old links unopenable). */
function shareLoadedNotice(
  decoded: DecodedShare,
  difficulties: { label: string }[],
): string {
  const parts = [
    "共有リンクから読み込みました。保存済みマクロや自分のステータス設定は変更されていません。残す場合は「マクロに名前を付けて新規保存」してください。",
  ];
  if (decoded.unknownSkillIds.length > 0) {
    parts.push(
      `このバージョンで分からないスキル（ID ${decoded.unknownSkillIds.join("、")}）が含まれています。手順には「不明なスキル」として表示し、計算では0として扱います。`,
    );
  }
  const label = decoded.snapshot.recipeLevel;
  if (label !== "" && !difficulties.some((d) => d.label === label)) {
    parts.push(
      `製作Lv「${label}」は現在の製作Lv一覧にありません。アクション効率は表示されず、工数・品質は0として計算します。`,
    );
  }
  return parts.join("");
}

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const [tab, setTab] = useState<
    "manual" | "auto" | "logic"
  >("manual");
  // The auto-build tab mounts on first visit (so its initial recipe row
  // carries the manual recipe at that moment) and then stays mounted
  // hidden, keeping rows / results / copy area across tab switches.
  const [visitedAuto, setVisitedAuto] = useState(false);
  // Bumped after a backup import so the auto-build tab drops its local
  // rows / results, which belong to the replaced data.
  const [autoBuildKey, setAutoBuildKey] = useState(0);
  // ガイド start button at the top of the auto tab (above the
  // ステータス section, the guide's first target): AutoBuild owns the
  // guide state and registers its starter here. The button is filled
  // with the accent (ochre) color so a first-time user notices it,
  // but stays inline at the tab top instead of a floating corner
  // button that is always in the way.
  const guideStartRef = useRef<(() => void) | null>(null);
  const [guideDisabled, setGuideDisabled] = useState(true);
  const registerGuideStart = useCallback(
    (start: (() => void) | null) => {
      guideStartRef.current = start;
    },
    [],
  );
  // While the guide runs, the auto tab's ステータス section shows
  // trial stats — round numbers (CP 600 / 作業精度 5500 / 加工精度
  // 5000, food and medicine on so the trial recipe is solvable by
  // pressing 次へ alone) that read as an example rather than
  // someone's real gear. This is a local override only, and ending
  // the guide drops it: fields the user never touched revert to the
  // real stats. A field the user does rewrite during the guide is
  // also written through to the draft + saved profile right away
  // (the normal auto-tab save path, see the StatsSection handlers
  // below), so their own values stay in place after the guide and
  // can be used as-is, while untouched trial values never leak into
  // the saved stats.
  const [guideTrialStats, setGuideTrialStats] = useState<{
    cp: number | null;
    craftsmanship: number | null;
    control: number | null;
    classLevel: number;
    foodOn: boolean;
    medicineOn: boolean;
  } | null>(null);
  const handleGuideActiveChange = useCallback((active: boolean) => {
    setGuideTrialStats((prev) =>
      active
        ? (prev ?? {
            cp: 600,
            craftsmanship: 5500,
            control: 5000,
            classLevel: 100,
            foodOn: true,
            medicineOn: true,
          })
        : null,
    );
  }, []);
  const [draft, setDraft] = useState<Draft | null>(null);
  // コスモステディハンド使用可 is per-recipe situation, so manual and
  // auto keep separate values (manual: saved with the macro; auto:
  // saved with the recipe set). They only cross over on explicit
  // transfers (「手動構築レシピから追加」 / 「手動構築レシピに送る」).
  // Initialised once from the first loaded macro, then independent.
  const [autoCosmic, setAutoCosmic] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  // Manual-tab guide (tutorial): like the auto-build guide, it swaps
  // in a trial draft (お試しレシピ) and spotlights each area in turn,
  // but the manual tab owns its draft directly, so the whole draft —
  // plus the stat profile the stat fields write through to — is
  // snapshotted at start and restored wholesale at the end: nothing
  // the user does during the guide survives it, and the in-progress
  // draft they had is never lost. The start / end / steps live below,
  // next to the simulation they gate on.
  const [manualGuideStep, setManualGuideStep] = useState<number | null>(
    null,
  );
  const manualGuideSnapshotRef = useRef<{
    draft: Draft;
    dirty: boolean;
    profile: ProfileDraft | null;
    showPalette: boolean;
    saveStatus: string;
    shareNotice: string;
    shareLoaded: boolean;
  } | null>(null);
  // The folded 必要能力値（逆算） section, opened + scrolled to from
  // the share-loaded notice's in-page link.
  const reverseDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const reverseSectionRef = useRef<HTMLElement | null>(null);
  // The copy-paste macro text section, also linked from the
  // share-loaded notice (it sits near the bottom, so recipients
  // arriving from a share link may not find it).
  const macroTextSectionRef = useRef<HTMLElement | null>(null);
  // Brief glow on the jump target right after the in-page jump,
  // so the eye lands on it once the smooth scroll arrives.
  const [reverseHighlighted, setReverseHighlighted] = useState(false);
  const reverseHighlightTimerRef = useRef<number | null>(null);
  const [macroTextHighlighted, setMacroTextHighlighted] = useState(false);
  const macroTextHighlightTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (reverseHighlightTimerRef.current !== null) {
        window.clearTimeout(reverseHighlightTimerRef.current);
      }
      if (macroTextHighlightTimerRef.current !== null) {
        window.clearTimeout(macroTextHighlightTimerRef.current);
      }
    },
    [],
  );
  const [lodestoneCopyNotice, setLodestoneCopyNotice] = useState("");
  const lodestoneTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  // Manual-tab save model mirrors the recipe sets in the auto tab:
  // edits are not autosaved; 上書き保存 writes back to the loaded
  // macro, 別名で新規保存 / 名前を付けて新規保存 creates a new one.
  // `dirty` tracks unsaved edits, and the revision counter tells a
  // save completion whether further edits happened while saving.
  const [dirty, setDirty] = useState(false);
  const editRevisionRef = useRef(0);
  // Pending action that would discard unsaved edits, awaiting the
  // inline confirmation (same guard as 「新規セット」 in the auto tab).
  const [confirmDiscard, setConfirmDiscard] = useState<
    | { kind: "new" }
    | { kind: "select"; id: number }
    | { kind: "loadToManual"; payload: LoadToManualPayload }
    | { kind: "share"; decoded: DecodedShare }
    | null
  >(null);
  // Share link opened in this page: notice shown in the manual tab,
  // and the initial-load decode (the hash is read once at startup;
  // later hash changes go through the hashchange handler below).
  const [shareNotice, setShareNotice] = useState("");
  // True while the draft on screen came from a share link (the
  // notice then also points at 必要能力値（逆算）, where the
  // recipient checks the macro against their own stats). Cleared
  // wherever the notice is cleared or replaced by an error.
  const [shareLoaded, setShareLoaded] = useState(false);
  const [initialShareToken] = useState(() =>
    shareTokenFromHash(window.location.hash),
  );
  const [initialShare, setInitialShare] = useState<DecodedShare | null>(
    null,
  );
  const [initialShareReady, setInitialShareReady] = useState(
    initialShareToken === null,
  );
  // scrollManualTop is defined further down; the share handlers above
  // it call through this ref.
  const scrollManualTopRef = useRef<() => void>(() => {});
  // 素ステータス＋食事・薬品設定（このブラウザに保存）
  const [profile, setProfile] = useState<ProfileDraft | null>(null);
  const [profileStatus, setProfileStatus] = useState("");
  const profileDirtyRef = useRef(false);

  const data = state.data;
  const profileDraft: ProfileDraft | null =
    profile ?? (data ? toProfileDraft(data.profile) : null);

  // Decode the share link the page was opened with, if any.
  useEffect(() => {
    if (initialShareToken === null) return;
    let cancelled = false;
    void decodeShareToken(initialShareToken).then((decoded) => {
      if (cancelled) return;
      if (decoded) {
        setInitialShare(decoded);
      } else {
        setShareLoaded(false);
        setShareNotice(
          "共有リンクを読み取れませんでした（リンクが途中で切れている可能性があります）。通常の画面を表示しています。",
        );
        clearShareHash();
      }
      setInitialShareReady(true);
    });
    return () => {
      cancelled = true;
    };
    // Runs once for the token captured at startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Start the manual tab from a blank new macro once data arrives,
  // without clobbering in-progress edits on refetch. The previously
  // selected macro is NOT reopened automatically (state model
  // decided 2026-12-22: a reload always starts fresh, so what is on
  // screen is never silently a restored editing state). A share link
  // takes precedence and opens as an unsaved new macro; saved data
  // and the stat profile are left untouched.
  useEffect(() => {
    if (!data || draft !== null || !initialShareReady) return;
    if (initialShare) {
      editRevisionRef.current += 1;
      setDirty(true);
      const sharedDraft = draftFromShare(
        initialShare.snapshot,
        toProfileDraft(data.profile),
      );
      setDraft(sharedDraft);
      setAutoCosmic(sharedDraft.cosmicSteadyHandAllowed);
      setShareNotice(shareLoadedNotice(initialShare, data.difficulties));
      setShareLoaded(true);
      setSaveStatus("共有リンクから読み込みました（未保存）");
      clearShareHash();
      return;
    }
    const initialDraft = blankDraft(data.profile);
    setDraft(initialDraft);
    setAutoCosmic(initialDraft.cosmicSteadyHandAllowed);
  }, [data, draft, initialShare, initialShareReady]);

  // Load the stat profile once; afterwards the local copy is the source
  // (refetches must not clobber in-progress edits).
  useEffect(() => {
    if (!data || profile !== null) return;
    setProfile(toProfileDraft(data.profile));
  }, [data, profile]);

  // --- Share links -------------------------------------------------
  // Opening a link (initial load above, or a hash change while the
  // page is already open) shows the snapshot in the manual tab as an
  // unsaved new macro. The hash is cleared once consumed so a reload
  // returns to the saved state instead of the shared snapshot.
  const dirtyRef = useRef(false);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  const applyShared = (decoded: DecodedShare) => {
    editRevisionRef.current += 1;
    setDirty(true);
    setConfirmDelete(false);
    setConfirmDiscard(null);
    setDraft(
      draftFromShare(
        decoded.snapshot,
        profileDraft ??
          (data ? toProfileDraft(data.profile) : null),
      ),
    );
    setShareNotice(
      shareLoadedNotice(decoded, data?.difficulties ?? []),
    );
    setShareLoaded(true);
    setSaveStatus("共有リンクから読み込みました（未保存）");
    setTab("manual");
    clearShareHash();
    scrollManualTopRef.current();
  };
  const applySharedRef = useRef(applyShared);
  applySharedRef.current = applyShared;

  useEffect(() => {
    const onHashChange = () => {
      const token = shareTokenFromHash(window.location.hash);
      if (token === null) return;
      void decodeShareToken(token).then((decoded) => {
        if (!decoded) {
          setShareLoaded(false);
          setShareNotice(
            "共有リンクを読み取れませんでした（リンクが途中で切れている可能性があります）。",
          );
          clearShareHash();
          return;
        }
        if (dirtyRef.current) {
          // Ask before discarding unsaved edits, like the other
          // load paths; the hash stays until the user decides.
          setConfirmDiscard({ kind: "share", decoded });
          setTab("manual");
          scrollManualTopRef.current();
          return;
        }
        applySharedRef.current(decoded);
      });
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Profile edits save on blur (StatsSection), after a short debounce
  // while typing, and when the page is left (pagehide /
  // visibilitychange / beforeunload), so a confirmed value is never
  // lost to a closed tab and a half-typed value is not the only copy.
  // The write itself is synchronous (localStorage), so flushing
  // during page teardown is safe.
  const profileRef = useRef<ProfileDraft | null>(null);
  useEffect(() => {
    profileRef.current = profileDraft;
  }, [profileDraft]);

  const flushProfileSave = useCallback(() => {
    const current = profileRef.current;
    if (!current || !profileDirtyRef.current) return;
    profileDirtyRef.current = false;
    api.saveStatProfile(fromProfileDraft(current)).then(
      () => setProfileStatus("設定を保存済み"),
      (e: unknown) => {
        profileDirtyRef.current = true;
        setProfileStatus(
          `設定の保存エラー: ${e instanceof Error ? e.message : String(e)}`,
        );
      },
    );
  }, []);

  // Autosave profile edits (debounced).
  useEffect(() => {
    if (!profile || !profileDirtyRef.current) return;
    setProfileStatus("設定を編集中…");
    const timer = setTimeout(flushProfileSave, 700);
    return () => clearTimeout(timer);
  }, [profile, flushProfileSave]);

  // Flush on page leave.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushProfileSave();
    };
    window.addEventListener("pagehide", flushProfileSave);
    window.addEventListener("beforeunload", flushProfileSave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushProfileSave);
      window.removeEventListener("beforeunload", flushProfileSave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flushProfileSave]);

  const updateProfile = (patch: Partial<ProfileDraft>) => {
    profileDirtyRef.current = true;
    setProfile((prev) => {
      const base = prev ?? (data ? toProfileDraft(data.profile) : null);
      return base ? { ...base, ...patch } : prev;
    });
  };

  const markDirty = () => {
    editRevisionRef.current += 1;
    setDirty(true);
    setSaveStatus("");
  };

  // Explicit save, like the recipe sets: overwrite=true writes back
  // to the loaded macro （上書き保存）; overwrite=false creates a new
  // macro （別名で新規保存 / 名前を付けて新規保存）, which then becomes
  // the loaded macro. The stat profile above keeps its autosave.
  const save = useMutation({
    mutationFn: (vars: {
      draft: Draft;
      overwrite: boolean;
      revision: number;
    }) =>
      api.saveMacro({
        id: vars.overwrite ? vars.draft.id : null,
        ...macroSaveValues(vars.draft),
      }),
    onMutate: (vars) => {
      setSaveStatus(
        vars.overwrite ? "マクロを上書き保存中…" : "マクロを新規保存中…",
      );
    },
    onSuccess: ({ id }, vars) => {
      const values = macroSaveValues(vars.draft);
      // Reflect the saved macro in the list right away instead of
      // waiting for the state refetch.
      queryClient.setQueryData<State>(["state"], (prev) =>
        prev
          ? {
              ...prev,
              macros: prev.macros.some((m) => m.id === id)
                ? prev.macros.map((m) =>
                    m.id === id
                      ? { id, ...values, updatedAt: new Date().toISOString() }
                      : m,
                  )
                : [
                    ...prev.macros,
                    { id, ...values, updatedAt: new Date().toISOString() },
                  ],
            }
          : prev,
      );
      const savedMessage = vars.overwrite
        ? "マクロを上書き保存しました"
        : "マクロを新規保存しました";
      if (editRevisionRef.current === vars.revision) {
        setDirty(false);
        setDraft((prev) =>
          prev ? { ...prev, id, name: values.name } : prev,
        );
        // A pending discard confirmation is moot once saved, except a
        // queued auto-build result still waiting to be loaded.
        setConfirmDiscard((prev) =>
          prev?.kind === "loadToManual" ? prev : null,
        );
        setSaveStatus(savedMessage);
      } else {
        // Edited while saving: those edits are not saved yet, and
        // the draft now belongs to the row just written.
        setDraft((prev) => (prev ? { ...prev, id } : prev));
        setSaveStatus(`${savedMessage}（その後の編集は未保存です）`);
      }
      void queryClient.invalidateQueries({ queryKey: ["state"] });
    },
    onError: (e) => setSaveStatus(`マクロの保存エラー: ${e.message}`),
  });

  const deleteMacro = useMutation({
    mutationFn: (vars: { id: number; revision: number }) =>
      api.deleteMacro({ id: vars.id }),
    onMutate: () => setSaveStatus("マクロを削除中…"),
    onSuccess: async (_data, vars) => {
      setConfirmDelete(false);
      const fresh = await api.getState({});
      queryClient.setQueryData(["state"], fresh);
      if (editRevisionRef.current !== vars.revision) {
        // Edited while deleting: keep the edits as an unsaved new
        // macro instead of discarding them.
        setDraft((prev) => (prev ? { ...prev, id: null } : prev));
        setDirty(true);
        setSaveStatus(
          "マクロを削除しました（編集中の内容は未保存の新規マクロとして残しています）",
        );
        return;
      }
      const next = fresh.macros[0];
      setDraft(next ? toDraft(next) : blankDraft(fresh.profile));
      setDirty(false);
      setConfirmDiscard(null);
      setSaveStatus("マクロを削除しました");
    },
    onError: (e) => setSaveStatus(`マクロの削除エラー: ${e.message}`),
  });

  const macroMutationPending = save.isPending || deleteMacro.isPending;

  const update = (patch: Partial<Draft>) => {
    markDirty();
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  // Editing a base stat also updates the saved profile, so the next
  // visit / new macro starts from the same stats. Opening an existing
  // macro does not touch the profile.
  const updateBaseStat = (
    patch: Partial<
      Pick<Draft, "cp" | "craftsmanship" | "control" | "classLevel">
    >,
  ) => {
    update(patch);
    const profilePatch: Partial<ProfileDraft> = {};
    if ("cp" in patch) profilePatch.baseCp = Math.trunc(patch.cp ?? 0);
    if ("craftsmanship" in patch)
      profilePatch.baseCraftsmanship = Math.trunc(patch.craftsmanship ?? 0);
    if ("control" in patch)
      profilePatch.baseControl = Math.trunc(patch.control ?? 0);
    if ("classLevel" in patch)
      profilePatch.classLevel = Math.min(
        100,
        Math.max(1, Math.trunc(patch.classLevel ?? 100) || 100),
      );
    if (Object.keys(profilePatch).length > 0) updateProfile(profilePatch);
  };

  // Toggling food/medicine applies to this macro (saved with it) and
  // becomes the default for new macros.
  const updateFoodOn = (on: boolean) => {
    update({ foodOn: on });
    updateProfile({ foodOn: on });
  };
  const updateMedicineOn = (on: boolean) => {
    update({ medicineOn: on });
    updateProfile({ medicineOn: on });
  };

  // Common settings edited from the auto-build tab (base stats, food /
  // medicine toggles) are shared with the manual
  // tab through the draft + profile, but do not by themselves dirty
  // the macro being edited: exploring in the auto tab must not mark
  // the saved macro as having unsaved changes. The new values show
  // in the manual tab and are saved with it on the next manual save
  // (base stats and food / medicine defaults are saved to the
  // profile right away, as usual).
  const syncDraft = (patch: Partial<Draft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };
  const autoUpdateBaseStat = (
    patch: Partial<
      Pick<Draft, "cp" | "craftsmanship" | "control" | "classLevel">
    >,
  ) => {
    syncDraft(patch);
    const profilePatch: Partial<ProfileDraft> = {};
    if ("cp" in patch) profilePatch.baseCp = Math.trunc(patch.cp ?? 0);
    if ("craftsmanship" in patch)
      profilePatch.baseCraftsmanship = Math.trunc(patch.craftsmanship ?? 0);
    if ("control" in patch)
      profilePatch.baseControl = Math.trunc(patch.control ?? 0);
    if ("classLevel" in patch)
      profilePatch.classLevel = Math.min(
        100,
        Math.max(1, Math.trunc(patch.classLevel ?? 100) || 100),
      );
    if (Object.keys(profilePatch).length > 0) updateProfile(profilePatch);
  };
  const autoUpdateFoodOn = (on: boolean) => {
    syncDraft({ foodOn: on });
    updateProfile({ foodOn: on });
  };
  const autoUpdateMedicineOn = (on: boolean) => {
    syncDraft({ medicineOn: on });
    updateProfile({ medicineOn: on });
  };
  const autoUpdateCosmic = (on: boolean) => {
    setAutoCosmic(on);
  };
  // Loading a recipe set restores its saved base stats and
  // food/medicine toggles into the common settings (and therefore
  // the saved profile), like opening the corresponding manual macro
  // conditions in the auto tab. Effect values stay common settings.
  const applySetStats = (values: {
    cp: number;
    craftsmanship: number;
    control: number;
    classLevel: number;
    foodOn: boolean;
    medicineOn: boolean;
  }) => {
    syncDraft(values);
    updateProfile({
      baseCp: values.cp,
      baseCraftsmanship: values.craftsmanship,
      baseControl: values.control,
      classLevel: values.classLevel,
      foodOn: values.foodOn,
      medicineOn: values.medicineOn,
    });
  };

  // Effect-value edits from the ステータス section: while a share-link
  // override is active they edit the override (this macro only), not
  // the saved profile; everything else goes to the profile as usual.
  const handleProfileChange = (
    patch: Partial<ProfileDraft>,
    fromAuto: boolean,
  ) => {
    const rest: Partial<ProfileDraft> = { ...patch };
    if (patch.food && draft?.foodEffect) {
      if (fromAuto) syncDraft({ foodEffect: patch.food });
      else update({ foodEffect: patch.food });
      delete rest.food;
    }
    if (patch.medicine && draft?.medicineEffect) {
      if (fromAuto) syncDraft({ medicineEffect: patch.medicine });
      else update({ medicineEffect: patch.medicine });
      delete rest.medicine;
    }
    if (Object.keys(rest).length > 0) updateProfile(rest);
  };

  const difficulty = useMemo(() => {
    const found = data?.difficulties.find(
      (d) => d.label === draft?.recipeLevel,
    );
    return found
      ? effectiveDifficulty(found, draft?.classLevel ?? 100)
      : found;
  }, [data, draft?.recipeLevel, draft?.classLevel]);

  // The auto tab calculates with the same working stats as the
  // manual tab (the draft's base stats, kept in sync with the
  // profile), so its difficulties are adjusted by the draft's
  // class level.
  const autoDifficulties = useMemo(
    () =>
      (data?.difficulties ?? []).map((d) =>
        effectiveDifficulty(d, draft?.classLevel ?? 100),
      ),
    [data, draft?.classLevel],
  );

  // Effective stats = base stats + food/medicine bonuses (when on).
  // All calculation (simulate / reverse / search) uses these.
  const baseStats: Stats = {
    cp: draft?.cp || 0,
    craftsmanship: draft?.craftsmanship || 0,
    control: draft?.control || 0,
  };
  // Food / medicine effect values: the share-link override when the
  // macro came from a link with different values, else the saved
  // profile. The profile itself is never rewritten by a link.
  const foodEffectDraft: EffectDraft | null =
    draft?.foodEffect ?? profileDraft?.food ?? null;
  const medicineEffectDraft: EffectDraft | null =
    draft?.medicineEffect ?? profileDraft?.medicine ?? null;
  const displayProfileDraft: ProfileDraft | null = profileDraft
    ? {
        ...profileDraft,
        food: foodEffectDraft ?? profileDraft.food,
        medicine: medicineEffectDraft ?? profileDraft.medicine,
      }
    : null;
  const foodBonus: Stats = foodEffectDraft
    ? effectBonuses(foodEffectDraft, baseStats)
    : { cp: 0, craftsmanship: 0, control: 0 };
  const medicineBonus: Stats = medicineEffectDraft
    ? effectBonuses(medicineEffectDraft, baseStats)
    : { cp: 0, craftsmanship: 0, control: 0 };
  const effStats: Stats = {
    cp:
      baseStats.cp +
      (draft?.foodOn ? foodBonus.cp : 0) +
      (draft?.medicineOn ? medicineBonus.cp : 0),
    craftsmanship:
      baseStats.craftsmanship +
      (draft?.foodOn ? foodBonus.craftsmanship : 0) +
      (draft?.medicineOn ? medicineBonus.craftsmanship : 0),
    control:
      baseStats.control +
      (draft?.foodOn ? foodBonus.control : 0) +
      (draft?.medicineOn ? medicineBonus.control : 0),
  };

  // Guide trial stats (see guideTrialStats above): bonuses and the
  // effective values the auto-build search uses while the guide runs.
  const trialBaseStats: Stats = {
    cp: guideTrialStats?.cp || 0,
    craftsmanship: guideTrialStats?.craftsmanship || 0,
    control: guideTrialStats?.control || 0,
  };
  const trialFoodBonus: Stats = profileDraft
    ? effectBonuses(profileDraft.food, trialBaseStats)
    : { cp: 0, craftsmanship: 0, control: 0 };
  const trialMedicineBonus: Stats = profileDraft
    ? effectBonuses(profileDraft.medicine, trialBaseStats)
    : { cp: 0, craftsmanship: 0, control: 0 };
  const trialEffStats: Stats = {
    cp:
      trialBaseStats.cp +
      (guideTrialStats?.foodOn ? trialFoodBonus.cp : 0) +
      (guideTrialStats?.medicineOn ? trialMedicineBonus.cp : 0),
    craftsmanship:
      trialBaseStats.craftsmanship +
      (guideTrialStats?.foodOn ? trialFoodBonus.craftsmanship : 0) +
      (guideTrialStats?.medicineOn ? trialMedicineBonus.craftsmanship : 0),
    control:
      trialBaseStats.control +
      (guideTrialStats?.foodOn ? trialFoodBonus.control : 0) +
      (guideTrialStats?.medicineOn ? trialMedicineBonus.control : 0),
  };

  const params = useMemo(
    () =>
      draft
        ? {
            cp: effStats.cp,
            craftsmanship: effStats.craftsmanship,
            control: effStats.control,
            durabilityMax: draft.durabilityMax || null,
            requiredProgress: draft.requiredProgress,
            requiredQuality: draft.requiredQuality,
            cosmicSteadyHandAllowed: draft.cosmicSteadyHandAllowed,
          }
        : null,
    // effStats is derived from draft + profileDraft each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft, effStats.cp, effStats.craftsmanship, effStats.control],
  );

  const sim = useMemo(() => {
    if (!data || !draft || !params) return null;
    return simulate(params, difficulty, data.skills, draft.steps);
  }, [data, draft, params, difficulty]);

  const completingStep = sim?.steps.find((s) => s.completedHere) ?? null;
  // Completion is judged before the durability cost, so the completing
  // action may take remaining durability to 0 or below without failing.
  const completedBelowZero =
    completingStep !== null &&
    completingStep.durabilityAfterCost !== null &&
    completingStep.durabilityAfterCost <= 0;

  // ---- Manual-tab guide (see manualGuideStep above) ----
  // The trial case is スーパーエーテル (Lv70): a real, short recipe
  // that the trial stats (CP 400 / 作業精度 4500 / 加工精度 4000, no
  // food or medicine) complete in 4 steps. The user adds only the
  // first skill （真価） by hand and watches the status bar react;
  // the guide then fills in the rest to show the finished state.
  // Verified against calc.ts (difficulty "70"):
  //   真価 alone: 品質 1818 / 3600, 使用CP 6 （残り 394), 残り耐久
  //     70 / 80, インナークワイエット 2 — CP・品質・耐久・バフの
  //     変化が全部見える。
  //   Full sequence: 工数 1656 / 1080, 品質 4120 / 3600, 使用CP
  //     85 / 400, 残り耐久 30 / 80, completing on step 4 with no
  //     warnings.
  // （確信 was the other first-step candidate, but at these stats
  // its 300% progress （工数 1506) completes the craft on the spot,
  // so it cannot open the guide.)
  const MANUAL_GUIDE_FIRST_SKILL = "真価";
  const MANUAL_GUIDE_SEQUENCE = [
    "真価",
    "下地加工",
    "精密作業",
    "模範作業",
  ];
  /** Step indices within manualGuideSteps below. */
  const MANUAL_GUIDE_ADD_STEP = 4;
  const MANUAL_GUIDE_AUTO_ADD_STEP = 5;
  const manualGuideActive = manualGuideStep !== null;
  const startManualGuide = () => {
    if (!draft) return;
    manualGuideSnapshotRef.current = {
      draft: JSON.parse(JSON.stringify(draft)) as Draft,
      dirty,
      profile: profileDraft
        ? (JSON.parse(JSON.stringify(profileDraft)) as ProfileDraft)
        : null,
      showPalette,
      saveStatus,
      shareNotice,
      shareLoaded,
    };
    setDraft({
      id: null,
      name: "お試しレシピ（スーパーエーテル）",
      recipeLevel: "70",
      cp: 400,
      craftsmanship: 4500,
      control: 4000,
      classLevel: 100,
      durabilityMax: 80,
      requiredProgress: 1080,
      requiredQuality: 3600,
      initialQuality: 0,
      cosmicSteadyHandAllowed: false,
      meisterAllowed: false,
      foodOn: false,
      medicineOn: false,
      steps: [],
      foodEffect: null,
      medicineEffect: null,
    });
    setDirty(false);
    setSaveStatus("");
    setConfirmDiscard(null);
    setConfirmDelete(false);
    setShareNotice("");
    setShareLoaded(false);
    setManualGuideStep(0);
  };
  const endManualGuide = () => {
    const snapshot = manualGuideSnapshotRef.current;
    manualGuideSnapshotRef.current = null;
    setManualGuideStep(null);
    if (!snapshot) return;
    setDraft(snapshot.draft);
    setDirty(snapshot.dirty);
    setSaveStatus(snapshot.saveStatus);
    setShowPalette(snapshot.showPalette);
    setShareNotice(snapshot.shareNotice);
    setShareLoaded(snapshot.shareLoaded);
    // Stat fields edited during the guide wrote through to the
    // profile (the usual manual-tab path); restore it too, so the
    // guide leaves no trace. The profile autosave persists the
    // restored values.
    if (snapshot.profile) updateProfile(snapshot.profile);
  };
  // The add-a-skill step is an action step: 次へ stays disabled
  // until the specified first skill （真価） heads the steps and the
  // totals have actually moved. The gate is the outcome, not the
  // exact keystrokes, so fixing a mistake with the row buttons is
  // fine.
  const manualGuideFirstAdded =
    manualGuideActive &&
    draft?.steps.find((s) => s !== "") === MANUAL_GUIDE_FIRST_SKILL &&
    sim !== null &&
    (sim.totalCp > 0 || sim.totalProgress > 0 || sim.totalQuality > 0);
  const manualGuideSteps: GuideStep[] = [
    {
      target: '[data-guide="manual-top"]',
      title: "手動構築について",
      body: (
        <>
          <p>
            手動構築は、スキルを1手ずつ自分で並べてマクロを作る画面です。上の欄で保存済みマクロの読み込みや新規作成ができます。
          </p>
          <p className="mt-1">
            このガイドでは短いレシピ（スーパーエーテル）を例に進めます。まずスキルを1手だけ自分で追加して状態の変化を確認し、残りの手順はガイドが自動で追加して完成形を示します。ガイド中は今の下書きの代わりにお試しの値が入りますが、ガイドが終わると元の下書きに戻ります。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="manual-stats"]',
      title: "ステータス",
      body: (
        <>
          <p>ゲーム内のステータス画面の値を入れる欄です（自動構築と共通）。</p>
          <p className="mt-1">
            ガイド中はお試しの値（400／4500／4000）が入っています。ガイドが終わると元の値に戻ります。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="manual-food-medicine"]',
      title: "食事・薬品",
      body: (
        <>
          <p>製作時に使う食事・薬品のオン／オフです。</p>
          <p className="mt-1">
            計算は実効ステータス（食事・薬品込み）で行います。お試しレシピは食事・薬品なしで完成する条件なので、ガイド中は両方オフです。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="manual-recipe"]',
      title: "レシピの数値",
      body: (
        <>
          <p>ゲーム内のレシピ画面の値を入れる欄です。</p>
          <p className="mt-1">
            ガイド中はお試しレシピ（スーパーエーテル：製作Lv「70」、耐久80・必要工数1080・最大品質3600）が入っています。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="manual-steps-status"]',
      title: "スキルを追加する",
      nextDisabled: !manualGuideFirstAdded,
      nextHint: manualGuideFirstAdded
        ? "真価が追加され、状態が変わりました。「次へ」で残りのスキルを自動で追加します。"
        : "「真価」を追加してください。追加すると「次へ」が押せます。",
      body: (
        <>
          <p>
            「スキル一覧から追加」で開く一覧から、「加工」の「真価」をクリックして、1手だけ追加してください。
          </p>
          <p className="mt-1">
            追加すると、手順の上にある「現在の状態」がその場で変わります。残りCPが394（使用6）になり、品質が1818に増え、残り耐久が70に減って、「バフ」にインナークワイエット2が付きます。
          </p>
          <p className="mt-1">
            残りのスキルは次のステップでガイドが自動で追加します。続く下地加工では品質がさらに1454増えて3272になり、インナークワイエットも4に増えます。スキルを1手入れるごとに状態がどう変わるかを確認するのが、手動構築の基本です。
          </p>
        </>
      ),
    },
    {
      target: '[data-guide="manual-steps-status"]',
      title: "残りのスキルを自動で追加",
      body: (
        <>
          <p>
            残りの3つのスキル（下地加工 → 精密作業 → 模範作業）をガイドが自動で追加しました。
          </p>
          <p className="mt-1">
            成功するマクロでは、「現在の状態」はこのような表示になります。工数1656／1080、品質4120／3600でどちらも必要値に届き、「製作成功」のバッジが付いています。使用CPは85、残り耐久は30です。バーはスクロールしても上に残るので、手順を編集しながらいつでも確認できます。
          </p>
        </>
      ),
    },
    {
      target: "#manual-macro-text",
      title: "マクロテキスト",
      body: (
        <>
          <p>
            組んだ手順はマクロテキストとして表示されます。ゲーム内のマクロの上限に合わせて15行までに分割されるので、「コピー」してゲーム内のマクロに貼り付けます。
          </p>
          <p className="mt-1">
            「マクロ分割SE」のスイッチをオンにすると、各マクロの終わりに効果音の行（/echo）が付き、切り替わりのタイミングが分かりやすくなります。
          </p>
        </>
      ),
    },
  ];
  // The add-a-skill step works in the palette, so the palette is
  // open on that step only (same pattern as the auto guide's
  // drawer): it closes again as soon as the guide moves off the
  // step, and the pre-guide state is restored when the guide ends
  // (snapshot).
  const manualGuideOnAddStep = manualGuideStep === MANUAL_GUIDE_ADD_STEP;
  useEffect(() => {
    if (manualGuideStep === null) return;
    setShowPalette(manualGuideOnAddStep);
  }, [manualGuideStep, manualGuideOnAddStep]);

  // On the auto-add step the guide itself completes the sequence:
  // whatever the steps look like when the step is entered (the one
  // hand-added skill, possibly with stray edits), they are set to
  // the verified sequence so the finished state on screen always
  // matches the values the step text cites. Re-entering the step
  // re-applies it, and the end-of-guide snapshot restore wipes the
  // added skills anyway.
  useEffect(() => {
    if (manualGuideStep !== MANUAL_GUIDE_AUTO_ADD_STEP) return;
    if (!draft) return;
    const current = draft.steps.filter((s) => s !== "");
    if (current.join("\n") === MANUAL_GUIDE_SEQUENCE.join("\n")) return;
    setDraft({ ...draft, steps: [...MANUAL_GUIDE_SEQUENCE] });
  }, [manualGuideStep, draft]);

  const reverse = useMemo(() => {
    if (!data || !draft || !params) return null;
    if (!draft.steps.some((s) => s !== "")) return null;
    return reverseRequirements(params, difficulty, data.skills, draft.steps, {
      // The manual tab has no 想定初期品質 field (2026-12-26): the
      // reverse calculation assumes 0, so 必要初期品質 reads as the
      // full amount HQ materials would have to cover.
      initialQuality: 0,
    });
  }, [data, draft, params, difficulty]);

  if (state.isPending) {
    return (
      <div className="min-h-screen bg-[var(--bg)] px-4 py-10 text-[var(--text)]">
        読み込み中…
      </div>
    );
  }
  if (state.error || !data) {
    return (
      <div className="min-h-screen bg-[var(--bg)] px-4 py-10 text-[var(--text)]">
        <p>読み込めませんでした。</p>
        <button type="button" className={btnCls} onClick={() => state.refetch()}>
          再試行
        </button>
      </div>
    );
  }

  const skillGroups = new Map<string, typeof data.skills>();
  for (const s of data.skills) {
    const list = skillGroups.get(s.category) ?? [];
    list.push(s);
    skillGroups.set(s.category, list);
  }
  const resultByIndex = new Map<number, StepResult>(
    (sim?.steps ?? []).map((s) => [s.index, s]),
  );
  // Buff state at the END of each step's turn — what the next step
  // starts with: the following step's buffsBefore, or the sim's
  // final buffs for the last step. Step rows show this end-of-turn
  // state as badges (2026-12-31, user).
  const endBuffsByIndex = new Map<number, BuffState>();
  if (sim) {
    sim.steps.forEach((s, k) => {
      endBuffsByIndex.set(
        s.index,
        sim.steps[k + 1]?.buffsBefore ?? sim.finalBuffs,
      );
    });
  }

  // The macro currently loaded in the editor, if any. The initial
  // blank state and the state after 「新規」 are an unsaved new macro:
  // there is no overwrite target yet, so only 名前を付けて新規保存 is
  // offered. Saving a new macro (or loading one) makes it the loaded
  // macro, and from then on 上書き保存 writes back to it.
  const loadedMacro =
    draft?.id != null ? data.macros.find((m) => m.id === draft.id) : undefined;

  const saveCurrentMacro = (overwrite: boolean) => {
    if (!draft) return;
    save.mutate({
      draft,
      overwrite,
      revision: editRevisionRef.current,
    });
  };

  const doSelectMacro = (macro: Macro) => {
    setShareNotice("");
    setShareLoaded(false);
    setSaveStatus("");
    setConfirmDelete(false);
    setConfirmDiscard(null);
    setDirty(false);
    setDraft(toDraft(macro));
  };

  const selectMacro = (id: number) => {
    const macro = data.macros.find((m) => m.id === id);
    if (!macro || macro.id === draft?.id) return;
    // Guard against losing unsaved edits.
    if (dirty) {
      setConfirmDiscard({ kind: "select", id: macro.id });
      return;
    }
    doSelectMacro(macro);
  };

  const doNewMacro = () => {
    setShareNotice("");
    setShareLoaded(false);
    setConfirmDelete(false);
    setConfirmDiscard(null);
    setSaveStatus("");
    setDirty(false);
    setDraft(
      blankDraft(profileDraft ? fromProfileDraft(profileDraft) : data.profile),
    );
  };

  const newMacro = (duplicate: boolean) => {
    if (duplicate) {
      if (!draft) return;
      // The copy carries the current edits (saved or not) as an
      // unsaved new macro; the loaded macro itself is untouched.
      editRevisionRef.current += 1;
      setDirty(true);
      setConfirmDelete(false);
      setConfirmDiscard(null);
      setSaveStatus("");
      setShareNotice("");
      setShareLoaded(false);
      setDraft({
        ...draft,
        id: null,
        name: draft.name ? `${draft.name} コピー`.slice(0, 80) : "",
        steps: [...draft.steps],
      });
      return;
    }
    if (dirty) {
      setConfirmDiscard({ kind: "new" });
      return;
    }
    doNewMacro();
  };

  const scrollManualTop = () => {
    requestAnimationFrame(() => {
      window.scrollTo({
        top: 0,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
          .matches
          ? "auto"
          : "smooth",
      });
    });
  };

  scrollManualTopRef.current = scrollManualTop;

  // Send an auto-build result to the manual tab as an unsaved new
  // macro for hand editing, carrying the recipe settings it was
  // searched with, including コスモステディハンド使用可 (the auto
  // tab's own value crosses over on this explicit transfer). Stats /
  // food / medicine are the current common settings.
  const doLoadToManual = (payload: LoadToManualPayload) => {
    if (!draft) return;
    setShareNotice("");
    setShareLoaded(false);
    editRevisionRef.current += 1;
    setDirty(true);
    setConfirmDelete(false);
    setConfirmDiscard(null);
    setSaveStatus("自動構築の結果を読み込みました（未保存）");
    setDraft({
      ...draft,
      id: null,
      name: payload.name.trim().slice(0, 80),
      recipeLevel: payload.recipe.recipeLevel,
      durabilityMax: payload.recipe.durabilityMax,
      requiredProgress: payload.recipe.requiredProgress,
      requiredQuality: payload.recipe.requiredQuality,
      initialQuality: payload.recipe.initialQuality,
      cosmicSteadyHandAllowed: payload.cosmicSteadyHandAllowed,
      meisterAllowed: false,
      steps: [...payload.steps],
    });
    setTab("manual");
    scrollManualTop();
  };

  const loadToManual = (payload: LoadToManualPayload) => {
    if (!draft) return;
    if (dirty || macroMutationPending) {
      // Ask before discarding unsaved edits (or wait out the save /
      // delete in flight) in the manual tab.
      setConfirmDiscard({ kind: "loadToManual", payload });
      setTab("manual");
      scrollManualTop();
      return;
    }
    doLoadToManual(payload);
  };

  const applyConfirmDiscard = () => {
    if (!confirmDiscard) return;
    if (confirmDiscard.kind === "new") {
      doNewMacro();
    } else if (confirmDiscard.kind === "select") {
      const macro = data.macros.find((m) => m.id === confirmDiscard.id);
      if (macro) doSelectMacro(macro);
      else setConfirmDiscard(null);
    } else if (confirmDiscard.kind === "share") {
      applyShared(confirmDiscard.decoded);
    } else {
      doLoadToManual(confirmDiscard.payload);
    }
  };

  const macroSplitSeOn = profileDraft?.macroSplitSeOn ?? false;
  // 軽量化オプション default on until the saved profile loads.
  const deepSearchOn = profileDraft?.deepSearchOn ?? true;
  const aggressiveEvalOn = profileDraft?.aggressiveEvalOn ?? true;
  const groupingStrategy = profileDraft?.groupingStrategy ?? "mid";
  const parallelBoostOn = profileDraft?.parallelBoostOn ?? false;
  const foodProposalOn = profileDraft?.foodProposalOn ?? false;
  const certifyOn = profileDraft?.certifyOn ?? false;
  const autoMaxSteps = profileDraft?.autoMaxSteps ?? 30;
  const sharedTailOverrunOn = profileDraft?.sharedTailOverrunOn ?? false;
  const sharedTailOverrunCount = profileDraft?.sharedTailOverrunCount ?? 2;
  const sharedMaxStepDiffOn = profileDraft?.sharedMaxStepDiffOn ?? false;
  const sharedMaxStepDiffCount = profileDraft?.sharedMaxStepDiffCount ?? 3;

  // Lodestone diary version of the presentation text, macro commands
  // included (same chunks as the macro text area, split SE reflected).
  const lodestoneLines =
    reverse && draft
      ? lodestoneTextLines(
          reverse,
          draft.name,
          buildMacroChunks(draft.steps, data.skills, macroSplitSeOn),
        )
      : [];

  // Craftsmanship reverse range: min～max allows 末尾はみ出し
  // (completing in the tail progress run, remaining lines whiff);
  // above max the item completes during the quality phase. exactMax
  // is the no-wasted-lines bound inside that range.
  const craftRev = reverse?.craftsmanship ?? null;
  const craftImpossible =
    craftRev !== null && craftRev.max !== null && craftRev.max < craftRev.min;
  const craftRangeLabel = craftRev
    ? `${craftRev.min}${
        craftRev.max !== null && !craftImpossible
          ? `～${craftRev.max}`
          : "以上"
      }`
    : "";
  // The per-stat sufficiency notes and the range note were
  // removed 2026-12-31 (user): the reverse-calculation list
  // shows the required values only.

  // In-page links from the share-loaded notice to sections near the
  // bottom of the manual tab （必要能力値（逆算） and the copy-paste
  // macro text). The sticky 現在の状態 card follows the scroll and
  // would cover the top of the target section (reported 2026-12-15),
  // so the scroll margin is set from the card's measured height at
  // jump time — it grows when the metrics wrap on narrow screens,
  // so a fixed margin would either hide the section on phones or
  // overshoot on desktop. The section also glows briefly so it is
  // easy to spot on arrival.
  const jumpToSection = (
    section: HTMLElement | null,
    setHighlighted: (highlighted: boolean) => void,
    highlightTimerRef: { current: number | null },
  ) => {
    if (!section) return;
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    // Restart the glow even on a repeat jump.
    setHighlighted(false);
    requestAnimationFrame(() => {
      const statusBar = document.getElementById("manual-status-bar");
      const cardHeight = statusBar?.getBoundingClientRect().height ?? 0;
      // The card sticks at top-2 (8px); leave another 8px of air.
      section.style.scrollMarginTop = `${cardHeight + 16}px`;
      section.scrollIntoView({
        block: "start",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
          .matches
          ? "auto"
          : "smooth",
      });
      setHighlighted(true);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlighted(false);
        highlightTimerRef.current = null;
      }, 2800);
    });
  };

  const jumpToReverse = () => {
    const details = reverseDetailsRef.current;
    if (!details) return;
    // Unfold the section first, then scroll it into view.
    details.open = true;
    jumpToSection(
      reverseSectionRef.current,
      setReverseHighlighted,
      reverseHighlightTimerRef,
    );
  };

  const jumpToMacroText = () => {
    jumpToSection(
      macroTextSectionRef.current,
      setMacroTextHighlighted,
      macroTextHighlightTimerRef,
    );
  };

  const copyPresentationText = async (
    lines: string[],
    textarea: HTMLTextAreaElement | null,
    setNotice: (notice: string) => void,
    copiedMessage: string,
  ) => {
    const result = await copyText(lines.join("\n"), textarea);
    setNotice(
      result === "copied"
        ? copiedMessage
        : "全選択しました。Ctrl+C（⌘+C）でコピーしてください",
    );
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] pt-3 text-[var(--text)] sm:pt-4">
      <main className="mx-auto max-w-5xl px-3 pb-16 sm:px-4 lg:max-w-[1240px]">
        {/* App frame (step 2.5, following the design sample): the
            whole tool — header, tab row, panes — sits inside one
            bordered surface. `relative` makes this frame the anchor
            for the detailed-settings drawer, which now opens at
            the frame's right edge instead of the browser window's.
            The gap above the frame is this root's padding, NOT a
            margin on the frame: a top margin here collapses
            through main / this div / #root (none has padding or a
            border to stop it) and the strip it leaves shows the
            body's white canvas instead of --bg. */}
        <div className="relative rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)]">
        <header className="flex items-end justify-between gap-2 px-4 pb-1 pt-4 sm:px-6">
          <h1 className="text-xl font-bold tracking-wide sm:text-2xl">
            FF14マクロ構築ツール
          </h1>
          {/* The logic doc is demoted out of the tab row (DESIGN.md
              §9.5): a tertiary link at the header's right end — visible
              but not a peer of the two build tabs. */}
          <button
            type="button"
            aria-pressed={tab === "logic"}
            onClick={() => setTab("logic")}
            className={`flex-none rounded-md px-2 py-1.5 text-sm text-[var(--accent)] hover:bg-[var(--surface-alt)] ${
              tab === "logic" ? "bg-[var(--surface-alt)] font-bold" : ""
            }`}
          >
            計算ロジック解説
          </button>
        </header>
        <nav
          aria-label="画面切り替え"
          className="mt-1 flex gap-1 border-b border-[var(--border-subtle)] px-2 sm:px-4"
        >
          {(
            [
              ["manual", "手動構築"],
              ["auto", "自動構築"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => {
                if (key === "auto") setVisitedAuto(true);
                setTab(key);
              }}
              className={`relative px-3 py-3 text-sm font-semibold sm:text-[15px] ${
                tab === key
                  ? "text-[var(--text)]"
                  : "text-[var(--dim)] hover:text-[var(--text)]"
              }`}
            >
              {label}
              {tab === key && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-3 bottom-[-1px] h-[3px] bg-[var(--accent)]"
                />
              )}
            </button>
          ))}
        </nav>

        <div>
          {tab === "logic" && (
            <div className="mx-auto max-w-4xl p-4 sm:p-6">
              <LogicDoc />
            </div>
          )}

          {draft && sim && (
            <div hidden={tab !== "manual"}>
              {/* Supporting pane (DESIGN.md §9.1): at lg the inputs
                  stay in the main (left) column and the macro text /
                  share / production plan / reverse calculation move
                  to a sticky side column. Below lg both wrappers are
                  plain blocks, so the current reading order is kept
                  exactly. */}
              <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,360px)] lg:items-start lg:gap-0">
                <div className="min-w-0 p-4 sm:p-6">
              {/* Guide start button, placed like the auto tab's
                  (inline at the tab top, accent-filled). */}
              <div className="float-right mb-2 ml-2">
                <button
                  type="button"
                  className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)] shadow-sm hover:bg-[var(--accent-hover)] active:bg-[var(--accent-active)] disabled:opacity-40"
                  disabled={
                    manualGuideActive ||
                    guideTrialStats !== null ||
                    macroMutationPending
                  }
                  onClick={startManualGuide}
                >
                  ガイド
                </button>
              </div>
              <div
                data-guide="manual-top"
                className="flex flex-wrap items-center gap-2"
              >
                <label
                  id="macro-select-label"
                  className="sr-only"
                  htmlFor="macro-select"
                >
                  保存済みマクロ
                </label>
                <Dropdown
                  id="macro-select"
                  ariaLabelledBy="macro-select-label"
                  className="min-w-0 flex-1 sm:max-w-xs"
                  disabled={macroMutationPending}
                  value={loadedMacro ? String(loadedMacro.id) : ""}
                  onChange={(v) => selectMacro(Number(v))}
                  options={[
                    ...(!loadedMacro
                      ? [{ value: "", label: "（未保存のマクロ）" }]
                      : []),
                    ...data.macros.map((m) => ({
                      value: String(m.id),
                      label: m.name,
                    })),
                  ]}
                />
                <button
                  type="button"
                  className={btnCls}
                  disabled={macroMutationPending}
                  onClick={() => newMacro(false)}
                >
                  新規
                </button>
                <button
                  type="button"
                  className={btnCls}
                  disabled={macroMutationPending}
                  onClick={() => newMacro(true)}
                >
                  複製
                </button>
                {loadedMacro &&
                  (confirmDelete ? (
                    <>
                      <span className="text-sm text-[var(--bad)]">
                        {deleteMacro.isPending
                          ? "マクロを削除中…"
                          : "マクロを削除しますか？"}
                      </span>
                      <button
                        type="button"
                        className={btnCls}
                        disabled={macroMutationPending}
                        onClick={() =>
                          deleteMacro.mutate({
                            id: loadedMacro.id,
                            revision: editRevisionRef.current,
                          })
                        }
                      >
                        {deleteMacro.isPending ? "削除中…" : "削除する"}
                      </button>
                      <button
                        type="button"
                        className={btnCls}
                        disabled={macroMutationPending}
                        onClick={() => setConfirmDelete(false)}
                      >
                        やめる
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className={btnCls}
                      disabled={macroMutationPending}
                      onClick={() => setConfirmDelete(true)}
                    >
                      削除
                    </button>
                  ))}
              </div>

              {confirmDiscard &&
                (dirty || confirmDiscard.kind === "loadToManual") && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-sm text-[var(--bad)]">
                      {dirty
                        ? confirmDiscard.kind === "new"
                          ? "未保存の変更があります。破棄して新規マクロにしますか？"
                          : confirmDiscard.kind === "select"
                            ? "未保存の変更があります。破棄して別のマクロを読み込みますか？"
                            : confirmDiscard.kind === "share"
                              ? "未保存の変更があります。破棄して共有リンクのマクロを読み込みますか？"
                              : "未保存の変更があります。破棄して自動構築の結果を読み込みますか？"
                        : "自動構築の結果を新規マクロとして読み込みますか？"}
                    </span>
                    <button
                      type="button"
                      className={btnCls}
                      disabled={macroMutationPending}
                      onClick={applyConfirmDiscard}
                    >
                      {confirmDiscard.kind === "new"
                        ? "破棄して新規マクロ"
                        : dirty
                          ? "破棄して読み込む"
                          : "読み込む"}
                    </button>
                    <button
                      type="button"
                      className={btnCls}
                      disabled={macroMutationPending}
                      onClick={() => {
                        if (confirmDiscard.kind === "share") clearShareHash();
                        setConfirmDiscard(null);
                      }}
                    >
                      やめる
                    </button>
                  </div>
                )}

              {shareNotice && (
                <div
                  role="status"
                  className="mt-2 rounded-md bg-[var(--buff-bg)] px-3 py-2 text-sm text-[var(--text)]"
                >
                  <p>{shareNotice}</p>
                  {shareLoaded && (
                    <>
                      <p className="mt-1">
                        <button
                          type="button"
                          className="min-h-0 font-bold text-[var(--accent)] underline underline-offset-2"
                          onClick={jumpToMacroText}
                        >
                          コピペ用のマクロテキスト
                        </button>
                        はページ下部にあります。
                      </p>
                      <p className="mt-1">
                        表示中の能力値・食事／薬品は共有した人の設定です。自分の能力値で使えるかは
                        <button
                          type="button"
                          className="mx-1 min-h-0 font-bold text-[var(--accent)] underline underline-offset-2"
                          onClick={jumpToReverse}
                        >
                          必要能力値（逆算）
                        </button>
                        で確認できます。
                      </p>
                    </>
                  )}
                </div>
              )}
              {(draft.foodEffect || draft.medicineEffect) && (
                <p className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-[var(--warn-bg)] px-3 py-2 text-sm text-[var(--text)]">
                  <span>
                    食事・薬品の効果量は共有リンクの値で表示・計算しています（自分の設定は変更されていません。マクロを保存しても効果量自体は保存されず、次回は自分の設定で計算します）。
                  </span>
                  <button
                    type="button"
                    className={smallBtnCls}
                    onClick={() =>
                      update({ foodEffect: null, medicineEffect: null })
                    }
                  >
                    自分の食事・薬品設定に戻す
                  </button>
                </p>
              )}

              <div className="mt-3">
                <label
                  htmlFor="macro-name"
                  className="mb-1 block text-xs text-[var(--dim)]"
                >
                  マクロ名
                </label>
                <input
                  id="macro-name"
                  {...FIELDS.saveMacro.name}
                  className={inputCls}
                  value={draft.name}
                  placeholder="例：新式用マクロ"
                  onChange={(e) => update({ name: e.target.value })}
                />
              </div>

              <div className="mt-2 flex flex-wrap gap-2">
                {loadedMacro ? (
                  <>
                    <button
                      type="button"
                      className={btnCls}
                      disabled={macroMutationPending}
                      onClick={() => saveCurrentMacro(true)}
                    >
                      {save.isPending && save.variables?.overwrite
                        ? "マクロを上書き保存中…"
                        : `マクロを上書き保存${dirty ? "（未保存の変更あり）" : ""}`}
                    </button>
                    <button
                      type="button"
                      className={btnCls}
                      disabled={macroMutationPending}
                      onClick={() => saveCurrentMacro(false)}
                    >
                      {save.isPending && !save.variables?.overwrite
                        ? "マクロを新規保存中…"
                        : "マクロを別名で新規保存"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className={btnCls}
                    disabled={macroMutationPending}
                    onClick={() => saveCurrentMacro(false)}
                  >
                    {save.isPending ? "マクロを新規保存中…" : "マクロに名前を付けて新規保存"}
                  </button>
                )}
                <span role="status" className="self-center text-xs text-[var(--dim)]">
                  {saveStatus}
                </span>
              </div>

              <div className="mt-8 space-y-8">
                <div className="border-t border-[var(--border-subtle)] pt-6">
                <StatsSection
                  idPrefix="manual"
                  cp={draft.cp}
                  craftsmanship={draft.craftsmanship}
                  control={draft.control}
                  classLevel={draft.classLevel}
                  foodOn={draft.foodOn}
                  medicineOn={draft.medicineOn}
                  profileDraft={displayProfileDraft}
                  foodBonus={foodBonus}
                  medicineBonus={medicineBonus}
                  effStats={effStats}
                  profileStatus={profileStatus}
                  onBaseStat={updateBaseStat}
                  onStatsBlur={flushProfileSave}
                  onFoodOn={updateFoodOn}
                  onMedicineOn={updateMedicineOn}
                  onProfileChange={(patch) => handleProfileChange(patch, false)}
                />
                </div>

                <section
                  aria-label="レシピ"
                  data-guide="manual-recipe"
                  className="border-t border-[var(--border-subtle)] pt-6"
                >
                  <h2 className="mb-2 text-base font-bold">レシピ</h2>
                  {/* Recipe figures on one row (2026-12-26, user
                      request): the fields are sized to their digit
                      counts, so a wrapping flex row keeps them
                      together on PC widths and only wraps when the
                      pane genuinely cannot fit them. */}
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="w-52 max-w-full shrink-0">
                      <label id="recipe-level-label" htmlFor="recipe-level" className="mb-1 block text-xs text-[var(--dim)]">
                        製作Lv
                      </label>
                      <Dropdown
                        id="recipe-level"
                        ariaLabelledBy="recipe-level-label"
                        fieldClassName="num px-2 py-1.5 text-base"
                        value={draft.recipeLevel}
                        onChange={(v) => update({ recipeLevel: v })}
                        options={[
                          { value: "", label: "（未選択）" },
                          ...(draft.recipeLevel !== "" &&
                          !data.difficulties.some((d) => d.label === draft.recipeLevel)
                            ? [{ value: draft.recipeLevel, label: draft.recipeLevel }]
                            : []),
                          ...data.difficulties.map((d) => ({
                            value: d.label,
                            label: DIFFICULTY_NOTES[d.label]
                              ? `${d.label}（${DIFFICULTY_NOTES[d.label]}）`
                              : d.label,
                          })),
                        ]}
                      />
                    </div>
                    <NumField
                      id="durability-max"
                      label="耐久"
                      value={draft.durabilityMax}
                      widthCls="w-28"
                      onChange={(v) => update({ durabilityMax: v })}
                    />
                    <NumField
                      id="required-progress"
                      label="必要工数（任意）"
                      value={draft.requiredProgress}
                      placeholder="未入力"
                      widthCls="w-28"
                      onChange={(v) => update({ requiredProgress: v })}
                    />
                    <NumField
                      id="required-quality"
                      label="最大品質（任意）"
                      value={draft.requiredQuality}
                      placeholder="未入力"
                      widthCls="w-28"
                      onChange={(v) => update({ requiredQuality: v })}
                    />
                    {/* No 想定初期品質 field on the manual tab
                        (2026-12-26, user decision): the needed
                        initial quality is already visible as the
                        必要初期品質 badge and in the reverse
                        calculation, so the manual simulation treats
                        initial quality as 0. The value stays in the
                        draft / saved macros / share snapshots
                        untouched — loading one keeps it, and
                        「手動構築レシピから追加」 still carries it
                        to the auto tab, where the field exists. */}
                  </div>
                  {draft.recipeLevel !== "" &&
                    !data.difficulties.some(
                      (d) => d.label === draft.recipeLevel,
                    ) && (
                      <p
                        role="status"
                        className="mt-1 text-xs font-bold text-[var(--warn)]"
                      >
                        製作Lv「{draft.recipeLevel}」は現在の製作Lv一覧にありません（共有リンク等で受け取った値）。アクション効率は表示されず、工数・品質は0として計算します。
                      </p>
                    )}
                  <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                    <h3 className="text-sm font-bold">使用できるスキル</h3>
                    <div className="mt-2">
                  <div className="flex items-start gap-2">
                    <input
                      id="meister-allowed"
                      type="checkbox"
                      className="mt-1"
                      checked={draft.meisterAllowed}
                      onChange={(e) =>
                        update({ meisterAllowed: e.target.checked })
                      }
                    />
                    <div className="text-sm">
                      <label htmlFor="meister-allowed" className="font-bold">
                        マイスター専用スキルを許可
                      </label>
                    </div>
                  </div>
                  <div className="mt-2 flex items-start gap-2">
                    <input
                      id="cosmic-steady-hand"
                      type="checkbox"
                      className="mt-1"
                      checked={draft.cosmicSteadyHandAllowed}
                      onChange={(e) =>
                        update({ cosmicSteadyHandAllowed: e.target.checked })
                      }
                    />
                    <div className="text-sm">
                      <label htmlFor="cosmic-steady-hand" className="font-bold">
                        コスモステディハンド使用可
                      </label>
                    </div>
                  </div>
                  {!draft.meisterAllowed &&
                    draft.steps.some((s) => MEISTER_SKILLS.has(s)) && (
                      <p
                        role="status"
                        className="mt-2 text-xs font-bold text-[var(--warn)]"
                      >
                        手順にマイスター専用スキルが含まれています
                      </p>
                    )}
                    </div>
                  </div>
                </section>

                <section
                  aria-label="実効ステータスとアクション効率"
                  className="rounded-[var(--radius-md)] bg-[var(--surface-alt)] p-4"
                >
                  <h2 className="mb-2 text-sm font-bold">実効ステータスとアクション効率</h2>
                  <div className="grid gap-2 text-sm sm:grid-cols-2">
                    <div className="num">
                      <strong>CP {effStats.cp}</strong>
                      {effStats.cp > baseStats.cp && (
                        <span className="text-[var(--dim)]">
                          （+{effStats.cp - baseStats.cp}）
                        </span>
                      )}
                      ／<strong>作業精度 {effStats.craftsmanship}</strong>
                      {effStats.craftsmanship > baseStats.craftsmanship && (
                        <span className="text-[var(--dim)]">
                          （+{effStats.craftsmanship - baseStats.craftsmanship}）
                        </span>
                      )}
                      ／<strong>加工精度 {effStats.control}</strong>
                      {effStats.control > baseStats.control && (
                        <span className="text-[var(--dim)]">
                          （+{effStats.control - baseStats.control}）
                        </span>
                      )}
                    </div>
                    <div className="num">
                      {difficulty ? (
                        <>
                          {/* Two lines, as in the in-game display. */}
                          <div>
                            <strong>
                              作業アクション効率：100 → 工数：{sim.progressUnit}進む
                            </strong>
                          </div>
                          <div>
                            <strong>
                              加工アクション効率：100 → 品質：{sim.qualityUnit}上昇
                            </strong>
                          </div>
                        </>
                      ) : (
                        <span className="text-[var(--dim)]">
                          製作Lvを選択するとアクション効率が表示されます
                        </span>
                      )}
                    </div>
                  </div>
                </section>
              </div>

              {/* Sticky status bar: the single place for the macro
                  totals, the required durability, the judgment
                  badges and the buff state after the last step (the
                  old summary above duplicated all of it). Sticky so
                  hand-adding skills from the palette or editing
                  steps updates the numbers in view; the reverse
                  calculation is folded at the very bottom. */}
              {/* Guide target wrapping the status bar and the steps
                  area together: the manual guide's skill steps
                  spotlight both at once, since adding a skill is
                  only meaningful together with the totals it moves.
                  The bar is the main column's last-but-one child and
                  the steps area is the last, so wrapping the two
                  does not change the bar's sticky range. */}
              <div data-guide="manual-steps-status">
              <ManualStatusBar
                sim={sim}
                stepCount={draft.steps.filter((s) => s !== "").length}
                requiredProgress={draft.requiredProgress}
                requiredQuality={draft.requiredQuality}
                durabilityMax={draft.durabilityMax}
                cpMax={effStats.cp}
                completedBelowZero={completedBelowZero}
                difficultyMissing={draft.recipeLevel === ""}
              />

              <div data-guide="manual-steps">
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold">
                  手順
                </h2>
                <button
                  type="button"
                  className={btnCls}
                  aria-expanded={showPalette}
                  onClick={() => setShowPalette((v) => !v)}
                >
                  {showPalette ? "スキル一覧を閉じる" : "スキル一覧から追加"}
                </button>
                <button
                  type="button"
                  className={btnCls}
                  onClick={() => update({ steps: [...draft.steps, ""] })}
                >
                  空行を追加
                </button>
              </div>

              {showPalette && (
                <div className="mt-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] p-3">
                  {[...skillGroups.entries()].map(([category, skills]) => (
                    <div key={category} className="mb-2 last:mb-0">
                      <div className="mb-1 text-xs font-bold text-[var(--dim)]">
                        {category}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {skills.map((s) => {
                          // コスモステディハンド stays visible but
                          // cannot be added while the recipe does not
                          // allow it (2026-12-26). Copies already in
                          // the steps are unaffected and still
                          // calculate.
                          const cosmicBlocked =
                            s.name === "コスモステディハンド" &&
                            !draft.cosmicSteadyHandAllowed;
                          // Meister skills likewise stay visible but
                          // cannot be added while not allowed (mirrors
                          // the auto-build tab's permission).
                          const meisterBlocked =
                            MEISTER_SKILLS.has(s.name) &&
                            !draft.meisterAllowed;
                          // While the manual guide waits for 「真価」
                          // on its add-a-skill step, that one button
                          // pulses so it can be found in the palette
                          // without hunting (user, 2026-12-29). The
                          // pulse stops as soon as it is added.
                          const guideTarget =
                            manualGuideOnAddStep &&
                            !manualGuideFirstAdded &&
                            s.name === "真価";
                          return (
                            <button
                              key={s.id}
                              type="button"
                              aria-label={`${s.name}を末尾に追加`}
                              disabled={cosmicBlocked || meisterBlocked}
                              data-guide-pulse={guideTarget || undefined}
                              className={`rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm hover:bg-[var(--surface-alt)] disabled:opacity-40 disabled:hover:bg-[var(--surface)] ${guideTarget ? "guide-pulse" : ""}`}
                              onClick={() => update({ steps: [...draft.steps, s.name] })}
                            >
                              {s.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <ol className="mt-2">
                {draft.steps.map((stepName, i) => {
                  const r = resultByIndex.get(i);
                  // Row figures show totals with only the changed
                  // parts as signed diffs (2026-12-31, user spec):
                  // no action efficiency, no cumulative consumption.
                  const endChips = r
                    ? buffChips(endBuffsByIndex.get(i) ?? sim.finalBuffs)
                    : [];
                  const durNet = r ? -r.durabilityCost + r.manipulationTick : 0;
                  const durDiff =
                    r &&
                    r.durabilityAfter !== null &&
                    r.durabilityBefore !== null
                      ? r.durabilityAfter - r.durabilityBefore
                      : null;
                  const signedDiff = (v: number) =>
                    v > 0 ? `+${fmt(v)}` : `-${fmt(-v)}`;
                  return (
                    <li
                      key={i}
                      className={`border-b border-[var(--border-subtle)] py-2 ${
                        r?.failed ? "bg-[var(--bad-bg)]" : ""
                      } ${r?.afterEnd ? "opacity-45" : ""}`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="num w-7 shrink-0 text-right text-sm text-[var(--dim)]">
                          {i + 1}
                        </span>
                        <label
                          id={`step-${i}-label`}
                          className="sr-only"
                          htmlFor={`step-${i}`}
                        >
                          {i + 1}手目のスキル
                        </label>
                        <Dropdown
                          id={`step-${i}`}
                          ariaLabelledBy={`step-${i}-label`}
                          className="min-w-0 flex-1 sm:max-w-56"
                          value={stepName}
                          onChange={(v) => {
                            const steps = [...draft.steps];
                            steps[i] = v;
                            update({ steps });
                          }}
                          options={[
                            { value: "", label: "（なし）" },
                            ...(stepName !== "" &&
                            !data.skills.some((s) => s.name === stepName)
                              ? [
                                  {
                                    value: stepName,
                                    label: `${stepName}（スキル一覧に無い）`,
                                  },
                                ]
                              : []),
                            ...[...skillGroups.entries()].map(
                              ([category, skills]) => ({
                                group: category,
                                options: skills.map((s) => ({
                                  value: s.name,
                                  label: s.name,
                                  // Same block as the palette:
                                  // コスモステディハンド is listed
                                  // but not selectable while the
                                  // recipe does not allow it.
                                  disabled:
                                    (s.name === "コスモステディハンド" &&
                                      !draft.cosmicSteadyHandAllowed) ||
                                    (MEISTER_SKILLS.has(s.name) &&
                                      !draft.meisterAllowed),
                                })),
                              }),
                            ),
                          ]}
                        />
                        <div className="flex shrink-0 gap-1">
                          <button
                            type="button"
                            aria-label={`${i + 1}手目を上へ移動`}
                            className={smallBtnCls}
                            disabled={i === 0}
                            onClick={() => {
                              const steps = [...draft.steps];
                              const [moved] = steps.splice(i, 1);
                              if (moved !== undefined) steps.splice(i - 1, 0, moved);
                              update({ steps });
                            }}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            aria-label={`${i + 1}手目を下へ移動`}
                            className={smallBtnCls}
                            disabled={i === draft.steps.length - 1}
                            onClick={() => {
                              const steps = [...draft.steps];
                              const [moved] = steps.splice(i, 1);
                              if (moved !== undefined) steps.splice(i + 1, 0, moved);
                              update({ steps });
                            }}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            aria-label={`${i + 1}手目の下に空行を挿入`}
                            className={smallBtnCls}
                            onClick={() => {
                              const steps = [...draft.steps];
                              steps.splice(i + 1, 0, "");
                              update({ steps });
                            }}
                          >
                            ＋
                          </button>
                          <button
                            type="button"
                            aria-label={`${i + 1}手目を削除`}
                            className={smallBtnCls}
                            onClick={() =>
                              update({ steps: draft.steps.filter((_, j) => j !== i) })
                            }
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                      {r && (
                        <>
                          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 pl-9 text-sm">
                            <span className="num">
                              <span className="text-[var(--dim)]">残りCP </span>
                              <strong className={r.cpRemaining < 0 ? "text-[var(--bad)]" : ""}>
                                {r.cpRemaining}
                              </strong>
                              {r.cpCost !== 0 && (
                                <span className="text-[var(--dim)]">
                                  {r.cpCost > 0
                                    ? `（-${r.cpCost}）`
                                    : `（+${-r.cpCost}）`}
                                </span>
                              )}
                            </span>
                            <span className="num">
                              <span className="text-[var(--dim)]">工数 </span>
                              <strong>{r.progressTotal}</strong>
                              {r.progressGain > 0 && (
                                <span className="text-[var(--dim)]">
                                  （+{r.progressGain}）
                                </span>
                              )}
                            </span>
                            <span className="num">
                              <span className="text-[var(--dim)]">品質 </span>
                              <strong>{r.qualityTotal}</strong>
                              {r.qualityGain > 0 && (
                                <span className="text-[var(--dim)]">
                                  （+{r.qualityGain}）
                                </span>
                              )}
                            </span>
                            <span className="num">
                              <span className="text-[var(--dim)]">耐久 </span>
                              {r.durabilityAfter === null ||
                              r.durabilityBefore === null ? (
                                durNet !== 0 ? (
                                  <span className="text-[var(--dim)]">
                                    （{signedDiff(durNet)}）
                                  </span>
                                ) : null
                              ) : (
                                <>
                                  <strong className={r.failed ? "text-[var(--bad)]" : ""}>
                                    {fmt(r.durabilityAfter)}
                                  </strong>
                                  {durDiff !== null && durDiff !== 0 && (
                                    <span className="text-[var(--dim)]">
                                      （{signedDiff(durDiff)}）
                                    </span>
                                  )}
                                </>
                              )}
                            </span>
                            {r.failed && (
                              <span className="font-bold text-[var(--bad)]">
                                消費直後に耐久0：製作失敗
                              </span>
                            )}
                            {r.completedHere && (
                              <span className="font-bold text-[var(--good)]">
                                必要工数到達
                                {r.durabilityAfterCost !== null &&
                                r.durabilityAfterCost <= 0
                                  ? "（耐久0以下でも完成のため失敗にならない）"
                                  : r.cumulativeAfterCost >
                                      sim.maxCumulativeConsumption
                                    ? "（この手の耐久消費は必要耐久値に含めない）"
                                    : ""}
                              </span>
                            )}
                            {r.groundworkHalved && (
                              <span className="rounded-full bg-[var(--warn-bg)] px-2 py-0.5 text-xs font-bold text-[var(--warn)]">
                                下地作業：残り耐久が耐久消費に満たないため効率半減
                              </span>
                            )}
                            {r.finalAppraisalCapped && (
                              <span className="font-bold text-[var(--buff)]">
                                最終確認で必要工数-1に制限
                              </span>
                            )}
                            {r.warnings.map((w) => (
                              <span
                                key={w}
                                className="rounded-full bg-[var(--warn-bg)] px-2 py-0.5 text-xs font-bold text-[var(--warn)]"
                              >
                                警告：{w}
                              </span>
                            ))}
                            {!r.known && (
                              <span className="font-bold text-[var(--warn)]">
                                スキル一覧に無いスキル（0として計算）
                              </span>
                            )}
                          </div>
                          {(r.innerAfter > 0 || endChips.length > 0) && (
                            <div className="mt-1 flex flex-wrap items-center gap-1 pl-9">
                              {r.innerAfter > 0 && (
                                <span
                                  title="インナークワイエットのスタック数"
                                  className="num rounded-full bg-[var(--buff-bg)] px-2 py-0.5 text-xs font-bold text-[var(--buff)]"
                                >
                                  インナークワイエット{r.innerAfter}
                                </span>
                              )}
                              {endChips.map((chip) => (
                                <span
                                  key={chip.label}
                                  title={chip.title}
                                  className="num rounded-full bg-[var(--buff-bg)] px-2 py-0.5 text-xs font-bold text-[var(--buff)]"
                                >
                                  {chip.label}
                                </span>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
              {draft.steps.length === 0 && (
                <p className="py-6 text-center text-[var(--dim)]">
                  手順がありません。
                </p>
              )}
              </div>
              </div>
                </div>
                {/* Side column: the wash background and the divider
                    live on this full-height outer column (stretched
                    to the grid row), while the sticky / internal-
                    scroll behaviour lives on the inner box. When the
                    sticky box alone carried the background, the wash
                    ended where its content ended and the frame's
                    white surface showed below it whenever the main
                    column was the taller one. */}
                <div className="min-w-0 border-t border-[var(--border-subtle)] bg-[var(--surface-alt)] lg:self-stretch lg:border-l lg:border-t-0">
                <div className="min-w-0 p-4 sm:p-6 lg:sticky lg:top-0 lg:max-h-[100dvh] lg:overflow-y-auto lg:px-4 lg:py-6 [&>*:first-child]:mt-0">

              <MacroTextSection
                idPrefix="manual"
                title="マクロテキスト"
                steps={draft.steps}
                skills={data.skills}
                splitSeOn={macroSplitSeOn}
                onSplitSeChange={(on) => updateProfile({ macroSplitSeOn: on })}
                emptyText="手順を追加すると表示されます。"
                sectionRef={macroTextSectionRef}
                highlighted={macroTextHighlighted}
              />
              {/* Share buttons sit right under the macro text, matching
                  the auto-build tab's copy area. */}
              <div className="mt-2">
                <ShareLinkButton
                  idPrefix="manual"
                  skills={data.skills}
                  difficulties={data.difficulties}
                  snapshot={
                    foodEffectDraft && medicineEffectDraft
                      ? snapshotFromDraft(
                          draft,
                          foodEffectDraft,
                          medicineEffectDraft,
                        )
                      : null
                  }
                />
              </div>

              {/* Reverse calculation: sharing-oriented ("what stats does
                  this recipe + macro need"), folded by default, above
                  the 製作計画 (order swapped 2027-01-02, user). Always
                  rendered (placeholder while there are no steps) so
                  adding the first step does not suddenly insert a big
                  block into the page. */}
              <section
                ref={reverseSectionRef}
                aria-label="必要能力値（逆算）"
                className={`mt-6${reverseHighlighted ? " jump-highlight" : ""}`}
              >
                <details ref={reverseDetailsRef}>
                  <summary className="cursor-pointer text-sm font-bold">
                    必要能力値（逆算）
                  </summary>
                  {reverse ? (
                    <>
                      <dl className="num mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                        <dt className="text-[var(--dim)]">CP</dt>
                        <dd>
                          <strong>{reverse.cpRequired}</strong>
                        </dd>
                        <dt className="text-[var(--dim)]">作業精度</dt>
                        <dd>
                          {reverse.craftsmanship ? (
                            <>
                              <strong>{craftRangeLabel}</strong>
                              <br />
                              <span className="text-xs text-[var(--dim)]">
                                （作業アクション効率：100 → 工数：{reverse.craftsmanship.unitAtMin}進む）
                              </span>
                            </>
                          ) : (
                            <span className="text-[var(--dim)]">
                              製作Lvと必要工数を入力すると逆算します
                            </span>
                          )}
                        </dd>
                        <dt className="text-[var(--dim)]">加工精度</dt>
                        <dd>
                          {reverse.control ? (
                            <>
                              <strong>{reverse.control.min}</strong>
                              <br />
                              <span className="text-xs text-[var(--dim)]">
                                （加工アクション効率：100 → 品質：{reverse.control.unitAtMin}上昇）
                              </span>
                            </>
                          ) : (
                            <span className="text-[var(--dim)]">
                              製作Lvと最大品質を入力すると逆算します
                            </span>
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
                      </dl>
                      <div className="mt-3">
                        <div className="mb-1 flex items-center gap-2">
                          <span className="text-sm font-bold">
                            Lodestone日記用テキスト
                          </span>
                          <button
                            type="button"
                            className={smallBtnCls}
                            aria-label="Lodestone日記用テキストをコピー"
                            onClick={() =>
                              void copyPresentationText(
                                lodestoneLines,
                                lodestoneTextareaRef.current,
                                setLodestoneCopyNotice,
                                "Lodestone日記用テキストをコピーしました",
                              )
                            }
                          >
                            コピー
                          </button>
                        </div>
                        <textarea
                          ref={lodestoneTextareaRef}
                          aria-label="Lodestone日記用テキスト"
                          onFocus={(e) => e.currentTarget.select()}
                          className="w-full rounded-[var(--radius-sm)] border-[1.5px] border-[var(--border-strong)] bg-[var(--surface)] p-3 font-mono text-[12.5px] leading-[1.7] text-[var(--text)]"
                          rows={lodestoneLines.join("\n").split("\n").length}
                          readOnly
                          value={lodestoneLines.join("\n")}
                        />
                        {lodestoneCopyNotice && (
                          <p role="status" className="mt-1 text-sm text-[var(--dim)]">
                            {lodestoneCopyNotice}
                          </p>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-[var(--dim)]">
                      手順を入れると必要能力値を逆算します。
                    </p>
                  )}
                </details>
              </section>

              <ProductionPlan steps={draft.steps} skills={data.skills} />

              {manualGuideStep !== null && (
                <GuideOverlay
                  steps={manualGuideSteps}
                  stepIndex={manualGuideStep}
                  onStepChange={setManualGuideStep}
                  onClose={endManualGuide}
                />
              )}
                </div>
                </div>
              </div>
            </div>
          )}

          {draft && visitedAuto && (
            <div hidden={tab !== "auto"}>
              <AutoBuild
                key={autoBuildKey}
                difficulties={autoDifficulties}
                skills={data.skills}
                stats={guideTrialStats ? trialEffStats : effStats}
                recipeSets={data.recipeSets}
                guideButton={(
<button
                  type="button"
                  className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)] shadow-sm hover:bg-[var(--accent-hover)] active:bg-[var(--accent-active)] disabled:opacity-40"
                  disabled={guideDisabled || manualGuideActive}
                  onClick={() => {
                    // Seed the trial stats before the guide starts so
                    // its first step already shows the round numbers.
                    handleGuideActiveChange(true);
                    guideStartRef.current?.();
                  }}
                >
                  ガイド
                </button>
                )}
                statsSection={(
              <StatsSection
                idPrefix="auto"
                commonNote={
                  guideTrialStats ? "（ガイド中はお試しの値です）" : ""
                }
                cp={guideTrialStats ? guideTrialStats.cp : draft.cp}
                craftsmanship={
                  guideTrialStats
                    ? guideTrialStats.craftsmanship
                    : draft.craftsmanship
                }
                control={
                  guideTrialStats ? guideTrialStats.control : draft.control
                }
                classLevel={
                  guideTrialStats
                    ? guideTrialStats.classLevel
                    : draft.classLevel
                }
                foodOn={guideTrialStats ? guideTrialStats.foodOn : draft.foodOn}
                medicineOn={
                  guideTrialStats ? guideTrialStats.medicineOn : draft.medicineOn
                }
                profileDraft={displayProfileDraft}
                foodBonus={guideTrialStats ? trialFoodBonus : foodBonus}
                medicineBonus={
                  guideTrialStats ? trialMedicineBonus : medicineBonus
                }
                effStats={guideTrialStats ? trialEffStats : effStats}
                showEffective
                profileStatus={profileStatus}
                onBaseStat={
                  guideTrialStats
                    ? (patch) => {
                        setGuideTrialStats((prev) =>
                          prev ? { ...prev, ...patch } : prev,
                        );
                        // Write the rewritten field through to the
                        // real stats (draft + profile autosave) so it
                        // survives the guide; untouched fields keep
                        // their real values underneath the override.
                        autoUpdateBaseStat(patch);
                      }
                    : autoUpdateBaseStat
                }
                onStatsBlur={flushProfileSave}
                onFoodOn={
                  guideTrialStats
                    ? (on) => {
                        setGuideTrialStats((prev) =>
                          prev ? { ...prev, foodOn: on } : prev,
                        );
                        autoUpdateFoodOn(on);
                      }
                    : autoUpdateFoodOn
                }
                onMedicineOn={
                  guideTrialStats
                    ? (on) => {
                        setGuideTrialStats((prev) =>
                          prev ? { ...prev, medicineOn: on } : prev,
                        );
                        autoUpdateMedicineOn(on);
                      }
                    : autoUpdateMedicineOn
                }
                onProfileChange={(patch) => handleProfileChange(patch, true)}
              />
                )}
                currentRecipe={{
                  name: draft.name,
                  recipeLevel: draft.recipeLevel,
                  durabilityMax: draft.durabilityMax,
                  requiredProgress: draft.requiredProgress,
                  requiredQuality: draft.requiredQuality,
                  initialQuality: draft.initialQuality,
                  cosmicSteadyHandAllowed: draft.cosmicSteadyHandAllowed,
                }}
                manualStepCount={draft.steps.filter((s) => s !== "").length}
                cosmic={autoCosmic}
                onCosmicChange={autoUpdateCosmic}
                baseStats={{
                  cp: draft.cp,
                  craftsmanship: draft.craftsmanship,
                  control: draft.control,
                  classLevel: draft.classLevel,
                }}
                foodOn={draft.foodOn}
                medicineOn={draft.medicineOn}
                onApplySetStats={applySetStats}
                splitSeOn={macroSplitSeOn}
                onSplitSeChange={(on) => updateProfile({ macroSplitSeOn: on })}
                deepSearchOn={deepSearchOn}
                onDeepSearchChange={(on) =>
                  updateProfile({ deepSearchOn: on })
                }
                aggressiveEvalOn={aggressiveEvalOn}
                onAggressiveEvalChange={(on) =>
                  updateProfile({ aggressiveEvalOn: on })
                }
                groupingStrategy={groupingStrategy}
                onGroupingStrategyChange={(strategy) =>
                  updateProfile({ groupingStrategy: strategy })
                }
                parallelBoostOn={parallelBoostOn}
                onParallelBoostChange={(on) =>
                  updateProfile({ parallelBoostOn: on })
                }
                foodProposalOn={foodProposalOn}
                onFoodProposalChange={(on) =>
                  updateProfile({ foodProposalOn: on })
                }
                certifyOn={certifyOn}
                onCertifyChange={(on) =>
                  updateProfile({ certifyOn: on })
                }
                maxSteps={autoMaxSteps}
                onMaxStepsChange={(count) =>
                  updateProfile({ autoMaxSteps: count })
                }
                tailOverrunOn={sharedTailOverrunOn}
                onTailOverrunOnChange={(on) =>
                  updateProfile({ sharedTailOverrunOn: on })
                }
                tailOverrunCount={sharedTailOverrunCount}
                onTailOverrunCountChange={(count) =>
                  updateProfile({ sharedTailOverrunCount: count })
                }
                maxStepDiffOn={sharedMaxStepDiffOn}
                onMaxStepDiffOnChange={(on) =>
                  updateProfile({ sharedMaxStepDiffOn: on })
                }
                maxStepDiffCount={sharedMaxStepDiffCount}
                onMaxStepDiffCountChange={(count) =>
                  updateProfile({ sharedMaxStepDiffCount: count })
                }
                onLoadToManual={loadToManual}
                shareBase={
                  foodEffectDraft && medicineEffectDraft
                    ? {
                        cp: draft.cp,
                        craftsmanship: draft.craftsmanship,
                        control: draft.control,
                        classLevel: draft.classLevel,
                        foodOn: draft.foodOn,
                        medicineOn: draft.medicineOn,
                        food: effectFromDraft(foodEffectDraft),
                        medicine: effectFromDraft(medicineEffectDraft),
                        cosmicSteadyHandAllowed: autoCosmic,
                      }
                    : null
                }
                onRegisterGuideStart={registerGuideStart}
                onGuideDisabledChange={setGuideDisabled}
                onGuideActiveChange={handleGuideActiveChange}
              />
            </div>
          )}
        </div>
        </div>

        <BackupSection
          data={data}
          onImported={() => {
            profileDirtyRef.current = false;
            setProfile(null);
            setDraft(null);
            setDirty(false);
            setConfirmDiscard(null);
            setConfirmDelete(false);
            setSaveStatus("");
            setAutoBuildKey((k) => k + 1);
            void queryClient.invalidateQueries({ queryKey: ["state"] });
          }}
        />

        <footer className="flex justify-center pb-2 pt-8">
          <img
            src={fcLogo}
            alt="フリーカンパニーロゴ"
            className="w-44 max-w-[60vw] opacity-80 dark:invert dark:opacity-60"
          />
        </footer>
      </main>
    </div>
  );
}

// Base stats + food/medicine settings, shown in both the manual and
// auto-build tabs with shared state (handlers differ: manual edits save
// with the macro, auto edits only sync). idPrefix keeps ids unique while
// both tabs stay mounted.
function StatsSection({
  idPrefix,
  commonNote,
  cp,
  craftsmanship,
  control,
  classLevel,
  foodOn,
  medicineOn,
  profileDraft,
  foodBonus,
  medicineBonus,
  effStats,
  showEffective = false,
  profileStatus,
  onBaseStat,
  onStatsBlur,
  onFoodOn,
  onMedicineOn,
  onProfileChange,
}: {
  idPrefix: string;
  commonNote?: string;
  cp: number | null;
  craftsmanship: number | null;
  control: number | null;
  classLevel: number;
  foodOn: boolean;
  medicineOn: boolean;
  profileDraft: ProfileDraft | null;
  foodBonus: Stats;
  medicineBonus: Stats;
  effStats: Stats;
  showEffective?: boolean;
  profileStatus: string;
  onBaseStat: (
    patch: Partial<
      Pick<Draft, "cp" | "craftsmanship" | "control" | "classLevel">
    >,
  ) => void;
  /** Leaving any field in the section saves the profile right away. */
  onStatsBlur: () => void;
  onFoodOn: (on: boolean) => void;
  onMedicineOn: (on: boolean) => void;
  onProfileChange: (patch: Partial<ProfileDraft>) => void;
}) {
  return (
    <section aria-label="ステータス" onBlur={onStatsBlur}>
      <h2 className="mb-2 text-base font-bold">
        ステータス
        {commonNote && (
          <span className="ml-1 text-xs font-normal text-[var(--dim)]">
            {commonNote}
          </span>
        )}
      </h2>
      {/* Guide step 1 spotlights only these three inputs; the
          food/medicine area below is step 2's own target. */}
      <div
        data-guide={`${idPrefix}-stats`}
        className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3"
      >
        <NumField
          id={`${idPrefix}-cp`}
          label="最大CP"
          value={cp}
          placeholder="例：600"
          field={FIELDS.saveMacro.cp}
          onChange={(v) => onBaseStat({ cp: v })}
        />
        <NumField
          id={`${idPrefix}-craftsmanship`}
          label="作業精度"
          value={craftsmanship}
          placeholder="例：5500"
          field={FIELDS.saveMacro.craftsmanship}
          onChange={(v) => onBaseStat({ craftsmanship: v })}
        />
        <NumField
          id={`${idPrefix}-control`}
          label="加工精度"
          value={control}
          placeholder="例：5000"
          field={FIELDS.saveMacro.control}
          onChange={(v) => onBaseStat({ control: v })}
        />
        <NumField
          id={`${idPrefix}-class-level`}
          label="クラスレベル"
          value={classLevel}
          placeholder="例：100"
          field={FIELDS.saveMacro.classLevel}
          onChange={(v) => onBaseStat({ classLevel: v ?? 100 })}
        />
      </div>
      {(cp === null || craftsmanship === null || control === null) && (
        <p role="status" className="mt-2 text-xs text-[var(--warn)]">
          最大CP・作業精度・加工精度を入力してください。
        </p>
      )}
      {profileDraft && (
        <>
          <div
            data-guide={`${idPrefix}-food-medicine`}
            className="mt-3 flex flex-wrap gap-x-6 gap-y-2"
          >
            <span className="flex items-start gap-2">
              <input
                id={`${idPrefix}-food-on`}
                type="checkbox"
                className="mt-1"
                checked={foodOn}
                onChange={(e) => onFoodOn(e.target.checked)}
              />
              <label htmlFor={`${idPrefix}-food-on`} className="text-sm">
                <span className="font-bold">
                  食事（{profileDraft.food.name || "名称未設定"}）
                </span>
                <span className="num block text-xs text-[var(--dim)]">
                  {bonusText(profileDraft.food, foodBonus)}
                </span>
              </label>
            </span>
            <span className="flex items-start gap-2">
              <input
                id={`${idPrefix}-medicine-on`}
                type="checkbox"
                className="mt-1"
                checked={medicineOn}
                onChange={(e) => onMedicineOn(e.target.checked)}
              />
              <label htmlFor={`${idPrefix}-medicine-on`} className="text-sm">
                <span className="font-bold">
                  薬品（{profileDraft.medicine.name || "名称未設定"}）
                </span>
                <span className="num block text-xs text-[var(--dim)]">
                  {bonusText(profileDraft.medicine, medicineBonus)}
                </span>
              </label>
            </span>
          </div>
          <details className="mt-3 rounded-[var(--radius-md)] bg-[var(--surface-alt)]">
            <summary className="cursor-pointer px-3 py-2 text-sm font-bold">
              食事・薬品のアイテム選択・効果量編集
            </summary>
            <div className="grid gap-4 px-3 pb-2 sm:grid-cols-2">
              <PresetPicker
                idPrefix={idPrefix}
                title="食事"
                presets={FOOD_PRESETS}
                effect={profileDraft.food}
                onPick={(food) => {
                  onProfileChange({ food });
                  onFoodOn(true);
                }}
              />
              <PresetPicker
                idPrefix={idPrefix}
                title="薬品"
                presets={MEDICINE_PRESETS}
                effect={profileDraft.medicine}
                onPick={(medicine) => {
                  onProfileChange({ medicine });
                  onMedicineOn(true);
                }}
              />
            </div>
            <div className="grid gap-4 px-3 pb-2 sm:grid-cols-2">
              <EffectEditor
                idPrefix={idPrefix}
                title="食事"
                kind="food"
                effect={profileDraft.food}
                onChange={(food) => onProfileChange({ food })}
              />
              <EffectEditor
                idPrefix={idPrefix}
                title="薬品"
                kind="medicine"
                effect={profileDraft.medicine}
                onChange={(medicine) => onProfileChange({ medicine })}
              />
            </div>
            <p className="px-3 pb-3 text-xs leading-relaxed text-[var(--dim)]">
              {profileStatus && (
                <span role="status" className="ml-2">
                  {profileStatus}
                </span>
              )}
            </p>
          </details>
          {showEffective && (
            <p className="num mt-3 text-sm">
              <span className="text-[var(--dim)]">実効ステータス：</span>
              <strong>CP {effStats.cp}</strong>
              {cp !== null && effStats.cp > cp && (
                <span className="text-[var(--dim)]">
                  （+{effStats.cp - cp}）
                </span>
              )}
              ／<strong>作業精度 {effStats.craftsmanship}</strong>
              {craftsmanship !== null &&
                effStats.craftsmanship > craftsmanship && (
                  <span className="text-[var(--dim)]">
                    （+{effStats.craftsmanship - craftsmanship}）
                  </span>
                )}
              ／<strong>加工精度 {effStats.control}</strong>
              {control !== null && effStats.control > control && (
                <span className="text-[var(--dim)]">
                  （+{effStats.control - control}）
                </span>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function NumField({
  id,
  label,
  value,
  placeholder,
  field,
  widthCls,
  onChange,
}: {
  id: string;
  label: string;
  value: number | null;
  placeholder?: string;
  field?: Record<string, string | number | boolean | undefined>;
  /** Replaces inputCls's w-full when the field's digit count wants a
   *  narrower box than its grid cell (recipe figures, 2026-12-25). */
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

function presetToDraft(preset: EffectPreset): EffectDraft {
  return {
    name: preset.name,
    cpPercent: preset.cp?.percent ?? 0,
    cpCap: preset.cp?.cap ?? 0,
    craftsmanshipPercent: preset.craftsmanship?.percent ?? 0,
    craftsmanshipCap: preset.craftsmanship?.cap ?? 0,
    controlPercent: preset.control?.percent ?? 0,
    controlCap: preset.control?.cap ?? 0,
  };
}

function presetEffectText(preset: EffectPreset): string {
  const parts: string[] = [];
  if (preset.cp) parts.push(`CP +${preset.cp.percent}% (上限${preset.cp.cap})`);
  if (preset.craftsmanship)
    parts.push(
      `作業精度 +${preset.craftsmanship.percent}% (上限${preset.craftsmanship.cap})`,
    );
  if (preset.control)
    parts.push(`加工精度 +${preset.control.percent}% (上限${preset.control.cap})`);
  return parts.join("／");
}

/** Radio list of HQ presets inside the folded 食事・薬品 area; picking
 *  one fills the effect editor below and turns the item on. Badges
 *  mark the raised stats, highlighted at the highest cap (and for
 *  最新). A hand-edited effect matches no
 *  preset and shows as カスタム. */
function PresetPicker({
  idPrefix,
  title,
  presets,
  effect,
  onPick,
}: {
  idPrefix: string;
  title: string;
  presets: EffectPreset[];
  effect: EffectDraft;
  onPick: (e: EffectDraft) => void;
}) {
  const matched = presets.findIndex((preset) => {
    const d = presetToDraft(preset);
    return (
      effect.name === d.name &&
      (effect.cpPercent ?? 0) === d.cpPercent &&
      (effect.cpCap ?? 0) === d.cpCap &&
      (effect.craftsmanshipPercent ?? 0) === d.craftsmanshipPercent &&
      (effect.craftsmanshipCap ?? 0) === d.craftsmanshipCap &&
      (effect.controlPercent ?? 0) === d.controlPercent &&
      (effect.controlCap ?? 0) === d.controlCap
    );
  });
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-bold">{title}のアイテム</legend>
      <ul className="space-y-1">
        {presets.map((preset, i) => (
          <li key={preset.name}>
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input
                type="radio"
                name={`${idPrefix}-${title}-preset`}
                className="mt-1"
                checked={matched === i}
                onChange={() => onPick(presetToDraft(preset))}
              />
              <span>
                <span className="font-bold">{preset.name}</span>
                {preset.badges.map((badge) => (
                  <span
                    key={badge.label}
                    className={
                      badge.highlight
                        ? "ml-1 rounded-full border border-[var(--accent)] bg-[var(--accent)] px-1.5 py-px align-middle text-[10px] font-bold text-[var(--on-accent)]"
                        : "ml-1 rounded-full border border-[var(--border)] bg-[var(--surface-alt)] px-1.5 py-px align-middle text-[10px] text-[var(--dim)]"
                    }
                  >
                    {badge.label}
                  </span>
                ))}
                <span className="num block text-xs text-[var(--dim)]">
                  （{presetEffectText(preset)}）
                </span>
              </span>
            </label>
          </li>
        ))}
        {matched === -1 && (
          <li className="flex items-start gap-2 text-sm text-[var(--dim)]">
            <input type="radio" className="mt-1" checked readOnly />
            <span>カスタム（下の効果量で手動設定中）</span>
          </li>
        )}
      </ul>
    </fieldset>
  );
}

function EffectEditor({
  idPrefix,
  title,
  kind,
  effect,
  onChange,
}: {
  idPrefix: string;
  title: string;
  kind: "food" | "medicine";
  effect: EffectDraft;
  onChange: (e: EffectDraft) => void;
}) {
  const fields =
    kind === "food"
      ? FIELDS.saveStatProfile.food
      : FIELDS.saveStatProfile.medicine;
  const rows: {
    label: string;
    percentKey: "cpPercent" | "craftsmanshipPercent" | "controlPercent";
    capKey: "cpCap" | "craftsmanshipCap" | "controlCap";
  }[] = [
    { label: "CP", percentKey: "cpPercent", capKey: "cpCap" },
    { label: "作業精度", percentKey: "craftsmanshipPercent", capKey: "craftsmanshipCap" },
    { label: "加工精度", percentKey: "controlPercent", capKey: "controlCap" },
  ];
  const parse = (raw: string): number | null => (raw === "" ? null : Number(raw));
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-bold">{title}</legend>
      <label
        htmlFor={`${idPrefix}-${title}-name`}
        className="mb-1 block text-xs text-[var(--dim)]"
      >
        {title}の名称
      </label>
      {kind === "food" ? (
        <input
          id={`${idPrefix}-${title}-name`}
          {...FIELDS.saveStatProfile.food.name}
          className={inputCls}
          value={effect.name}
          placeholder={`${title}の名称`}
          onChange={(e) => onChange({ ...effect, name: e.target.value })}
        />
      ) : (
        <input
          id={`${idPrefix}-${title}-name`}
          {...FIELDS.saveStatProfile.medicine.name}
          className={inputCls}
          value={effect.name}
          placeholder={`${title}の名称`}
          onChange={(e) => onChange({ ...effect, name: e.target.value })}
        />
      )}
      <div className="mt-2 grid grid-cols-[5rem_1fr_1fr] items-center gap-2 text-xs text-[var(--dim)]">
        <span aria-hidden="true" />
        <span>％</span>
        <span>上限</span>
        {rows.map((row) => (
          <Fragment key={row.percentKey}>
            <span className="text-sm text-[var(--text)]">
              {row.label}
            </span>
            <input
              aria-label={`${title} ${row.label} ％`}
              type="number"
              inputMode="decimal"
              {...fields[row.percentKey]}
              step="any"
              className={inputCls}
              value={effect[row.percentKey] ?? ""}
              onChange={(e) =>
                onChange({ ...effect, [row.percentKey]: parse(e.target.value) })
              }
            />
            <input
              aria-label={`${title} ${row.label} 上限`}
              type="number"
              inputMode="numeric"
              {...fields[row.capKey]}
              className={inputCls}
              value={effect[row.capKey] ?? ""}
              onChange={(e) =>
                onChange({ ...effect, [row.capKey]: parse(e.target.value) })
              }
            />
          </Fragment>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Game-screen-style status bar for hand-building, and the single
 * summary of the macro: remaining CP / progress / quality /
 * remaining durability as bars, the judgment badges (durability
 * sufficiency, completion step, warnings, …) that used to sit in a
 * separate summary section above, and the buff state after the
 * last step. Sticky at the top of the viewport while the palette
 * and the step list scroll underneath, so adding a skill updates
 * the numbers in place instead of requiring a scroll back up past
 * the reverse calculation. (Required durability is not a metric
 * here — user decision 2026-12-26; it remains in the reverse
 * calculation and in the badges' wording.)
 */
function ManualStatusBar({
  sim,
  stepCount,
  requiredProgress,
  requiredQuality,
  durabilityMax,
  cpMax,
  completedBelowZero,
  difficultyMissing,
}: {
  sim: SimResult;
  stepCount: number;
  requiredProgress: number | null;
  requiredQuality: number | null;
  durabilityMax: number | null;
  cpMax: number;
  completedBelowZero: boolean;
  difficultyMissing: boolean;
}) {
  const progressGoal =
    requiredProgress !== null && requiredProgress > 0 ? requiredProgress : null;
  const qualityGoal =
    requiredQuality !== null && requiredQuality > 0 ? requiredQuality : null;
  // Quality is the gain alone: the manual tab has no initial-quality
  // input (2026-12-26), and the shortfall against the goal is shown
  // as the 必要初期品質 badge below.
  const qualityNow = sim.totalQuality;
  const durabilityGoal =
    durabilityMax !== null && durabilityMax > 0 ? durabilityMax : null;
  const lastStep = sim.steps[sim.steps.length - 1];
  const cumulative = lastStep?.cumulativeAfter ?? 0;
  const finalChips = buffChips(sim.finalBuffs);

  // Judgment badges (2026-12-27, user spec): short badges, one axis
  // at a time in the order progress / quality / CP / durability, then
  // the macro warnings. Shortfalls render as negative numbers (the
  // values used below are already negative). An axis still at zero
  // shows no badge — it reads as "not started yet", and the gauges
  // above carry the numbers. Un-entered fields likewise show no
  // badge (their gauges say 未入力); the one exception is the
  // difficulty, whose absence zeroes every gain, so it gets a badge.
  const badges: { text: string; cls: string }[] = [];
  if (difficultyMissing) {
    badges.push({
      text: "製作Lv未入力",
      cls: "bg-[var(--warn-bg)] text-[var(--warn)]",
    });
  }
  if (sim.completeStep !== null) {
    badges.push({
      text: "製作成功",
      cls: "bg-[var(--buff-bg)] text-[var(--good)]",
    });
    if (sim.completeStep < stepCount) {
      badges.push({
        text: `途中完成: ${sim.completeStep}手目`,
        cls: "bg-[var(--warn-bg)] text-[var(--warn)]",
      });
    }
  } else if (
    progressGoal !== null &&
    stepCount > 0 &&
    sim.totalProgress > 0 &&
    // Genuine shortfall only: after a durability failure the raw
    // totals keep counting the (unexecuted) later steps and can pass
    // the goal while completeStep stays null — that case must not
    // render a positive "shortfall".
    sim.totalProgress < progressGoal
  ) {
    badges.push({
      text: `工数不足: ${sim.totalProgress - progressGoal}`,
      cls: "bg-[var(--bad-bg)] text-[var(--bad)]",
    });
  }
  if (qualityGoal !== null && sim.totalQuality >= qualityGoal) {
    badges.push({
      text: "HQ100%",
      cls: "bg-[var(--buff-bg)] text-[var(--good)]",
    });
  } else if (
    qualityGoal !== null &&
    sim.totalQuality > 0 &&
    sim.totalQuality < qualityGoal
  ) {
    badges.push({
      text: `必要初期品質: ${qualityGoal - sim.totalQuality}`,
      cls: "bg-[var(--warn-bg)] text-[var(--warn)]",
    });
  }
  if (sim.cpRemaining < 0) {
    badges.push({
      // The cumulative overage (user, 2026-12-27), not the amount
      // missing at the step where CP first ran out.
      text: `CP不足: ${sim.cpRemaining}`,
      cls: "bg-[var(--bad-bg)] text-[var(--bad)]",
    });
  }
  if (sim.failStep !== null) {
    badges.push({
      text: `耐久不足: ${sim.failStep}手目`,
      cls: "bg-[var(--bad-bg)] text-[var(--bad)]",
    });
  }
  for (const w of sim.warnings) {
    badges.push({ text: w, cls: "bg-[var(--warn-bg)] text-[var(--warn)]" });
  }

  // The id is read by jumpToReverse, which offsets its scroll by
  // this card's measured height so the card does not cover the
  // 必要能力値（逆算） section it jumps to.
  return (
    <section
      id="manual-status-bar"
      aria-label="現在の状態（合計・判定・バフ）"
      className="sticky top-2 z-30 mt-3 rounded-[var(--radius-md)] bg-[var(--surface)] p-2 shadow-md sm:mt-4 sm:p-2.5"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="text-[13px] font-bold leading-tight sm:text-sm sm:leading-5">
          現在の状態
          <span className="num ml-2 font-normal text-[var(--dim)]">
            {stepCount}手
          </span>
        </span>
      </div>
      <div className="mt-1 grid grid-cols-2 gap-x-2.5 gap-y-1.5 sm:mt-1.5 sm:gap-x-3 sm:gap-y-2 sm:grid-cols-4">
        <StatusMetric
          label="残りCP"
          value={cpMax > 0 ? `${sim.cpRemaining} / ${cpMax}` : String(sim.cpRemaining)}
          sub={
            cpMax > 0
              ? `使用${sim.totalCp}`
              : "最大CP未入力"
          }
          percent={cpMax > 0 ? (sim.cpRemaining / cpMax) * 100 : null}
          tone={sim.cpRemaining < 0 ? "bad" : "accent"}
          barBackground={CP_BAR_GRADIENT}
        />
        <StatusMetric
          label="工数"
          value={
            progressGoal !== null
              ? `${sim.totalProgress} / ${progressGoal}`
              : String(sim.totalProgress)
          }
          sub={
            progressGoal === null
              ? "必要工数未入力"
              : sim.totalProgress >= progressGoal
                ? "必要工数に到達"
                : `あと${progressGoal - sim.totalProgress}`
          }
          percent={
            progressGoal !== null
              ? (sim.totalProgress / progressGoal) * 100
              : null
          }
          tone={
            progressGoal !== null && sim.totalProgress >= progressGoal
              ? "good"
              : "accent"
          }
          barBackground={PROGRESS_BAR_GRADIENT}
        />
        <StatusMetric
          label="品質"
          value={
            qualityGoal !== null
              ? `${qualityNow} / ${qualityGoal}`
              : String(qualityNow)
          }
          sub={
            qualityGoal === null
              ? "最大品質未入力"
              : qualityNow >= qualityGoal
                ? "最大品質に到達"
                : `あと${qualityGoal - qualityNow}`
          }
          percent={
            qualityGoal !== null ? (qualityNow / qualityGoal) * 100 : null
          }
          tone={
            qualityGoal !== null && qualityNow >= qualityGoal ? "good" : "buff"
          }
          barBackground={QUALITY_BAR_GRADIENT}
        />
        <StatusMetric
          label="残り耐久"
          value={
            sim.finalDurability === null
              ? "—"
              : completedBelowZero && sim.finalDurability <= 0
                ? "完成"
                : durabilityGoal !== null
                  ? `${fmt(sim.finalDurability)} / ${durabilityGoal}`
                  : fmt(sim.finalDurability)
          }
          sub={
            // The plain 「初期X」 note was removed 2026-12-27 (user):
            // the value above already shows 「残り / 初期」. The other
            // branches stay — they carry information the value lacks.
            durabilityGoal === null
              ? `耐久未入力・累計消費${fmt(cumulative)}`
              : sim.failStep !== null
                ? `耐久${durabilityGoal}では不足`
                : completedBelowZero
                  ? `耐久${durabilityGoal}・0以下でも完成`
                  : ""
          }
          percent={
            durabilityGoal !== null && sim.finalDurability !== null
              ? (sim.finalDurability / durabilityGoal) * 100
              : null
          }
          barBackground={
            sim.finalDurability === null
              ? undefined
              : sim.finalDurability >= 21
                ? DURABILITY_BAR_HIGH
                : sim.finalDurability > 10
                  ? DURABILITY_BAR_MID
                  : DURABILITY_BAR_LOW
          }
          tone={
            sim.failStep !== null
              ? "bad"
              : sim.finalDurability !== null && sim.finalDurability <= 10
                ? "warn"
                : "good"
          }
        />
      </div>
      {badges.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1 sm:mt-2 sm:gap-1.5">
          {badges.map((badge) => (
            <span
              key={badge.text}
              className={`num rounded-full px-2 py-px text-[11px] font-bold leading-tight sm:px-2.5 sm:py-0.5 sm:text-xs sm:leading-4 ${badge.cls}`}
            >
              {badge.text}
            </span>
          ))}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1.5 sm:mt-2 sm:gap-1.5 sm:pt-2">
        <span className="text-[11px] font-bold leading-tight text-[var(--dim)] sm:text-xs sm:leading-4">
          バフ
        </span>
        {sim.finalInner > 0 && (
          <span
            title="インナークワイエットのスタック数"
            className="num rounded-full bg-[var(--buff-bg)] px-1.5 py-px text-[11px] font-bold leading-tight text-[var(--buff)] sm:px-2 sm:py-0.5 sm:text-xs sm:leading-4"
          >
            インナークワイエット{sim.finalInner}
          </span>
        )}
        {finalChips.map((chip) => (
          <span
            key={chip.label}
            title={chip.title}
            className="num rounded-full bg-[var(--buff-bg)] px-1.5 py-px text-[11px] font-bold leading-tight text-[var(--buff)] sm:px-2 sm:py-0.5 sm:text-xs sm:leading-4"
          >
            {chip.label}
          </span>
        ))}
        {finalChips.length === 0 && sim.finalInner === 0 && (
          <span className="text-[11px] leading-tight text-[var(--dim)] sm:text-xs sm:leading-4">バフなし</span>
        )}
      </div>
    </section>
  );
}

/* In-game gauge colors for the status bar (DESIGN.md §5 exception,
   decided 2026-12-25 from the user's screenshots; assignment
   corrected the same day — the threshold colors belong to remaining
   durability, not CP): CP wears the game's purple gradient, remaining
   durability switches by absolute amount, and progress/quality wear
   a gradient too. Every gradient is painted on the fill element
   itself, so the full start→end sweep always completes inside the
   current fill length, however short — exactly how the game draws
   them. Fixed game-referential values, deliberately not theme
   tokens. The sweep direction of the CP and progress gradients was
   reversed later the same day on the user's real-device check
   (deep color at the left edge, light color at the right). */
const CP_BAR_GRADIENT = "linear-gradient(90deg, #9333ea, #d8b4fe)";
const DURABILITY_BAR_HIGH = "#38bdf8";
const DURABILITY_BAR_MID = "#eab308";
const DURABILITY_BAR_LOW = "#ef4444";
const PROGRESS_BAR_GRADIENT = "linear-gradient(90deg, #22c55e, #a3d635)";
const QUALITY_BAR_GRADIENT = "linear-gradient(90deg, #1e88e5, #4dd0e1)";

function StatusMetric({
  label,
  value,
  sub,
  percent,
  tone,
  barBackground,
}: {
  label: string;
  value: string;
  sub: string;
  /** Bar fill; null = goal not entered, bar stays empty. */
  percent?: number | null;
  tone: "accent" | "good" | "warn" | "bad" | "buff";
  /** CSS background for the fill, overriding the tone color (the
   *  in-game gauges above). */
  barBackground?: string;
}) {
  const barColor =
    tone === "good"
      ? "var(--good)"
      : tone === "warn"
        ? "var(--warn)"
        : tone === "bad"
          ? "var(--bad)"
          : tone === "buff"
            ? "var(--buff)"
            : "var(--accent)";
  const width =
    percent == null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="whitespace-nowrap text-[11px] leading-tight text-[var(--dim)] sm:text-xs sm:leading-4">{label}</span>
        <span
          className={`num whitespace-nowrap text-[13px] font-bold leading-tight sm:text-sm sm:leading-5 ${
            tone === "bad" ? "text-[var(--bad)]" : ""
          }`}
        >
          {value}
        </span>
      </div>
      <div
        aria-hidden="true"
        className="mt-px h-1 overflow-hidden rounded-full bg-[var(--track)] sm:mt-0.5 sm:h-1.5"
      >
        <div
          className="h-full rounded-full"
          style={
            barBackground
              ? { width: `${width}%`, background: barBackground }
              : { width: `${width}%`, backgroundColor: barColor }
          }
        />
      </div>
      <div className="num mt-px text-[11px] leading-tight text-[var(--dim)] sm:mt-0.5 sm:text-xs sm:leading-snug">
        {sub}
      </div>
    </div>
  );
}

