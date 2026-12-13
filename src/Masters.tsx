import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FIELDS } from "./fields";
import { Note } from "./Note";

type State = ApiResponse<typeof api, "getState">;
export type SkillRow = State["skills"][number];
export type DifficultyRow = State["difficulties"][number];

const CATEGORIES = ["作業", "加工", "バフ", "耐久回復", "その他"];

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)] num";
const btnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-50";
const primaryBtnCls =
  "rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)] disabled:opacity-50";

interface SkillDraft {
  name: string;
  category: string;
  progressEff: string;
  qualityEff: string;
  durability: string;
  fullRestore: boolean;
  cp: string;
  inner: string;
  waitSeconds: string;
}

function toSkillDraft(s: SkillRow): SkillDraft {
  return {
    name: s.name,
    category: s.category,
    progressEff: String(s.progressEff),
    qualityEff: String(s.qualityEff),
    durability: String(s.durability),
    fullRestore: s.fullRestore,
    cp: String(s.cp),
    inner: String(s.inner),
    waitSeconds: String(s.waitSeconds),
  };
}

export function SkillsEditor({ initial }: { initial: SkillRow[] }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<SkillDraft[]>(() => initial.map(toSkillDraft));
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["state"] });

  const save = useMutation({
    mutationFn: async () => {
      const skills = rows.map((r) => ({
        name: r.name.trim(),
        category: r.category,
        progressEff: Number(r.progressEff),
        qualityEff: Number(r.qualityEff),
        durability: r.fullRestore ? 0 : Number(r.durability),
        fullRestore: r.fullRestore,
        cp: Math.trunc(Number(r.cp)),
        inner: Math.trunc(Number(r.inner)),
        waitSeconds: Number(r.waitSeconds),
      }));
      if (skills.some((s) => !s.name)) throw new Error("スキル名が空の行があります");
      if (
        skills.some(
          (s) =>
            Number.isNaN(s.progressEff) ||
            Number.isNaN(s.qualityEff) ||
            Number.isNaN(s.durability) ||
            Number.isNaN(s.cp) ||
            Number.isNaN(s.inner) ||
            Number.isNaN(s.waitSeconds),
        )
      ) {
        throw new Error("数値でない入力があります");
      }
      if (skills.some((s) => s.waitSeconds < 0 || s.waitSeconds > 60)) {
        throw new Error("waitは0〜60秒で入力してください");
      }
      const names = skills.map((s) => s.name);
      if (new Set(names).size !== names.length)
        throw new Error("スキル名が重複しています");
      return api.saveSkills({ skills });
    },
    onSuccess: () => {
      setNotice("保存しました");
      void invalidate();
    },
    onError: (e) => setNotice(`保存できませんでした: ${e.message}`),
  });

  const reset = useMutation({
    mutationFn: async () => {
      await api.resetSkills({});
      return api.getState({});
    },
    onSuccess: (fresh) => {
      setRows(fresh.skills.map(toSkillDraft));
      setConfirmReset(false);
      setNotice("初期値に戻しました");
      void invalidate();
    },
    onError: (e) => setNotice(`リセットできませんでした: ${e.message}`),
  });

  const update = (i: number, patch: Partial<SkillDraft>) =>
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <section aria-label="スキルマスタ">
      <Note label="スキルマスタの注釈" className="mb-3">
        耐久は消費量（マイナスは回復量）。
        「全回復」にチェックしたスキルは残り耐久＝初期耐久（上限）になります。
        wait（秒）はマクロテキストの&lt;wait.X&gt;に使う秒数で、自動構築「実行時間最小」の
        時間見積もりに使います（初期値は作業／加工／耐久回復が3秒、バフ／その他が2秒。ただし匠の絶技・クイックイノベーション・経過観察・秘訣・一心不乱は3秒）。
        バフの付与・消費や使用条件の警告（確信／ヴェネレーション／イノベーション／
        グレートストライド／マニピュレーション／倹約／長期倹約／匠の絶技／
        クイックイノベーション／一心不乱／最終確認／設計変更／
        コスモステディハンド／秘訣のCP回復／
        匠の早業／ビエルゴの祝福の効率計算／中級加工・上級加工のコンボ時CP18／
        洗練加工のコンボ時インナークワイエット+1）はスキル名で判定するので、
        これらの名前を変えると、その判定は働かなくなります。中級加工・上級加工のCPは
        コンボでない時の値、洗練加工のインナークワイエット増加量はコンボでない時の値を入れてください。
      </Note>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--dim)]">
              <th className="py-2 pr-2 font-medium">スキル名</th>
              <th className="py-2 pr-2 font-medium">分類</th>
              <th className="py-2 pr-2 font-medium">作業効率</th>
              <th className="py-2 pr-2 font-medium">加工効率</th>
              <th className="py-2 pr-2 font-medium">耐久消費</th>
              <th className="py-2 pr-2 font-medium">全回復</th>
              <th className="py-2 pr-2 font-medium">CP</th>
              <th className="py-2 pr-2 font-medium">インナークワイエット</th>
              <th className="py-2 pr-2 font-medium">wait（秒）</th>
              <th className="py-2 font-medium" aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-[var(--border)]">
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${i + 1}行目のスキル名`}
                    className={`${inputCls} min-w-40`}
                    value={r.name}
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <select
                    aria-label={`${r.name || i + 1}の分類`}
                    className={`${inputCls} min-w-24`}
                    value={r.category}
                    onChange={(e) => update(i, { category: e.target.value })}
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                    {!CATEGORIES.includes(r.category) && (
                      <option value={r.category}>{r.category}</option>
                    )}
                  </select>
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${r.name}の作業効率`}
                    className={inputCls}
                    inputMode="decimal"
                    value={r.progressEff}
                    onChange={(e) => update(i, { progressEff: e.target.value })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${r.name}の加工効率`}
                    className={inputCls}
                    inputMode="decimal"
                    value={r.qualityEff}
                    onChange={(e) => update(i, { qualityEff: e.target.value })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${r.name}の耐久消費`}
                    className={inputCls}
                    inputMode="decimal"
                    disabled={r.fullRestore}
                    value={r.fullRestore ? "" : r.durability}
                    placeholder={r.fullRestore ? "全回復" : undefined}
                    onChange={(e) => update(i, { durability: e.target.value })}
                  />
                </td>
                <td className="py-1 pr-2 text-center">
                  <input
                    type="checkbox"
                    aria-label={`${r.name}は全回復`}
                    className="h-5 w-5"
                    checked={r.fullRestore}
                    onChange={(e) => update(i, { fullRestore: e.target.checked })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${r.name}のCP`}
                    className={inputCls}
                    inputMode="numeric"
                    value={r.cp}
                    onChange={(e) => update(i, { cp: e.target.value })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${r.name}のインナークワイエット増加量`}
                    className={inputCls}
                    inputMode="numeric"
                    value={r.inner}
                    onChange={(e) => update(i, { inner: e.target.value })}
                  />
                </td>
                <td className="py-1 pr-2">
                  <input
                    {...FIELDS.saveSkills.skills.waitSeconds}
                    aria-label={`${r.name}のwait（秒）`}
                    className={inputCls}
                    inputMode="decimal"
                    value={r.waitSeconds}
                    onChange={(e) => update(i, { waitSeconds: e.target.value })}
                  />
                </td>
                <td className="py-1">
                  <button
                    type="button"
                    aria-label={`${r.name}を削除`}
                    className={btnCls}
                    onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                  >
                    削除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnCls}
          onClick={() =>
            setRows((prev) => [
              ...prev,
              {
                name: "",
                category: "加工",
                progressEff: "0",
                qualityEff: "0",
                durability: "10",
                fullRestore: false,
                cp: "0",
                inner: "0",
                waitSeconds: "3",
              },
            ])
          }
        >
          スキルを追加
        </button>
        <button
          type="button"
          className={primaryBtnCls}
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          マスタを保存
        </button>
        {confirmReset ? (
          <>
            <span className="text-sm text-[var(--bad)]">
              初期値に戻しますか？現在の編集内容は失われます。
            </span>
            <button
              type="button"
              className={btnCls}
              disabled={reset.isPending}
              onClick={() => reset.mutate()}
            >
              戻す
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={() => setConfirmReset(false)}
            >
              やめる
            </button>
          </>
        ) : (
          <button
            type="button"
            className={btnCls}
            onClick={() => setConfirmReset(true)}
          >
            初期値に戻す
          </button>
        )}
        {notice && (
          <span role="status" className="text-sm text-[var(--dim)]">
            {notice}
          </span>
        )}
      </div>
    </section>
  );
}

interface DifficultyDraft {
  label: string;
  progDiv: string;
  progFactor: string;
  qualDiv: string;
  qualFactor: string;
}

function toDifficultyDraft(d: DifficultyRow): DifficultyDraft {
  return {
    label: d.label,
    progDiv: String(d.progDiv),
    progFactor: String(d.progFactor),
    qualDiv: String(d.qualDiv),
    qualFactor: String(d.qualFactor),
  };
}

export function DifficultiesEditor({ initial }: { initial: DifficultyRow[] }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<DifficultyDraft[]>(() =>
    initial.map(toDifficultyDraft),
  );
  const [notice, setNotice] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["state"] });

  const save = useMutation({
    mutationFn: async () => {
      const difficulties = rows.map((r) => ({
        label: r.label.trim(),
        progDiv: Number(r.progDiv),
        progFactor: Number(r.progFactor),
        qualDiv: Number(r.qualDiv),
        qualFactor: Number(r.qualFactor),
      }));
      if (difficulties.some((d) => !d.label))
        throw new Error("難易度名が空の行があります");
      if (
        difficulties.some(
          (d) =>
            !(d.progDiv > 0) ||
            !(d.progFactor > 0) ||
            !(d.qualDiv > 0) ||
            !(d.qualFactor > 0),
        )
      ) {
        throw new Error("係数は0より大きい数値で入力してください");
      }
      return api.saveDifficulties({ difficulties });
    },
    onSuccess: () => {
      setNotice("保存しました");
      void invalidate();
    },
    onError: (e) => setNotice(`保存できませんでした: ${e.message}`),
  });

  const reset = useMutation({
    mutationFn: async () => {
      await api.resetDifficulties({});
      return api.getState({});
    },
    onSuccess: (fresh) => {
      setRows(fresh.difficulties.map(toDifficultyDraft));
      setConfirmReset(false);
      setNotice("初期値に戻しました");
      void invalidate();
    },
    onError: (e) => setNotice(`リセットできませんでした: ${e.message}`),
  });

  const update = (i: number, patch: Partial<DifficultyDraft>) =>
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <section aria-label="製作難易度マスタ">
      <Note label="製作難易度マスタの注釈" className="mb-3">
        「作業アクション効率：100 → 工数：X進む」のXは
        切り捨て((作業精度÷作業除数＋2)×作業係数)、
        「加工アクション効率：100 → 品質：Y上昇」のYは
        切り捨て((35＋加工精度÷加工除数)×加工係数) で計算します。出典：
        <a
          className="text-[var(--accent)] underline"
          href="https://jp.finalfantasyxiv.com/lodestone/character/24774053/blog/5413404/"
          target="_blank"
          rel="noreferrer"
        >
          クラフター数値いろいろ（Lodestone日記）
        </a>
      </Note>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--dim)]">
              <th className="py-2 pr-2 font-medium">製作難易度</th>
              <th className="py-2 pr-2 font-medium">作業除数</th>
              <th className="py-2 pr-2 font-medium">作業係数</th>
              <th className="py-2 pr-2 font-medium">加工除数</th>
              <th className="py-2 pr-2 font-medium">加工係数</th>
              <th className="py-2 font-medium" aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-[var(--border)]">
                <td className="py-1 pr-2">
                  <input
                    aria-label={`${i + 1}行目の製作難易度`}
                    className={`${inputCls} min-w-28`}
                    value={r.label}
                    onChange={(e) => update(i, { label: e.target.value })}
                  />
                </td>
                {(
                  [
                    ["progDiv", "作業除数"],
                    ["progFactor", "作業係数"],
                    ["qualDiv", "加工除数"],
                    ["qualFactor", "加工係数"],
                  ] as const
                ).map(([field, label]) => (
                  <td key={field} className="py-1 pr-2">
                    <input
                      aria-label={`${r.label}の${label}`}
                      className={inputCls}
                      inputMode="decimal"
                      value={r[field]}
                      onChange={(e) => update(i, { [field]: e.target.value })}
                    />
                  </td>
                ))}
                <td className="py-1">
                  <button
                    type="button"
                    aria-label={`${r.label}を削除`}
                    className={btnCls}
                    onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                  >
                    削除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnCls}
          onClick={() =>
            setRows((prev) => [
              ...prev,
              { label: "", progDiv: "17", progFactor: "1", qualDiv: "15", qualFactor: "1" },
            ])
          }
        >
          難易度を追加
        </button>
        <button
          type="button"
          className={primaryBtnCls}
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          マスタを保存
        </button>
        {confirmReset ? (
          <>
            <span className="text-sm text-[var(--bad)]">
              初期値に戻しますか？現在の編集内容は失われます。
            </span>
            <button
              type="button"
              className={btnCls}
              disabled={reset.isPending}
              onClick={() => reset.mutate()}
            >
              戻す
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={() => setConfirmReset(false)}
            >
              やめる
            </button>
          </>
        ) : (
          <button
            type="button"
            className={btnCls}
            onClick={() => setConfirmReset(true)}
          >
            初期値に戻す
          </button>
        )}
        {notice && (
          <span role="status" className="text-sm text-[var(--dim)]">
            {notice}
          </span>
        )}
      </div>
    </section>
  );
}
