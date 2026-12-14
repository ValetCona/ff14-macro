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

const smallBtnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-2 py-1 text-xs text-[var(--text)] disabled:opacity-40";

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
        <h2 className="text-base font-bold">
          {title}
          {chunks.length > 1 && `（${chunks.length}個に分割／1マクロ15行まで）`}
        </h2>
        <span className="flex items-center gap-2">
          <input
            id={`${idPrefix}-macro-split-se`}
            type="checkbox"
            checked={splitSeOn}
            onChange={(e) => onSplitSeChange(e.target.checked)}
          />
          <label
            htmlFor={`${idPrefix}-macro-split-se`}
            className="text-sm font-bold"
          >
            マクロ分割SE（効果音）
          </label>
        </span>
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
            className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-alt)] p-2 font-mono text-sm text-[var(--text)]"
            rows={chunkLines.length}
            readOnly
            value={chunkLines.join("\n")}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      ))}
    </section>
  );
}
