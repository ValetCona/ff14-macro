// HQ food / medicine presets (as of 2026-12-18), shared by the
// reverse-calculation combination check and the item picker in the
// status section. Badges say in one word why each item is listed.
export interface EffectPreset {
  name: string;
  cp: { percent: number; cap: number } | null;
  craftsmanship: { percent: number; cap: number } | null;
  control: { percent: number; cap: number } | null;
  badges: string[];
}

export const FOOD_PRESETS: EffectPreset[] = [
  {
    name: "アリペブレHQ",
    cp: { percent: 26, cap: 100 },
    craftsmanship: null,
    control: { percent: 5, cap: 115 },
    badges: ["最新", "CP最大"],
  },
  {
    name: "セビーチェHQ",
    cp: { percent: 26, cap: 96 },
    craftsmanship: { percent: 5, cap: 150 },
    control: null,
    badges: ["最新", "CP＋作業"],
  },
  {
    name: "ハピネスジュースHQ",
    cp: { percent: 10, cap: 32 },
    craftsmanship: { percent: 9, cap: 183 },
    control: null,
    badges: ["作業最大"],
  },
  {
    name: "ジャイアントタラモサラータHQ",
    cp: null,
    craftsmanship: { percent: 5, cap: 77 },
    control: { percent: 9, cap: 165 },
    badges: ["加工最大", "作業＋加工"],
  },
  {
    // Older 作業精度+加工精度 food, kept alongside タラモサラータ
    // at the user's wish (持ち合わせ用); helps when CP is plentiful.
    name: "ラセットポポトグラタンHQ",
    cp: null,
    craftsmanship: { percent: 5, cap: 66 },
    control: { percent: 9, cap: 147 },
    badges: ["旧", "作業＋加工"],
  },
];

export const MEDICINE_PRESETS: EffectPreset[] = [
  {
    name: "魔匠の薬液HQ",
    cp: { percent: 7, cap: 27 },
    craftsmanship: null,
    control: null,
    badges: ["最新", "CP"],
  },
  {
    name: "名匠の薬液HQ",
    cp: null,
    craftsmanship: { percent: 3, cap: 63 },
    control: null,
    badges: ["最新", "作業"],
  },
  {
    name: "巨匠の薬液HQ",
    cp: null,
    craftsmanship: null,
    control: { percent: 3, cap: 63 },
    badges: ["最新", "加工"],
  },
];
