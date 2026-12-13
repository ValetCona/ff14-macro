// Input limits mirroring the validation schemas in api.ts (the Space
// version derives these from its server action schemas at build
// time). Spread onto the matching <input> so the page and the stored
// data cannot disagree about what is acceptable.

type FieldAttrs = Record<string, string | number | boolean | undefined>;

const text = (maxLength: number): FieldAttrs => ({ maxLength });
const int = (min: number, max: number): FieldAttrs => ({
  min,
  max,
  step: 1,
});
const num = (min: number, max: number): FieldAttrs => ({ min, max });

const effectFields = {
  name: text(40),
  cpPercent: num(0, 100),
  cpCap: int(0, 9999),
  craftsmanshipPercent: num(0, 100),
  craftsmanshipCap: int(0, 9999),
  controlPercent: num(0, 100),
  controlCap: int(0, 9999),
};

export const FIELDS = {
  saveMacro: {
    name: text(80),
    cp: int(0, 9999),
    craftsmanship: int(0, 99999),
    control: int(0, 99999),
  },
  saveStatProfile: {
    food: effectFields,
    medicine: effectFields,
  },
  saveRecipeSet: {
    name: text(80),
    items: {
      name: text(80),
      durabilityMax: int(0, 999),
      requiredProgress: int(0, 999999),
      requiredQuality: int(0, 999999),
      initialQuality: int(0, 999999),
    },
  },
  saveSkills: {
    skills: {
      waitSeconds: num(0, 60),
    },
  },
};
