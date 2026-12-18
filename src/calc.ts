// Crafting simulation ported from the user's spreadsheet, with the
// durability handling reworked as requested. Durability is tracked as
// cumulative consumption:
// - Perfect Mend resets cumulative consumption to 0,
// - other restores (Master's Mend, Manipulation's +5 tick) reduce it,
//   floored at 0 (equivalent to capping remaining durability at the max).
// Within a turn the order is: progress/quality rise -> completion check
// -> durability cost -> failure check -> per-turn buff processing
// (duration tick-down, Manipulation's +5 recovery). So an action that
// completes the item never fails on durability, even if its cost would
// take remaining durability to 0 or below, and Manipulation does not
// tick after completion (or after failure). Otherwise failure is judged
// the moment remaining durability (initial - cumulative) hits 0 or below
// right after the cost, before Manipulation's recovery.
// - durability values are treated as multiples of 5. The required
//   durability value is the smallest multiple of 5 that, used as the
//   initial durability, neither fails on durability nor (when the macro
//   can complete at all) misses completion; it is found by simulating
//   candidate initial durabilities. Without 下地作業 this equals the
//   maximum cumulative consumption right after a cost on a
//   non-completing action, plus 5 (e.g. max cumulative 50 -> 55; a macro
//   whose only consumption is the completing action needs just 5). The
//   completing action's cost is excluded, which is why a macro with
//   cumulative consumption 75 can fit a durability-70 recipe when the
//   last action completes it.
// 下地作業 (Groundwork) is the one action whose efficiency depends on
// remaining durability: when the remaining durability at execution is
// below the action's actual durability cost, its progress efficiency
// is halved (360 -> 180, before ヴェネレーション/確信 multipliers).
// The comparison uses the cost after 倹約/長期倹約 and 匠の絶技
// (20 normally, 10 under 倹約系, 0 under 匠の絶技), verified in game
// on 2026-12-17. When the
// initial durability is not entered the halving cannot be judged for
// the displayed steps (shown unhalved, with a warning), but the
// required-durability search still accounts for it because it simulates
// candidate initial durabilities.
// Completion can only be judged when the required progress is entered;
// without it the last progress action is treated as non-completing.
// When the initial durability is left blank, only the required durability
// value is computed and no failure judgement is made.
//
// Buff remaining-turn columns in the sheet describe the state at the start
// of each row (granted by the previous action). Durations: 確信 5 (consumed
// by the next progress skill), ヴェネレーション 4, イノベーション 4,
// グレートストライド 3 (consumed by the next quality skill),
// マニピュレーション 8 (+5 after each turn), 倹約 4 / 長期倹約 8
// (durability cost halved), 匠の絶技 no turn limit (next durability-costing
// skill is free), 一心不乱 no turn limit (consumed by 秘訣/集中加工/集中作業),
// 最終確認 5 (consumed by the next progress skill; caps progress at
// required-1). Buff grants are keyed by skill name, as in the sheet.
//
// コスモステディハンド (Cosmic Exploration duty action 2, only on recipes
// that allow it: MacroParams.cosmicSteadyHandAllowed) passes a turn, costs
// no CP, can be used once per craft, and makes actions succeed for sure
// for the next 3 turn-passing actions. That turns the success-rate actions
// (ヘイスティタッチ / デアリングタッチ / 突貫作業) macro-safe while it is
// active; outside it they keep their warnings. ヘイスティタッチ succeeding
// grants 匠の好機 (Expedience) for the next step, during which it becomes
// デアリングタッチ; the grant is only deterministic when the ヘイスティ
// itself was guaranteed, so Expedience is tracked only in that case.
// ミラクルマテリアル is deliberately not modeled (45s real-time buff,
// random conditions).
//
// 最終確認 / 一心不乱 / クイックイノベーション / 設計変更 do not pass a
// turn: buff durations do not tick down and Manipulation does not tick.
// クイックイノベーション grants イノベーション for 1 turn (the next
// turn-passing action). Combo CP (中級加工 after 加工, 上級加工 after
// 中級加工/経過観察 -> CP18) and 洗練加工's combo Inner Quiet bonus are
// also keyed by name, per the official action list.

export interface SkillDef {
  name: string;
  category: string;
  progressEff: number;
  qualityEff: number;
  /** Base durability cost; negative restores. */
  durability: number;
  fullRestore: boolean;
  cp: number;
  inner: number;
  /** Macro <wait.X> seconds for this skill (fixed value). */
  waitSeconds: number;
}

export interface DifficultyDef {
  label: string;
  progDiv: number;
  progFactor: number;
  qualDiv: number;
  qualFactor: number;
}

export interface MacroParams {
  cp: number;
  craftsmanship: number;
  control: number;
  /** Null = not entered; required durability only, no failure judgement. */
  durabilityMax: number | null;
  requiredProgress: number | null;
  requiredQuality: number | null;
  /** Recipe allows コスモステディハンド (Cosmic Exploration). */
  cosmicSteadyHandAllowed?: boolean;
}

export interface BuffState {
  muscle: number; // 確信
  veneration: number; // ヴェネレーション
  innovation: number; // イノベーション
  greatStrides: number; // グレートストライド
  manipulation: number; // マニピュレーション
  wasteNot: number; // 倹約
  trainedPerfection: boolean; // 匠の絶技
  heartAndSoul: boolean; // 一心不乱
  finalAppraisal: number; // 最終確認
  cosmicSteadyHand: number; // コスモステディハンド (guaranteed success)
  expedience: boolean; // 匠の好機 (next step can use デアリングタッチ)
}

export interface StepResult {
  index: number;
  skillName: string;
  known: boolean;
  /** CP delta of this step; negative for 秘訣's recovery. */
  cpCost: number;
  cpTotal: number;
  cpRemaining: number;
  progressEff: number; // effective, after buffs
  progressGain: number;
  progressTotal: number;
  qualityEff: number; // effective, after buffs and Inner Quiet
  qualityGain: number;
  qualityTotal: number;
  innerBefore: number;
  innerAfter: number;
  buffsBefore: BuffState;
  durabilityBefore: number | null;
  /** Effective cost after 倹約 / 匠の絶技 (negative = restore amount). */
  durabilityCost: number;
  /** Remaining right after the skill's cost/restore, before Manipulation. */
  durabilityAfterCost: number | null;
  /** Cumulative consumption right after the cost, before Manipulation. */
  cumulativeAfterCost: number;
  /** Cumulative consumption after Manipulation's tick. */
  cumulativeAfter: number;
  manipulationTick: number;
  durabilityAfter: number | null;
  /** Durability hit 0 on the cost step (and progress did not complete). */
  failed: boolean;
  /** Progress reached the required value on this step. */
  completedHere: boolean;
  /** 最終確認 capped this step's progress at required-1. */
  finalAppraisalCapped: boolean;
  /** 下地作業 with remaining durability below its cost: efficiency halved. */
  groundworkHalved: boolean;
  /** A previous step already failed or completed; values are reference only. */
  afterEnd: boolean;
  /** Usage-condition warnings for this step (macro cannot guarantee it). */
  warnings: string[];
}

export interface SimResult {
  progressUnit: number; // progress per 100 efficiency
  qualityUnit: number; // quality per 100 efficiency
  steps: StepResult[];
  totalCp: number;
  cpRemaining: number;
  totalProgress: number;
  totalQuality: number;
  finalDurability: number | null;
  /** Inner Quiet stacks after the last step. */
  finalInner: number;
  /**
   * Buff state after the last step's per-turn processing — i.e. the
   * state a hypothetical next step would start with. Shown in the
   * manual tab's sticky status bar while hand-building.
   */
  finalBuffs: BuffState;
  /**
   * Largest cumulative consumption right after a cost (before recovery),
   * excluding the completing action: completion is judged before the
   * durability cost, so that cost cannot cause failure.
   */
  maxCumulativeConsumption: number;
  /**
   * Smallest initial durability (multiple of 5) that neither fails on
   * durability nor, when completion is achievable, misses completion.
   * Accounts for the completing action's exemption and 下地作業's
   * efficiency halving. Null when the macro consumes no durability.
   */
  requiredDurability: number | null;
  /** 1-based step number where durability failure happens, if any. */
  failStep: number | null;
  /** 1-based step number where required progress is reached, if set. */
  completeStep: number | null;
  cpShortStep: number | null;
  /** Macro-level warnings (マイスター専用スキル等). */
  warnings: string[];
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

/** Actions that do not pass a turn. */
const NO_TURN = new Set([
  "最終確認",
  "一心不乱",
  "クイックイノベーション",
  "設計変更",
]);

/** Meister-only actions (need クラフターの製図用紙). */
const MEISTER = new Set(["クイックイノベーション", "一心不乱", "設計変更"]);

/** Normally usable only in 高品質 condition; 一心不乱 lifts the condition. */
const GOOD_ONLY = new Set(["秘訣", "集中加工", "集中作業"]);

/** Success rate below 100%, so not macro-safe. */
const SUCCESS_RATE: Record<string, number> = {
  ヘイスティタッチ: 60,
  デアリングタッチ: 60,
  突貫作業: 50,
};

/** Per-craft use limits. */
const USE_LIMIT: Record<string, number> = {
  コスモステディハンド: 1,
  匠の絶技: 1,
  クイックイノベーション: 1,
  一心不乱: 1,
  設計変更: 3,
};

function dec(n: number): number {
  return n > 0 ? n - 1 : 0;
}

function simulateCore(
  params: MacroParams,
  difficulty: DifficultyDef | undefined,
  skills: SkillDef[],
  stepNames: string[],
): SimResult {
  const byName = new Map(skills.map((s) => [s.name, s]));
  const progressUnit = difficulty
    ? Math.floor((params.craftsmanship / difficulty.progDiv + 2) * difficulty.progFactor)
    : 0;
  const qualityUnit = difficulty
    ? Math.floor((35 + params.control / difficulty.qualDiv) * difficulty.qualFactor)
    : 0;

  const maxDur =
    params.durabilityMax !== null && params.durabilityMax > 0
      ? params.durabilityMax
      : null;
  let buffs: BuffState = { ...EMPTY_BUFFS };
  let inner = 0;
  let cumulative = 0;
  let maxCumulative = 0;
  let cpTotal = 0;
  let progressTotal = 0;
  let qualityTotal = 0;
  let failStep: number | null = null;
  let completeStep: number | null = null;
  let cpShortStep: number | null = null;
  let ended = false;
  let turnsPassed = 0;
  let prevSkillName = "";
  const useCounts = new Map<string, number>();
  let usesMeister = false;
  let usesFinalAppraisal = false;
  let usesGroundwork = false;

  const steps: StepResult[] = [];

  stepNames.forEach((skillName, i) => {
    if (skillName === "") return; // empty slot: no action, no tick
    const skill = byName.get(skillName);
    const buffsBefore = { ...buffs };
    const innerBefore = inner;
    const durabilityBefore = maxDur === null ? null : maxDur - cumulative;
    const afterEnd = ended;
    const noTurn = NO_TURN.has(skillName);
    const warnings: string[] = [];

    if (MEISTER.has(skillName)) usesMeister = true;
    if (skillName === "最終確認") usesFinalAppraisal = true;
    if (skillName === "下地作業") usesGroundwork = true;

    // Usage-condition warnings.
    // 匠の早業 is excluded from condition checks: recipes it can be used
    // on do not need a macro, per the user.
    if ((skillName === "真価" || skillName === "確信") && turnsPassed > 0) {
      warnings.push("1ターン目のみ使用可能");
    }
    if (GOOD_ONLY.has(skillName) && !buffs.heartAndSoul) {
      warnings.push(
        "状態「高品質」以上でのみ使用可能（一心不乱なしでは確定しない）",
      );
    }
    if (
      skillName === "コスモステディハンド" &&
      !params.cosmicSteadyHandAllowed
    ) {
      warnings.push(
        "コスモステディハンド使用可がオフです（使えるレシピではオンにしてください）",
      );
    }
    const successRate = SUCCESS_RATE[skillName];
    if (successRate !== undefined && buffs.cosmicSteadyHand === 0) {
      warnings.push(
        `成功率${successRate}%のため結果が確定しない`,
      );
    }
    if (skillName === "デアリングタッチ" && !buffs.expedience) {
      warnings.push(
        "「匠の好機」効果中（直前のヘイスティタッチ成功時）のみ使用可能",
      );
    }
    if (skillName === "ヘイスティタッチ" && buffs.expedience) {
      warnings.push(
        "「匠の好機」効果中はヘイスティタッチがデアリングタッチに変化するため、ヘイスティタッチとしては使用できない",
      );
    }
    if (skillName === "クイックイノベーション" && buffs.innovation > 0) {
      warnings.push("イノベーション効果中は使用不可");
    }
    if (
      (skillName === "倹約加工" || skillName === "倹約作業") &&
      buffs.wasteNot > 0
    ) {
      warnings.push("倹約／長期倹約の効果中は使用不可");
    }
    if (skillName === "ビエルゴの祝福" && innerBefore === 0) {
      warnings.push("インナークワイエットが1スタック以上必要");
    }
    if (skillName === "匠の神業" && innerBefore < 10) {
      warnings.push("インナークワイエットが10スタックの時のみ使用可能");
    }
    const useLimit = USE_LIMIT[skillName];
    if (useLimit !== undefined) {
      const count = (useCounts.get(skillName) ?? 0) + 1;
      useCounts.set(skillName, count);
      if (count > useLimit) {
        warnings.push(`1回の製作につき${useLimit}回までしか使用できない`);
      }
    }

    // CP (combo discount; 秘訣 recovers 20, capped at the CP maximum).
    let cpCost = skill?.cp ?? 0;
    if (
      (skillName === "中級加工" && prevSkillName === "加工") ||
      (skillName === "上級加工" &&
        (prevSkillName === "中級加工" || prevSkillName === "経過観察"))
    ) {
      cpCost = Math.min(cpCost, 18);
    }
    if (skillName === "秘訣") {
      cpCost = -Math.min(20, cpTotal);
    }
    cpTotal += cpCost;
    if (cpShortStep === null && cpTotal > params.cp) cpShortStep = i + 1;

    // Progress (最終確認 is consumed by the first progress action within
    // its duration; if that action would complete the item, progress is
    // capped at required-1). 下地作業's efficiency is halved when the
    // remaining durability is below its actual durability cost, after
    // 倹約/長期倹約 and 匠の絶技.
    const groundworkActualCost =
      skill === undefined
        ? 0
        : buffs.trainedPerfection
          ? 0
          : buffs.wasteNot > 0
            ? skill.durability / 2
            : skill.durability;
    const groundworkHalved =
      skillName === "下地作業" &&
      skill !== undefined &&
      skill.durability > 0 &&
      durabilityBefore !== null &&
      durabilityBefore < groundworkActualCost;
    const progBuff = (buffs.muscle > 0 ? 1 : 0) + (buffs.veneration > 0 ? 0.5 : 0);
    const progressEff =
      (skill?.progressEff ?? 0) * (groundworkHalved ? 0.5 : 1) * (1 + progBuff);
    let progressGain = Math.floor((progressUnit * progressEff) / 100);
    let finalAppraisalCapped = false;
    const consumesFinalAppraisal =
      buffs.finalAppraisal > 0 && (skill?.progressEff ?? 0) > 0;
    if (
      consumesFinalAppraisal &&
      params.requiredProgress !== null &&
      params.requiredProgress > 0 &&
      progressTotal + progressGain >= params.requiredProgress
    ) {
      progressGain = Math.max(0, params.requiredProgress - 1 - progressTotal);
      finalAppraisalCapped = true;
    }
    progressTotal += progressGain;

    // Quality (Byregot's Blessing scales with Inner Quiet stacks;
    // 匠の早業 fills quality to the required maximum).
    const baseQualityEff =
      skillName === "ビエルゴの祝福" ? 100 + inner * 20 : (skill?.qualityEff ?? 0);
    const qualBuff =
      (buffs.greatStrides > 0 ? 1 : 0) + (buffs.innovation > 0 ? 0.5 : 0);
    const qualityEff = baseQualityEff * (1 + qualBuff) * (1 + inner * 0.1);
    let qualityGain = Math.floor((qualityUnit * qualityEff) / 100);
    if (skillName === "匠の早業") {
      if (params.requiredQuality !== null && params.requiredQuality > 0) {
        qualityGain = Math.max(0, params.requiredQuality - qualityTotal);
      } else {
        qualityGain = 0;
        warnings.push("必要品質が未入力のため品質上昇量を計算できない");
      }
    }
    qualityTotal += qualityGain;

    const completedHere =
      !ended &&
      params.requiredProgress !== null &&
      params.requiredProgress > 0 &&
      progressGain > 0 &&
      progressTotal >= params.requiredProgress;
    if (completedHere && completeStep === null) completeStep = i + 1;

    // Durability as cumulative consumption. Completion was already judged
    // above (progress rise -> completion check), so a completing action's
    // cost cannot fail the craft and is excluded from the maximum
    // cumulative consumption behind the required durability value.
    // Otherwise: cost/restore, failure check, then Manipulation's tick
    // reduces the cumulative amount. No-turn actions do not trigger
    // Manipulation's tick, and neither do completing or failing actions
    // (the craft has ended before per-turn buff processing).
    let durabilityCost = 0;
    let cumulativeAfterCost = cumulative;
    if (skill?.fullRestore) {
      cumulativeAfterCost = 0;
      durabilityCost = -cumulative; // negative: restored amount
    } else if (skill) {
      if (skill.durability < 0) {
        cumulativeAfterCost = Math.max(0, cumulative + skill.durability);
        durabilityCost = cumulativeAfterCost - cumulative;
      } else {
        durabilityCost = buffs.trainedPerfection
          ? 0
          : buffs.wasteNot > 0
            ? skill.durability / 2
            : skill.durability;
        cumulativeAfterCost = cumulative + durabilityCost;
      }
    }
    const durabilityAfterCost =
      maxDur === null ? null : maxDur - cumulativeAfterCost;
    const failed =
      !ended &&
      durabilityCost > 0 &&
      durabilityAfterCost !== null &&
      durabilityAfterCost <= 0 &&
      !completedHere;
    if (failed && failStep === null) failStep = i + 1;
    if (!afterEnd && !completedHere) {
      maxCumulative = Math.max(maxCumulative, cumulativeAfterCost);
    }

    let manipulationTick = 0;
    let cumulativeAfter = cumulativeAfterCost;
    if (!failed && !completedHere && !noTurn && buffs.manipulation > 0) {
      cumulativeAfter = Math.max(0, cumulativeAfterCost - 5);
      manipulationTick = cumulativeAfterCost - cumulativeAfter;
    }
    cumulative = cumulativeAfter;
    const durabilityAfter = maxDur === null ? null : maxDur - cumulative;

    // Inner Quiet (洗練加工 gains +1 extra on combo from 加工).
    const innerGain =
      (skill?.inner ?? 0) +
      (skillName === "洗練加工" && prevSkillName === "加工" ? 1 : 0);
    inner =
      skillName === "ビエルゴの祝福" ? 0 : Math.min(10, inner + innerGain);

    steps.push({
      index: i,
      skillName,
      known: skill !== undefined,
      cpCost,
      cpTotal,
      cpRemaining: params.cp - cpTotal,
      progressEff,
      progressGain,
      progressTotal,
      qualityEff,
      qualityGain,
      qualityTotal,
      innerBefore,
      innerAfter: inner,
      buffsBefore,
      durabilityBefore,
      durabilityCost,
      durabilityAfterCost,
      cumulativeAfterCost,
      cumulativeAfter,
      manipulationTick,
      durabilityAfter,
      failed,
      completedHere,
      finalAppraisalCapped,
      groundworkHalved,
      afterEnd,
      warnings,
    });

    if (failed || completedHere) ended = true;
    prevSkillName = skillName;

    // Buff state for the next row. No-turn actions leave durations and
    // turn count untouched, apart from their own grants.
    if (noTurn) {
      buffs = {
        ...buffs,
        innovation:
          skillName === "クイックイノベーション"
            ? buffs.innovation > 0
              ? buffs.innovation
              : 1
            : buffs.innovation,
        heartAndSoul:
          skillName === "一心不乱" ? true : buffs.heartAndSoul,
        finalAppraisal:
          skillName === "最終確認" ? 5 : buffs.finalAppraisal,
      };
    } else {
      turnsPassed += 1;
      buffs = {
        muscle:
          skillName === "確信"
            ? 5
            : (skill?.progressEff ?? 0) > 0
              ? 0
              : dec(buffs.muscle),
        veneration: skillName === "ヴェネレーション" ? 4 : dec(buffs.veneration),
        innovation:
          skillName === "イノベーション" ? 4 : dec(buffs.innovation),
        greatStrides:
          skillName === "グレートストライド"
            ? 3
            : (skill?.qualityEff ?? 0) > 0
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
            : (skill?.durability ?? 0) > 0
              ? false
              : buffs.trainedPerfection,
        heartAndSoul: GOOD_ONLY.has(skillName) ? false : buffs.heartAndSoul,
        finalAppraisal: consumesFinalAppraisal
          ? 0
          : dec(buffs.finalAppraisal),
        cosmicSteadyHand:
          skillName === "コスモステディハンド"
            ? 3
            : dec(buffs.cosmicSteadyHand),
        // 匠の好機 is granted for the next step when ヘイスティタッチ
        // succeeds; that is only deterministic under コスモステディハンド.
        expedience:
          skillName === "ヘイスティタッチ" && buffs.cosmicSteadyHand > 0,
      };
    }
  });

  const warnings: string[] = [];
  if (usesMeister) {
    warnings.push("マイスター専用スキルを含みます");
  }
  if (usesGroundwork && maxDur === null) {
    warnings.push(
      "初期耐久が未入力のため下地作業の効率半減を判定できません（表示は半減なし、必要耐久値は半減を考慮）",
    );
  }
  if (
    usesFinalAppraisal &&
    (params.requiredProgress === null || params.requiredProgress <= 0)
  ) {
    warnings.push("最終確認を使っていますが、必要工数が未入力のため工数の制限を計算できません");
  }
  // Without the required progress, completion cannot be judged, so the
  // last progress action gets no durability-failure exemption. Flag it
  // when that action is the one setting the durability requirement (or
  // failing): entering the required progress may clear the failure and
  // lower the required durability value.
  if (params.requiredProgress === null || params.requiredProgress <= 0) {
    const lastStep = steps[steps.length - 1];
    const prevMaxCumulative = steps
      .slice(0, -1)
      .filter((s) => !s.afterEnd)
      .reduce((m, s) => Math.max(m, s.cumulativeAfterCost), 0);
    if (
      lastStep &&
      !lastStep.afterEnd &&
      lastStep.progressEff > 0 &&
      lastStep.durabilityCost > 0 &&
      (lastStep.failed || lastStep.cumulativeAfterCost > prevMaxCumulative)
    ) {
      warnings.push(
        "必要工数が未入力のため、完成する手で耐久が0以下になっても失敗にならないかどうかを判定できません",
      );
    }
  }

  return {
    progressUnit,
    qualityUnit,
    steps,
    totalCp: cpTotal,
    cpRemaining: params.cp - cpTotal,
    totalProgress: progressTotal,
    totalQuality: qualityTotal,
    finalDurability: maxDur === null ? null : maxDur - cumulative,
    finalInner: inner,
    finalBuffs: { ...buffs },
    maxCumulativeConsumption: maxCumulative,
    // Filled in by simulate()'s candidate search.
    requiredDurability: null,
    failStep,
    completeStep,
    cpShortStep,
    warnings,
  };
}

export function simulate(
  params: MacroParams,
  difficulty: DifficultyDef | undefined,
  skills: SkillDef[],
  stepNames: string[],
  opts?: { skipRequiredDurability?: boolean },
): SimResult {
  const base = simulateCore(params, difficulty, skills, stepNames);
  if (opts?.skipRequiredDurability) return base;
  return {
    ...base,
    requiredDurability: searchRequiredDurability(
      params,
      difficulty,
      skills,
      stepNames,
      base,
    ),
  };
}

/**
 * Smallest initial durability (multiple of 5) at which the macro does not
 * fail on durability and, if completion is achievable at some durability,
 * completes. Simulating candidates accounts for both the completing
 * action's exemption and 下地作業's halving (a durability that leaves
 * 下地作業 halved may fail to complete where a slightly larger one, with
 * full efficiency, succeeds). Both properties are monotonic in the
 * initial durability, so binary search applies.
 */
function searchRequiredDurability(
  params: MacroParams,
  difficulty: DifficultyDef | undefined,
  skills: SkillDef[],
  stepNames: string[],
  base: SimResult,
): number | null {
  const consumes = base.steps.some((s) => !s.afterEnd && s.durabilityCost > 0);
  if (!consumes) return null;
  const byName = new Map(skills.map((s) => [s.name, s]));
  const totalCost = stepNames.reduce(
    (sum, name) => sum + Math.max(0, byName.get(name)?.durability ?? 0),
    0,
  );
  const maxCost = stepNames.reduce(
    (m, name) => Math.max(m, byName.get(name)?.durability ?? 0),
    0,
  );
  // At this durability nothing can fail (cumulative consumption stays
  // below it) and 下地作業 is never halved (remaining durability stays
  // above its cost).
  const upper = Math.max(5, Math.ceil((totalCost + maxCost + 5) / 5) * 5);
  const runAt = (durabilityMax: number) =>
    simulateCore({ ...params, durabilityMax }, difficulty, skills, stepNames);
  const needCompletion =
    params.requiredProgress !== null &&
    params.requiredProgress > 0 &&
    runAt(upper).completeStep !== null;
  const ok = (durabilityMax: number) => {
    const r = runAt(durabilityMax);
    return (
      r.failStep === null && (!needCompletion || r.completeStep !== null)
    );
  };
  let lo = 1;
  let hi = upper / 5;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ok(mid * 5)) hi = mid;
    else lo = mid + 1;
  }
  return lo * 5;
}

// ---------------------------------------------------------------------------
// Reverse calculation: required stats for this macro, in the format of the
// user's blog (必要能力値: CP / 作業精度 range / 加工精度 / 必要初期品質).
// - CP: peak cumulative CP spent (秘訣 recovery makes the peak, not the
//   final net total, the binding value).
// - 作業精度: craftsmanship range where the item completes without
//   losing quality work. Below the range it does not complete. The
//   upper bound allows 末尾はみ出し (the shared-macro search's tail
//   overrun): once no quality-gaining action remains, completing partway
//   through the trailing progress-action run is harmless — the lines
//   after completion just whiff. Only completing before the last
//   quality-gaining action (品質作業の途中で完成) is over the limit.
//   The exact-completion bound (completes exactly at the last progress
//   action, no wasted lines) is reported alongside. 最終確認's cap and
//   下地作業's halving are handled by simulate() (at the entered initial
//   durability, or at the required durability value when none is
//   entered).
// - 加工精度: minimum control so quality gain + assumed initial quality
//   reaches the required quality; also reports the initial quality needed
//   at that control value.
// Searches binary-search simulate() directly, so every buff/cap/combo rule
// above applies unchanged. Totals are monotonic in each stat.

export interface ReverseResult {
  cpRequired: number;
  craftsmanship: {
    min: number;
    /**
     * Upper bound allowing 末尾はみ出し: above it the item completes
     * before the last quality-gaining action, losing quality work.
     * Null = no practical upper bound. May be below min when no
     * craftsmanship both completes and preserves the quality phase
     * (a warning is issued then).
     */
    max: number | null;
    /**
     * Upper bound for completing exactly at the last progress action
     * (no wasted lines). Between exactMax + 1 and max the item
     * completes in the tail run with wasted lines. Null = unbounded;
     * -1 = even craftsmanship 0 completes before the last progress
     * action.
     */
    exactMax: number | null;
    /**
     * Wasted lines （空振り回数） at the current craftsmanship
     * (params.craftsmanship) when it completes in the tail run before
     * the last progress action; null otherwise.
     */
    currentWastedSteps: number | null;
    /** Progress per 100 efficiency at the minimum. */
    unitAtMin: number;
  } | null;
  control: {
    min: number;
    /** Quality per 100 efficiency at the minimum. */
    unitAtMin: number;
    /** Initial quality needed at the minimum control. */
    initialQualityNeeded: number;
  } | null;
  warnings: string[];
}

const STAT_MAX = 30000;

function minStatWhere(pred: (stat: number) => boolean): number | null {
  if (!pred(STAT_MAX)) return null;
  let lo = 0;
  let hi = STAT_MAX;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (pred(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function maxStatWhere(pred: (stat: number) => boolean): number | null {
  if (pred(STAT_MAX)) return null; // unbounded within the search range
  if (!pred(0)) return -1; // not even craftsmanship 0 satisfies it
  let lo = 0;
  let hi = STAT_MAX;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (pred(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function reverseRequirements(
  params: MacroParams,
  difficulty: DifficultyDef | undefined,
  skills: SkillDef[],
  stepNames: string[],
  opts: {
    initialQuality: number | null;
  },
): ReverseResult {
  const warnings: string[] = [];
  const base = simulate(params, difficulty, skills, stepNames);
  const cpRequired = base.steps.reduce((m, s) => Math.max(m, s.cpTotal), 0);

  let craftsmanship: ReverseResult["craftsmanship"] = null;
  const requiredProgress = params.requiredProgress;
  if (difficulty && requiredProgress !== null && requiredProgress > 0) {
    const byName = new Map(skills.map((s) => [s.name, s]));
    let lastProgressIdx = -1;
    // Last action that can still gain quality （匠の早業 fills quality
    // despite a fixed qualityEff of 0). Completing at or after this
    // step loses no quality work — a 精密作業 here applies its own
    // quality gain before the completion check — so completion in the
    // run after it is harmless 末尾はみ出し. Completing before it cuts
    // the quality phase short. -1 = no quality work at all, so every
    // completion is harmless.
    let lastQualityIdx = -1;
    stepNames.forEach((name, i) => {
      const skill = byName.get(name);
      if ((skill?.progressEff ?? 0) > 0) lastProgressIdx = i;
      if ((skill?.qualityEff ?? 0) > 0 || name === "匠の早業") {
        lastQualityIdx = i;
      }
    });
    if (lastProgressIdx === -1) {
      warnings.push("工数を進めるスキルがないため、必要工数に到達できません");
    } else {
      // 下地作業's halving depends on the initial durability. When it is
      // not entered, judge the halving at the required durability value
      // (the smallest durability this macro is meant for).
      const assumedDurability = params.durabilityMax ?? base.requiredDurability;
      if (
        params.durabilityMax === null &&
        assumedDurability !== null &&
        stepNames.includes("下地作業")
      ) {
        warnings.push(
          `初期耐久が未入力のため、作業精度の逆算は必要耐久値${assumedDurability}を初期耐久として下地作業の効率半減を判定しています`,
        );
      }
      const atCraft = (craft: number) => {
        const sim = simulate(
          {
            ...params,
            craftsmanship: craft,
            durabilityMax: assumedDurability,
          },
          difficulty,
          skills,
          stepNames,
          { skipRequiredDurability: true },
        );
        const last = sim.steps.find((s) => s.index === lastProgressIdx);
        const total = last?.progressTotal ?? 0;
        // Progress just before the last quality-gaining action: still
        // below the requirement means completion cannot happen before
        // that action, i.e. no quality work is lost （末尾はみ出し可）.
        const lastQuality = sim.steps.find(
          (s) => s.index === lastQualityIdx,
        );
        const beforeLastQuality = lastQuality
          ? lastQuality.progressTotal - lastQuality.progressGain
          : 0;
        return {
          sim,
          total,
          beforeLast: total - (last?.progressGain ?? 0),
          beforeLastQuality,
        };
      };
      const min = minStatWhere((c) => atCraft(c).total >= requiredProgress);
      if (min === null) {
        warnings.push(
          "作業精度を上げても必要工数に到達できません（最終確認で止まっている可能性があります）",
        );
      } else {
        const exactMax = maxStatWhere(
          (c) => atCraft(c).beforeLast < requiredProgress,
        );
        const max = maxStatWhere(
          (c) => atCraft(c).beforeLastQuality < requiredProgress,
        );
        if (max !== null && min > max) {
          warnings.push(
            "作業精度の下限が上限を超えています。どの作業精度でも、工数が足りないか品質作業の途中で完成してしまいます",
          );
        }
        // Wasted lines at the current craftsmanship, when it completes
        // in the tail run (at/after the last quality action but before
        // the last progress action).
        const current = atCraft(params.craftsmanship).sim;
        const completing = current.steps.find((s) => s.completedHere);
        const currentWastedSteps =
          completing &&
          completing.index >= lastQualityIdx &&
          completing.index < lastProgressIdx
            ? current.steps.filter((s) => s.index > completing.index).length
            : null;
        craftsmanship = {
          min,
          max,
          exactMax,
          currentWastedSteps,
          unitAtMin: atCraft(min).sim.progressUnit,
        };
      }
    }
  }

  let control: ReverseResult["control"] = null;
  const requiredQuality = params.requiredQuality;
  if (difficulty && requiredQuality !== null && requiredQuality > 0) {
    const initialQuality = opts.initialQuality ?? 0;
    const neededGain = Math.max(0, requiredQuality - initialQuality);
    const gainAt = (ctrl: number) =>
      simulate({ ...params, control: ctrl }, difficulty, skills, stepNames, {
        skipRequiredDurability: true,
      }).totalQuality;
    const min = minStatWhere((c) => gainAt(c) >= neededGain);
    if (min === null) {
      warnings.push("加工精度を上げても必要品質に到達できません");
    } else {
      const sim = simulate(
        { ...params, control: min },
        difficulty,
        skills,
        stepNames,
        { skipRequiredDurability: true },
      );
      control = {
        min,
        unitAtMin: sim.qualityUnit,
        initialQualityNeeded: Math.max(
          0,
          requiredQuality - sim.totalQuality,
        ),
      };
    }
  }

  return { cpRequired, craftsmanship, control, warnings };
}

export interface ReverseRecipeInput {
  name: string;
  difficulty: DifficultyDef | undefined;
  durabilityMax: number | null;
  requiredProgress: number | null;
  requiredQuality: number | null;
  initialQuality: number | null;
}

export interface ReverseMultiResult {
  cpRequired: number;
  craftsmanship: {
    min: number;
    max: number | null;
    exactMax: number | null;
    minRecipe: string;
    maxRecipe: string | null;
    exactMaxRecipe: string | null;
    /** Wasted lines per recipe at current craftsmanship. */
    wasted: { name: string; steps: number }[];
  } | null;
  control: {
    min: number;
    minRecipe: string;
    /** Largest initial quality needed at the aggregate control min. */
    initialQualityNeeded: number;
    initialQualityRecipe: string;
  } | null;
  perRecipe: {
    name: string;
    reverse: ReverseResult;
    requiredDurability: number | null;
    durabilityMax: number | null;
  }[];
  warnings: string[];
}

/** Reverse calculation for one macro shared by several recipes: the
 *  stat range that completes every recipe. Craftsmanship range is
 *  the intersection of each recipe's range (the lower bound comes
 *  from the hardest progress requirement, the upper bound from the
 *  recipe that would complete during its quality phase first);
 *  control minimum is the maximum of each recipe's minimum. */
export function reverseRequirementsMulti(
  params: Omit<MacroParams, "durabilityMax" | "requiredProgress" | "requiredQuality">,
  recipes: ReverseRecipeInput[],
  skills: SkillDef[],
  stepNames: string[],
): ReverseMultiResult {
  const perRecipe = recipes.map((r) => {
    const p: MacroParams = {
      ...params,
      durabilityMax: r.durabilityMax,
      requiredProgress: r.requiredProgress,
      requiredQuality: r.requiredQuality,
    };
    return {
      name: r.name,
      reverse: reverseRequirements(p, r.difficulty, skills, stepNames, {
        initialQuality: r.initialQuality,
      }),
      requiredDurability: simulate(p, r.difficulty, skills, stepNames)
        .requiredDurability,
      durabilityMax: r.durabilityMax,
    };
  });
  const warnings: string[] = [];
  for (const pr of perRecipe) {
    for (const w of pr.reverse.warnings) {
      warnings.push(recipes.length > 1 ? `${pr.name}：${w}` : w);
    }
  }
  const cpRequired = Math.max(
    0,
    ...perRecipe.map((pr) => pr.reverse.cpRequired),
  );

  let craftsmanship: ReverseMultiResult["craftsmanship"] = null;
  const crafts = perRecipe.flatMap((pr) =>
    pr.reverse.craftsmanship
      ? [{ name: pr.name, c: pr.reverse.craftsmanship }]
      : [],
  );
  if (crafts.length > 0) {
    const minEntry = crafts.reduce((a, b) => (b.c.min > a.c.min ? b : a));
    const bounded = crafts.filter((e) => e.c.max !== null);
    const maxEntry =
      bounded.length > 0
        ? bounded.reduce((a, b) => ((b.c.max ?? 0) < (a.c.max ?? 0) ? b : a))
        : null;
    const exactBounded = crafts.filter((e) => e.c.exactMax !== null);
    const exactEntry =
      exactBounded.length > 0
        ? exactBounded.reduce((a, b) =>
            (b.c.exactMax ?? 0) < (a.c.exactMax ?? 0) ? b : a,
          )
        : null;
    const max = maxEntry?.c.max ?? null;
    if (max !== null && minEntry.c.min > max) {
      warnings.push(
        `作業精度の下限（${minEntry.name}で${minEntry.c.min}）が上限（${maxEntry?.name}で${max}）を超えています。全レシピを完成させられる作業精度の範囲がありません`,
      );
    }
    craftsmanship = {
      min: minEntry.c.min,
      max,
      exactMax: exactEntry?.c.exactMax ?? null,
      minRecipe: minEntry.name,
      maxRecipe: maxEntry?.name ?? null,
      exactMaxRecipe: exactEntry?.name ?? null,
      wasted: crafts.flatMap((e) =>
        e.c.currentWastedSteps !== null && e.c.currentWastedSteps > 0
          ? [{ name: e.name, steps: e.c.currentWastedSteps }]
          : [],
      ),
    };
  }

  let control: ReverseMultiResult["control"] = null;
  const controls = perRecipe.flatMap((pr, i) =>
    pr.reverse.control
      ? [{ name: pr.name, c: pr.reverse.control, recipe: recipes[i] }]
      : [],
  );
  if (controls.length > 0) {
    const minEntry = controls.reduce((a, b) => (b.c.min > a.c.min ? b : a));
    // Initial quality needed when control is exactly the aggregate
    // minimum (recipes easier than the bottleneck need less).
    let needed = 0;
    let neededRecipe = minEntry.name;
    for (const e of controls) {
      const r = e.recipe;
      if (!r || r.requiredQuality === null) continue;
      const gain = simulate(
        {
          ...params,
          control: minEntry.c.min,
          durabilityMax: r.durabilityMax,
          requiredProgress: r.requiredProgress,
          requiredQuality: r.requiredQuality,
        },
        r.difficulty,
        skills,
        stepNames,
        { skipRequiredDurability: true },
      ).totalQuality;
      const n = Math.max(0, r.requiredQuality - gain);
      if (n > needed) {
        needed = n;
        neededRecipe = e.name;
      }
    }
    control = {
      min: minEntry.c.min,
      minRecipe: minEntry.name,
      initialQualityNeeded: needed,
      initialQualityRecipe: neededRecipe,
    };
  }

  return { cpRequired, craftsmanship, control, perRecipe, warnings };
}
