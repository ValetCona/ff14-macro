// HQ food / medicine presets (as of 2026-12-18), shared by the
// reverse-calculation combination check and the item picker in the
// status section. Badges mark which stats each item raises; the
// highest cap per stat (and 最新, the highest item level) is
// highlighted.
export interface EffectPreset {
  name: string;
  cp: { percent: number; cap: number } | null;
  craftsmanship: { percent: number; cap: number } | null;
  control: { percent: number; cap: number } | null;
  badges: { label: string; highlight?: boolean }[];
}

export const FOOD_PRESETS: EffectPreset[] = [
  {
    name: "アリペブレHQ",
    cp: { percent: 26, cap: 100 },
    craftsmanship: null,
    control: { percent: 5, cap: 115 },
    badges: [{ label: "最新", highlight: true }, { label: "CP", highlight: true }, { label: "加工精度" }],
  },
  {
    name: "セビーチェHQ",
    cp: { percent: 26, cap: 96 },
    craftsmanship: { percent: 5, cap: 150 },
    control: null,
    badges: [{ label: "CP" }, { label: "作業精度" }],
  },
  {
    name: "ハピネスジュースHQ",
    cp: { percent: 10, cap: 32 },
    craftsmanship: { percent: 9, cap: 183 },
    control: null,
    badges: [{ label: "CP" }, { label: "作業精度", highlight: true }],
  },
  {
    name: "ジャイアントタラモサラータHQ",
    cp: null,
    craftsmanship: { percent: 5, cap: 77 },
    control: { percent: 9, cap: 165 },
    badges: [{ label: "作業精度" }, { label: "加工精度", highlight: true }],
  },
  {
    // Older 作業精度+加工精度 food, kept alongside タラモサラータ
    // at the user's wish (持ち合わせ用); helps when CP is plentiful.
    name: "ラセットポポトグラタンHQ",
    cp: null,
    craftsmanship: { percent: 5, cap: 66 },
    control: { percent: 9, cap: 147 },
    badges: [{ label: "作業精度" }, { label: "加工精度" }],
  },
];

export const MEDICINE_PRESETS: EffectPreset[] = [
  {
    name: "魔匠の薬液HQ",
    cp: { percent: 7, cap: 27 },
    craftsmanship: null,
    control: null,
    badges: [{ label: "CP" }],
  },
  {
    name: "名匠の薬液HQ",
    cp: null,
    craftsmanship: { percent: 3, cap: 63 },
    control: null,
    badges: [{ label: "作業精度" }],
  },
  {
    name: "巨匠の薬液HQ",
    cp: null,
    craftsmanship: null,
    control: { percent: 3, cap: 63 },
    badges: [{ label: "加工精度" }],
  },
];
