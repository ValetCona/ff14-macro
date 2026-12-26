// Macro text (copy-paste area), shared by the manual tab (the edited
// steps) and the auto-build tab (the selected search result). Split into
// 15-line macros (the in-game limit); with マクロ分割SE on, each chunk
// (the last one included) ends with an /echo sound-effect line and chunks
// hold at most 14 skill lines so the SE line still fits within 15. The
// SE switch state is a saved global preference owned by App.

import { useRef, useState, type Ref } from "react";
import type { SkillDef } from "./calc";
import { copyText } from "./clipboard";
import { Note } from "./Note";
import { Dropdown } from "./Dropdown";

const inputCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]";

const smallBtnCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface-alt)] px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--bg)] disabled:opacity-40";

// Wait values come from the skill master and may be fractional (e.g. 2.5);
// trim floating-point noise for <wait.X> and time displays.
export function formatSeconds(seconds: number): string {
  return String(Math.round(seconds * 100) / 100);
}

/** Macro command lines split into 15-line chunks (14 skill lines plus
 *  the /echo SE line when マクロ分割SE is on). Shared with the
 *  Lodestone diary template so both always show the same macro text. */
export function buildMacroChunks(
  steps: string[],
  skills: SkillDef[],
  splitSeOn: boolean,
): string[][] {
  const lines = steps
    .filter((s) => s !== "")
    .map((name) => {
      const skill = skills.find((s) => s.name === name);
      // <wait.X> from the skill master; unknown skills keep wait.2.
      const wait = formatSeconds(skill ? skill.waitSeconds : 2);
      // コスモステディハンド is duty action 2 in macro text.
      const macroName =
        name === "コスモステディハンド" ? "コンテンツアクション2" : name;
      return `/ac ${macroName} <wait.${wait}>`;
    });
  const chunkSize = splitSeOn ? 14 : 15;
  const chunks: string[][] = [];
  for (let i = 0; i < lines.length; i += chunkSize) {
    chunks.push(lines.slice(i, i + chunkSize));
  }
  if (splitSeOn) {
    chunks.forEach((chunk, ci) => {
      chunk.push(
        ci === chunks.length - 1 ? "/echo 終了 <se.7>" : "/echo 次へ <se.7>",
      );
    });
  }
  return chunks;
}

export function MacroTextSection({
  idPrefix,
  title,
  steps,
  skills,
  splitSeOn,
  onSplitSeChange,
  emptyText,
  sourceLabel,
  sectionRef,
  highlighted,
}: {
  /** Unique per tab so both tabs can stay mounted without duplicate ids. */
  idPrefix: string;
  title: string;
  steps: string[];
  skills: SkillDef[];
  splitSeOn: boolean;
  onSplitSeChange: (on: boolean) => void;
  emptyText: string;
  /** Which result the steps came from (auto-build copy area). */
  sourceLabel?: string;
  /** Lets the manual tab scroll here from the share-loaded notice. */
  sectionRef?: Ref<HTMLElement>;
  /** Brief glow right after that in-page jump (see theme.css). */
  highlighted?: boolean;
}) {
  // Per-chunk feedback shown next to the button that was pressed (a notice
  // below the last chunk is off-screen when copying an earlier chunk).
  const [copyNotice, setCopyNotice] = useState<{
    index: number;
    ok: boolean;
    text: string;
  } | null>(null);
  const textareaRefs = useRef<(HTMLTextAreaElement | null)[]>([]);

  const chunks = buildMacroChunks(steps, skills, splitSeOn);

  const copyChunk = async (chunkLines: string[], index: number) => {
    const result = await copyText(
      chunkLines.join("\n"),
      textareaRefs.current[index],
    );
    setCopyNotice(
      result === "copied"
        ? { index, ok: true, text: "コピーしました" }
        : {
            index,
            ok: false,
            text: "全選択しました。Ctrl+C（⌘+C）でコピーしてください",
          },
    );
  };

  return (
    <section
      ref={sectionRef}
      id={`${idPrefix}-macro-text`}
      aria-label={title}
      className={`mt-6 scroll-mt-3 rounded-lg${
        highlighted ? " jump-highlight" : ""
      }`}
    >
      <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="text-[13px] font-bold text-[var(--dim)]">
          {title}
          {chunks.length > 1 && `（${chunks.length}個に分割／1マクロ15行まで）`}
        </h2>
        {/* One switch for the whole macro text (DESIGN.md §11 #6):
            the setting's unit is the copy-paste area as a whole, not
            each 15-line frame. A switch is a legitimate --radius-full
            use (the shape itself carries the meaning). */}
        <button
          type="button"
          role="switch"
          id={`${idPrefix}-macro-split-se`}
          aria-checked={splitSeOn}
          onClick={() => onSplitSeChange(!splitSeOn)}
          className="flex items-center gap-2"
        >
          <span
            aria-hidden="true"
            className={`relative h-6 w-11 flex-none rounded-full transition-colors ${
              splitSeOn
                ? "bg-[var(--accent)]"
                : "border border-[var(--border-strong)] bg-[var(--surface-alt)]"
            }`}
          >
            <span
              className={`absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full transition-all ${
                splitSeOn
                  ? "left-[22px] bg-[var(--on-accent)]"
                  : "left-[2px] bg-[var(--dim)]"
              }`}
            />
          </span>
          <span className="text-sm font-bold">マクロ分割SE（効果音）</span>
        </button>
      </div>
      {sourceLabel && chunks.length > 0 && (
        <p className="mb-1 text-sm text-[var(--dim)]">{sourceLabel}</p>
      )}
      <Note label="マクロ分割SE（効果音）の仕様" className="mb-2">
        オンにすると、各マクロの末尾に効果音を鳴らす「/echo 次へ
        &lt;se.7&gt;」（最後のマクロは「/echo 終了
        &lt;se.7&gt;」）を追加し、効果音の行を含めて15行以内になるよう分割します。設定は保存され、手動構築・自動構築で共通です。
      </Note>
      {chunks.length === 0 && (
        <p className="text-sm text-[var(--dim)]">{emptyText}</p>
      )}
      {chunks.map((chunkLines, ci) => (
        <div key={ci} className="mb-3">
          <div className="mb-1 flex items-center gap-2">
            <span className="text-sm font-bold">
              マクロ{ci + 1}（{chunkLines.length}行）
            </span>
            <button
              type="button"
              className={smallBtnCls}
              onClick={() => void copyChunk(chunkLines, ci)}
            >
              コピー
            </button>
            {copyNotice?.index === ci && (
              <span
                role="status"
                className={`text-sm ${copyNotice.ok ? "text-[var(--good)]" : "text-[var(--warn)]"}`}
              >
                {copyNotice.text}
              </span>
            )}
          </div>
          <textarea
            ref={(el) => {
              textareaRefs.current[ci] = el;
            }}
            aria-label={`マクロ${ci + 1}のテキスト`}
            className="w-full overflow-x-auto whitespace-pre rounded-[var(--radius-sm)] border-[1.5px] border-[var(--border-strong)] bg-[var(--surface)] p-3 font-mono text-[12.5px] leading-[1.7] text-[var(--text)]"
            rows={chunkLines.length}
            wrap="off"
            readOnly
            value={chunkLines.join("\n")}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      ))}
    </section>
  );
}

/** 製作計画 for the macro in the copy-paste area: total time for N
 *  crafts and how many fit in one food / medicine duration. The
 *  per-cycle overhead (製作開始 press to next 製作開始 available,
 *  minus macro execution) defaults to 4s from a measured mean of
 *  about 3.7s (2026-12-18) and is adjustable. Food duration takes
 *  the カンパニーアクション 食事効果時間延長 grade and a refill
 *  (継ぎ足し, doubling) into account; medicine is 15 minutes. */
export function ProductionPlan({
  steps,
  skills,
}: {
  steps: string[];
  skills: SkillDef[];
}) {
  const [count, setCount] = useState("10");
  const [overhead, setOverhead] = useState("4");
  const [extension, setExtension] = useState("0");
  const [refill, setRefill] = useState(false);
  const byName = new Map(skills.map((sk) => [sk.name, sk]));
  const macroSeconds = steps.reduce(
    (sum, name) => sum + (byName.get(name)?.waitSeconds ?? 2),
    0,
  );
  const overheadSeconds = Math.max(0, Number(overhead) || 0);
  const cycleSeconds = macroSeconds + overheadSeconds;
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const totalSeconds = n * cycleSeconds;
  const foodMinutes = (30 + Number(extension)) * (refill ? 2 : 1);
  const perFood = Math.floor((foodMinutes * 60) / cycleSeconds);
  const perMedicine = Math.floor((15 * 60) / cycleSeconds);
  const fmtDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const sec = Math.round(seconds % 60);
    return m > 0 ? `約${m}分${sec}秒` : `約${sec}秒`;
  };
  return (
    <section aria-label="製作計画" className="mt-6">
      <details>
        <summary className="cursor-pointer text-[13px] font-bold text-[var(--dim)]">
          製作計画
        </summary>
        <div className="num mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="flex items-center gap-1">
            回数
            <input
              type="number"
              min={0}
              className={`${inputCls} w-20`}
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-1">
            製作間インターバル（秒）
            <input
              type="number"
              min={0}
              step="0.5"
              className={`${inputCls} w-20`}
              value={overhead}
              onChange={(e) => setOverhead(e.target.value)}
            />
          </label>
          <span className="flex items-center gap-1">
            食事効果時間延長
            <Dropdown
              ariaLabel="食事効果時間延長"
              fieldClassName="px-2 py-1 text-sm"
              listSize="sm"
              value={extension}
              onChange={setExtension}
              options={[
                { value: "0", label: "なし" },
                { value: "5", label: "Ⅰ（+5分）" },
                { value: "10", label: "Ⅱ（+10分）" },
                { value: "15", label: "Ⅲ（+15分）" },
              ]}
            />
          </span>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={refill}
              onChange={(e) => setRefill(e.target.checked)}
            />
            食事を継ぎ足す（2倍）
          </label>
        </div>
        <p className="mt-1 text-xs text-[var(--dim)]">
          製作間インターバルの初期値は4秒です。
        </p>
        {/* Results as label / value rows divided by hairlines, so
            the figures scan instead of running together as plain
            text (2026-12-26, user request). Same facts, same
            order as the plain list this replaces. */}
        <dl className="num mt-2 text-sm">
          <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border-subtle)] py-1.5">
            <dt className="shrink-0 text-[var(--dim)]">1回あたり</dt>
            <dd className="text-right">
              <strong>{formatSeconds(cycleSeconds)}秒</strong>
              <span className="text-[var(--dim)]">
                （マクロ実行 {formatSeconds(macroSeconds)}秒＋インターバル{" "}
                {formatSeconds(overheadSeconds)}秒）
              </span>
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border-subtle)] py-1.5">
            <dt className="shrink-0 text-[var(--dim)]">{n}回</dt>
            <dd className="text-right">
              <strong>{fmtDuration(totalSeconds)}</strong>
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border-subtle)] py-1.5">
            <dt className="shrink-0 text-[var(--dim)]">食事・薬品</dt>
            <dd className="text-right">
              食事1回分（{foodMinutes}分）で <strong>{perFood}回</strong>
              ／薬品1回分（15分）で <strong>{perMedicine}回</strong>
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}
