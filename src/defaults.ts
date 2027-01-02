// Fixed skill / recipe-difficulty values for the public (static)
// build, as of the current patch, copied from the Space version's
// seed data. The skill values follow the
// official action list
// (https://jp.finalfantasyxiv.com/crafting_gathering_guide/goldsmith/);
// waitSeconds is the macro <wait.X> value per skill (作業/加工/耐久回復
// = 3, バフ/その他 = 2, except 匠の絶技 / クイックイノベーション /
// 経過観察 / 秘訣 / 一心不乱 at 3, as published macros commonly write
// them). Difficulties are in descending order (100 ★★★★◆, 100 ◆, then
// Lv100 normal 100 ★〜★★★★ and 100). At Lv100 the coefficient
// depends on the 「高難易度レシピ」 marking, not the star count
// (verified in-game, 2026-12-14): normal 100 and ★1–★4 share one
// set (A17/B0.9, C15/D0.75), the starred ones aggregated into the
// single 100 ★〜★★★★ entry (Cosmic Exploration normal included; the
// per-star labels used until 2026-12-14 are normalized in api.ts;
// no Lv100 ★5 normal recipe exists, so
// no 100 ★★★★★). High-difficulty recipes share A18/B1, C18/D1 and are
// aggregated into 100 ◆ regardless of star count (Cosmic EX and the
// ★5 expert ルインド・アクアダクトの金属材 alike). The exception is
// 100 ★★★★◆ (Cosmic EX+ ★4 high-difficulty: A17/B1, C15/D1).
// Lv90 normal recipes likewise share one set across 90 and ★1–★4,
// aggregated into 90 ★〜★★★★ (verified in-game 2026-12-14:
// 作業精度 5886 / 加工精度 5058 gave progress 454 / quality 474 per
// 100 efficiency for ★なし〜★★★★ alike, i.e. A13/B1, C11.5/D1 with
// no attenuation — the B0.9/D0.8 (90) and B0.8/D0.7 (90 ★★) factors
// carried over from the cited source did not match the in-game
// values and were corrected; 90 ◆ measured 329 / 316, confirming
// A18/B1, C18/D1). The per-star Lv90 labels are normalized in api.ts
// like the Lv100 ones.
// Lv80 likewise: normal recipes share one set across 80 and ★1–★4,
// aggregated into 80 ★〜★★★★, and high-difficulty recipes into 80 ◆
// regardless of star count (verified in-game 2026-12-14: 作業精度
// 5886 / 加工精度 5058 gave progress 537 / quality 597 per 100
// efficiency for Lv80 ★なし〜★★★★ alike, i.e. A11/B1, C9/D1, and
// 422 / 424 for the ★4 / ★5 expert recipes — リスプレンデントツール
// and スカイスチールツール materials — i.e. A14/B1, C13/D1, matching
// the existing 80 / 80 ◆ values). The per-star Lv80 labels (normal
// ★1–★4 and expert ★1–★5◆) are normalized in api.ts like the
// Lv100 / Lv90 ones.
// Lv70 normal recipes likewise share one set across 70 and ★1–★4,
// aggregated into 70 ★〜★★★★ (verified in-game 2026-12-14:
// 作業精度 5886 / 加工精度 5058 gave progress 656 / quality 757 per
// 100 efficiency for Lv70 ★なし and ★★★★ alike, i.e. A9/B1, C7/D1,
// matching the existing 70 values). The per-star Lv70 labels are
// normalized in api.ts like the Lv100 / Lv90 / Lv80 ones.
// Lv50 and below likewise share one set: Lv1–50 normal recipes and
// Lv50 ★1–★4 all measure the same (verified in-game 2026-12-14:
// 作業精度 5886 / 加工精度 5058 gave progress 1179 / quality 1721 per
// 100 efficiency, i.e. A5/B1, C3/D1, matching the existing 50
// values), so the bottom of the list is 50 ★〜★★★★ and 50以下 (the
// old plain 50 label, renamed since it covers every level up to 50).
// The old 50 and per-star Lv50 labels are normalized in api.ts like
// the Lv100 / Lv90 / Lv80 / Lv70 ones.
// High-difficulty labels carry ◆ (100 ◆ / 90 ◆ / 80 ◆), after the
// game's own expert-recipe diamond mark (they used ＋ until
// 2026-12-14; stored labels are normalized in api.ts).
//
// Class-level rework (2026-12-30): each entry also carries `level`
// (the recipe's 製作Lv) and progFactor / qualFactor are now the
// BASE factors, which the game applies only while the crafter's
// class level is at or below the recipe's level; above it they
// count as 1 (see effectiveDifficulty in calc.ts). The 2026-12-14
// verifications above were all measured with a Lv100 crafter —
// above every band — which is why ★なし〜★★★★ measured identical
// then and the cited B0.9/D0.8 / B0.8/D0.7 factors looked wrong;
// in-band measurements on 2026-12-29/30 (Lv85 / Lv90 crafters on
// Lv90 recipes) confirmed those factors do apply in-band. Star
// groups whose base factors differ are therefore listed as
// separate entries (90 ★★〜★★★★ at 0.8/0.7 vs 90 ★ / 90 at
// 0.9/0.8; ★★〜★★★★ at 0.8/0.7 vs ★ at 1 for Lv80 and below),
// while Lv100 ★1–★4 share 0.9/0.75 and stay aggregated as
// 100 ★〜★★★★. Starless and starred entries are never merged
// into one 〜 range. Entries whose base factors are 1 (leveling
// bands, ◆, 100 ★★★★◆) are unaffected by class level.
//
// These are fixed values (the master tabs were removed on
// 2026-12-14): api.ts always serves them, ignoring any master edits
// stored by older versions. When a patch changes skills or
// coefficients, update this file and ship a tool update.

import type { Difficulty, Profile, Skill } from "./api";

export const DEFAULT_SKILLS: Omit<Skill, "id">[] = [
{ name: "マスターズメンド", category: "耐久回復", progressEff: 0, qualityEff: 0, durability: -30, fullRestore: false, cp: 88, inner: 0, waitSeconds: 3 },
  { name: "パーフェクトメンド", category: "耐久回復", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: true, cp: 112, inner: 0, waitSeconds: 3 },
  { name: "匠の絶技", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 0, inner: 0, waitSeconds: 3 },
  { name: "倹約", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 56, inner: 0, waitSeconds: 2 },
  { name: "長期倹約", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 98, inner: 0, waitSeconds: 2 },
  { name: "マニピュレーション", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 96, inner: 0, waitSeconds: 2 },
  { name: "ヴェネレーション", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 18, inner: 0, waitSeconds: 2 },
  { name: "確信", category: "作業", progressEff: 300, qualityEff: 0, durability: 10, fullRestore: false, cp: 6, inner: 0, waitSeconds: 3 },
  { name: "作業", category: "作業", progressEff: 120, qualityEff: 0, durability: 10, fullRestore: false, cp: 0, inner: 0, waitSeconds: 3 },
  { name: "模範作業", category: "作業", progressEff: 180, qualityEff: 0, durability: 10, fullRestore: false, cp: 7, inner: 0, waitSeconds: 3 },
  { name: "倹約作業", category: "作業", progressEff: 180, qualityEff: 0, durability: 5, fullRestore: false, cp: 18, inner: 0, waitSeconds: 3 },
  { name: "下地作業", category: "作業", progressEff: 360, qualityEff: 0, durability: 20, fullRestore: false, cp: 18, inner: 0, waitSeconds: 3 },
  { name: "精密作業", category: "作業", progressEff: 150, qualityEff: 100, durability: 10, fullRestore: false, cp: 32, inner: 1, waitSeconds: 3 },
  { name: "イノベーション", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 18, inner: 0, waitSeconds: 2 },
  { name: "グレートストライド", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 32, inner: 0, waitSeconds: 2 },
  { name: "クイックイノベーション", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 0, inner: 0, waitSeconds: 3 },
  { name: "真価", category: "加工", progressEff: 0, qualityEff: 300, durability: 10, fullRestore: false, cp: 6, inner: 2, waitSeconds: 3 },
  { name: "加工", category: "加工", progressEff: 0, qualityEff: 100, durability: 10, fullRestore: false, cp: 18, inner: 1, waitSeconds: 3 },
  { name: "中級加工", category: "加工", progressEff: 0, qualityEff: 125, durability: 10, fullRestore: false, cp: 32, inner: 1, waitSeconds: 3 },
  { name: "上級加工", category: "加工", progressEff: 0, qualityEff: 150, durability: 10, fullRestore: false, cp: 46, inner: 1, waitSeconds: 3 },
  { name: "倹約加工", category: "加工", progressEff: 0, qualityEff: 100, durability: 5, fullRestore: false, cp: 25, inner: 1, waitSeconds: 3 },
  { name: "下地加工", category: "加工", progressEff: 0, qualityEff: 200, durability: 20, fullRestore: false, cp: 40, inner: 2, waitSeconds: 3 },
  { name: "洗練加工", category: "加工", progressEff: 0, qualityEff: 100, durability: 10, fullRestore: false, cp: 24, inner: 1, waitSeconds: 3 },
  { name: "匠の神業", category: "加工", progressEff: 0, qualityEff: 100, durability: 0, fullRestore: false, cp: 32, inner: 1, waitSeconds: 3 },
  { name: "ビエルゴの祝福", category: "加工", progressEff: 0, qualityEff: 100, durability: 10, fullRestore: false, cp: 24, inner: 0, waitSeconds: 3 },
  { name: "最終確認", category: "その他", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 1, inner: 0, waitSeconds: 2 },
  { name: "経過観察", category: "その他", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 7, inner: 0, waitSeconds: 3 },
  { name: "ヘイスティタッチ", category: "加工", progressEff: 0, qualityEff: 100, durability: 10, fullRestore: false, cp: 0, inner: 1, waitSeconds: 3 },
  { name: "デアリングタッチ", category: "加工", progressEff: 0, qualityEff: 150, durability: 10, fullRestore: false, cp: 0, inner: 1, waitSeconds: 3 },
  { name: "突貫作業", category: "作業", progressEff: 500, qualityEff: 0, durability: 10, fullRestore: false, cp: 0, inner: 0, waitSeconds: 3 },
  { name: "集中作業", category: "作業", progressEff: 400, qualityEff: 0, durability: 10, fullRestore: false, cp: 6, inner: 0, waitSeconds: 3 },
  { name: "集中加工", category: "加工", progressEff: 0, qualityEff: 150, durability: 10, fullRestore: false, cp: 18, inner: 2, waitSeconds: 3 },
  { name: "匠の早業", category: "加工", progressEff: 0, qualityEff: 0, durability: 10, fullRestore: false, cp: 250, inner: 0, waitSeconds: 3 },
  { name: "秘訣", category: "その他", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 0, inner: 0, waitSeconds: 3 },
  { name: "一心不乱", category: "その他", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 0, inner: 0, waitSeconds: 3 },
  { name: "設計変更", category: "その他", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 0, inner: 0, waitSeconds: 2 },
  { name: "コスモステディハンド", category: "バフ", progressEff: 0, qualityEff: 0, durability: 0, fullRestore: false, cp: 0, inner: 0, waitSeconds: 2 },
];

export const DEFAULT_DIFFICULTIES: Omit<Difficulty, "id">[] = [
  { label: "100 ★★★★◆", progDiv: 17, progFactor: 1, qualDiv: 15, qualFactor: 1, level: 100 },
  { label: "100 ◆", progDiv: 18, progFactor: 1, qualDiv: 18, qualFactor: 1, level: 100 },
  { label: "100 ★〜★★★★", progDiv: 17, progFactor: 0.9, qualDiv: 15, qualFactor: 0.75, level: 100 },
  { label: "100", progDiv: 17, progFactor: 0.9, qualDiv: 15, qualFactor: 0.75, level: 100 },
  { label: "99", progDiv: 16.7, progFactor: 1, qualDiv: 14.7, qualFactor: 1, level: 99 },
  { label: "98", progDiv: 16.4, progFactor: 1, qualDiv: 14.4, qualFactor: 1, level: 98 },
  { label: "97", progDiv: 16.1, progFactor: 1, qualDiv: 14.1, qualFactor: 1, level: 97 },
  { label: "96", progDiv: 15.8, progFactor: 1, qualDiv: 13.8, qualFactor: 1, level: 96 },
  { label: "95", progDiv: 15.5, progFactor: 1, qualDiv: 13.5, qualFactor: 1, level: 95 },
  { label: "94", progDiv: 15.2, progFactor: 1, qualDiv: 13.2, qualFactor: 1, level: 94 },
  { label: "93", progDiv: 14.9, progFactor: 1, qualDiv: 12.9, qualFactor: 1, level: 93 },
  { label: "92", progDiv: 14.6, progFactor: 1, qualDiv: 12.6, qualFactor: 1, level: 92 },
  { label: "91", progDiv: 14.3, progFactor: 1, qualDiv: 12.3, qualFactor: 1, level: 91 },
  { label: "90 ◆", progDiv: 18, progFactor: 1, qualDiv: 18, qualFactor: 1, level: 90 },
  { label: "90 ★★〜★★★★", progDiv: 13, progFactor: 0.8, qualDiv: 11.5, qualFactor: 0.7, level: 90 },
  { label: "90 ★", progDiv: 13, progFactor: 0.9, qualDiv: 11.5, qualFactor: 0.8, level: 90 },
  { label: "90", progDiv: 13, progFactor: 0.9, qualDiv: 11.5, qualFactor: 0.8, level: 90 },
  { label: "89", progDiv: 12.9, progFactor: 1, qualDiv: 11.3, qualFactor: 1, level: 89 },
  { label: "88", progDiv: 12.8, progFactor: 1, qualDiv: 11.2, qualFactor: 1, level: 88 },
  { label: "87", progDiv: 12.7, progFactor: 1, qualDiv: 11.1, qualFactor: 1, level: 87 },
  { label: "86", progDiv: 12.6, progFactor: 1, qualDiv: 11, qualFactor: 1, level: 86 },
  { label: "85", progDiv: 12.5, progFactor: 1, qualDiv: 10.9, qualFactor: 1, level: 85 },
  { label: "84", progDiv: 12.4, progFactor: 1, qualDiv: 10.8, qualFactor: 1, level: 84 },
  { label: "83", progDiv: 12.3, progFactor: 1, qualDiv: 10.7, qualFactor: 1, level: 83 },
  { label: "82", progDiv: 12.2, progFactor: 1, qualDiv: 10.6, qualFactor: 1, level: 82 },
  { label: "81", progDiv: 12.1, progFactor: 1, qualDiv: 10.5, qualFactor: 1, level: 81 },
  { label: "80 ◆", progDiv: 14, progFactor: 1, qualDiv: 13, qualFactor: 1, level: 80 },
  { label: "80 ★★〜★★★★", progDiv: 11, progFactor: 0.8, qualDiv: 9, qualFactor: 0.7, level: 80 },
  { label: "80 ★", progDiv: 11, progFactor: 1, qualDiv: 9, qualFactor: 1, level: 80 },
  { label: "80", progDiv: 11, progFactor: 1, qualDiv: 9, qualFactor: 1, level: 80 },
  { label: "79", progDiv: 10.9, progFactor: 1, qualDiv: 8.9, qualFactor: 1, level: 79 },
  { label: "78", progDiv: 10.8, progFactor: 1, qualDiv: 8.8, qualFactor: 1, level: 78 },
  { label: "77", progDiv: 10.7, progFactor: 1, qualDiv: 8.7, qualFactor: 1, level: 77 },
  { label: "76", progDiv: 10.6, progFactor: 1, qualDiv: 8.6, qualFactor: 1, level: 76 },
  { label: "75", progDiv: 10.5, progFactor: 1, qualDiv: 8.5, qualFactor: 1, level: 75 },
  { label: "74", progDiv: 10.4, progFactor: 1, qualDiv: 8.4, qualFactor: 1, level: 74 },
  { label: "73", progDiv: 10.3, progFactor: 1, qualDiv: 8.3, qualFactor: 1, level: 73 },
  { label: "72", progDiv: 10.2, progFactor: 1, qualDiv: 8.2, qualFactor: 1, level: 72 },
  { label: "71", progDiv: 10.1, progFactor: 1, qualDiv: 8.1, qualFactor: 1, level: 71 },
  { label: "70 ★★〜★★★★", progDiv: 9, progFactor: 0.8, qualDiv: 7, qualFactor: 0.7, level: 70 },
  { label: "70 ★", progDiv: 9, progFactor: 1, qualDiv: 7, qualFactor: 1, level: 70 },
  { label: "70", progDiv: 9, progFactor: 1, qualDiv: 7, qualFactor: 1, level: 70 },
  { label: "69", progDiv: 8.9, progFactor: 1, qualDiv: 6.8, qualFactor: 1, level: 69 },
  { label: "68", progDiv: 8.8, progFactor: 1, qualDiv: 6.8, qualFactor: 1, level: 68 },
  { label: "67", progDiv: 8.7, progFactor: 1, qualDiv: 6.8, qualFactor: 1, level: 67 },
  { label: "66", progDiv: 8.6, progFactor: 1, qualDiv: 6.6, qualFactor: 1, level: 66 },
  { label: "65", progDiv: 8.5, progFactor: 1, qualDiv: 6.6, qualFactor: 1, level: 65 },
  { label: "64", progDiv: 8.4, progFactor: 1, qualDiv: 6.5, qualFactor: 1, level: 64 },
  { label: "63", progDiv: 8.3, progFactor: 1, qualDiv: 6.4, qualFactor: 1, level: 63 },
  { label: "62", progDiv: 8.2, progFactor: 1, qualDiv: 6.1, qualFactor: 1, level: 62 },
  { label: "61", progDiv: 8.1, progFactor: 1, qualDiv: 5.8, qualFactor: 1, level: 61 },
  { label: "60 ★★〜★★★★", progDiv: 7, progFactor: 0.8, qualDiv: 5, qualFactor: 0.7, level: 60 },
  { label: "60 ★", progDiv: 7, progFactor: 1, qualDiv: 5, qualFactor: 1, level: 60 },
  { label: "60", progDiv: 7, progFactor: 1, qualDiv: 5, qualFactor: 1, level: 60 },
  { label: "59", progDiv: 6.9, progFactor: 1, qualDiv: 4.9, qualFactor: 1, level: 59 },
  { label: "58", progDiv: 6.8, progFactor: 1, qualDiv: 4.8, qualFactor: 1, level: 58 },
  { label: "57", progDiv: 6.7, progFactor: 1, qualDiv: 4.7, qualFactor: 1, level: 57 },
  { label: "56", progDiv: 6.6, progFactor: 1, qualDiv: 4.6, qualFactor: 1, level: 56 },
  { label: "55", progDiv: 6.5, progFactor: 1, qualDiv: 4.5, qualFactor: 1, level: 55 },
  { label: "54", progDiv: 6.4, progFactor: 1, qualDiv: 4.4, qualFactor: 1, level: 54 },
  { label: "53", progDiv: 6.3, progFactor: 1, qualDiv: 4.3, qualFactor: 1, level: 53 },
  { label: "52", progDiv: 6.2, progFactor: 1, qualDiv: 4.3, qualFactor: 1, level: 52 },
  { label: "51", progDiv: 6.1, progFactor: 1, qualDiv: 3.9, qualFactor: 1, level: 51 },
  { label: "50 ★★〜★★★★", progDiv: 5, progFactor: 0.8, qualDiv: 3, qualFactor: 0.7, level: 50 },
  { label: "50 ★", progDiv: 5, progFactor: 1, qualDiv: 3, qualFactor: 1, level: 50 },
  { label: "50以下", progDiv: 5, progFactor: 1, qualDiv: 3, qualFactor: 1, level: 50 },
];

// Stat profile defaults: base stats start blank (0 = not entered yet;
// the inputs show round-number examples as placeholders) so a first
// visit never presents someone else's gear as the user's own. The
// food / medicine effects are the current patch's HQ values —
// 食事 アリペブレHQ: CP +26% (cap 100), 加工精度 +5% (cap 115);
// 薬品 魔匠の薬液HQ: CP +7% (cap 27) — editable in the UI when a patch
// supersedes them. 深掘りモード / 積極評価 default on (best result
// first); grouping defaults to 中規模優先.
export const DEFAULT_PROFILE: Profile = {
  baseCp: 0,
  baseCraftsmanship: 0,
  baseControl: 0,
  classLevel: 100,
  food: {
    name: "アリペブレHQ",
    cpPercent: 26,
    cpCap: 100,
    craftsmanshipPercent: 0,
    craftsmanshipCap: 0,
    controlPercent: 5,
    controlCap: 115,
  },
  medicine: {
    name: "魔匠の薬液HQ",
    cpPercent: 7,
    cpCap: 27,
    craftsmanshipPercent: 0,
    craftsmanshipCap: 0,
    controlPercent: 0,
    controlCap: 0,
  },
  foodOn: false,
  medicineOn: false,
  macroSplitSeOn: false,
  deepSearchOn: true,
  aggressiveEvalOn: true,
  groupingStrategy: "mid",
  parallelBoostOn: false,
  foodProposalOn: false,
  certifyOn: false,
  autoMaxSteps: 30,
  sharedTailOverrunOn: false,
  sharedTailOverrunCount: 2,
  sharedMaxStepDiffOn: false,
  sharedMaxStepDiffCount: 3,
};
