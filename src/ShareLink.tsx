// 「共有リンクをコピー」 and 「Xにポスト」 buttons, shared by the
// manual tab (the macro being edited) and the auto-build copy-paste
// area (the result shown there). The link carries the whole snapshot
// in its hash fragment (see share.ts); opening it shows the macro in
// the manual tab as an unsaved new macro. The copied length is
// reported next to the button so the user can judge whether it fits
// where they want to paste it (a URL shortener layer can come later).
// 「Xにポスト」 opens X's compose screen in a new tab with a terse
// summary (macro name, recipe specs, required stats from the reverse
// calculation) and the share link prefilled; no length trimming is
// done here — if the name makes it overflow, the user edits it down
// in the compose screen. The button mimics X's official Share
// Button look (black pill, white X logo + "Post", wording kept as
// the official one) without loading the official widget JS; the
// link target stays the plain intent URL.

import { useEffect, useRef, useState } from "react";
import {
  reverseRequirements,
  type DifficultyDef,
  type SkillDef,
} from "./calc";
import { copyText } from "./clipboard";
import { Note } from "./Note";
import { buildShareUrl, type ShareSnapshot } from "./share";

const btnCls =
  "rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] hover:bg-[var(--surface-alt)] disabled:opacity-50";

// X official Share Button look: black pill, white bold "Post" with
// the X logo. The pale border in dark mode keeps the black pill
// distinguishable from the dark surface.
const xBtnCls =
  "inline-flex min-h-9 items-center gap-1.5 rounded-full border border-black bg-black px-4 py-1.5 text-sm font-bold text-white hover:bg-[#272c30] disabled:opacity-50 dark:border-white/30";

function XLogo() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="currentColor"
    >
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z" />
    </svg>
  );
}

// Food/medicine bonus: percent of the base stat, floored, capped.
// Mirrors statBonus in App.tsx (each effect computed from the base
// stat and summed); duplicated here because the snapshot alone
// carries everything the post text needs.
function statBonus(base: number, percent: number, cap: number): number {
  if (!base || !percent || !cap) return 0;
  return Math.min(cap, Math.floor((base * percent) / 100));
}

/** Effective stats (base + food/medicine when on) for the post text.
 *  A stat that was never entered stays null so the text can say
 *  未入力 instead of inventing a 0. */
function effectiveStats(s: ShareSnapshot): {
  cp: number | null;
  craftsmanship: number | null;
  control: number | null;
} {
  const eff = (
    base: number | null,
    foodPercent: number,
    foodCap: number,
    medicinePercent: number,
    medicineCap: number,
  ): number | null =>
    base === null
      ? null
      : base +
        (s.foodOn ? statBonus(base, foodPercent, foodCap) : 0) +
        (s.medicineOn ? statBonus(base, medicinePercent, medicineCap) : 0);
  return {
    cp: eff(
      s.cp,
      s.food.cpPercent,
      s.food.cpCap,
      s.medicine.cpPercent,
      s.medicine.cpCap,
    ),
    craftsmanship: eff(
      s.craftsmanship,
      s.food.craftsmanshipPercent,
      s.food.craftsmanshipCap,
      s.medicine.craftsmanshipPercent,
      s.medicine.craftsmanshipCap,
    ),
    control: eff(
      s.control,
      s.food.controlPercent,
      s.food.controlCap,
      s.medicine.controlPercent,
      s.medicine.controlCap,
    ),
  };
}

/** Required-stats line from the reverse calculation, in the form
 *  必要CPxxx～／作業精度xxxx～xxxx／加工精度xxxx～ (the reader sees
 *  at a glance which stats can run this macro, unlike the stats it
 *  was calculated with). 作業精度 carries an upper bound only when
 *  going above it would complete the item before the quality phase
 *  ends （品質作業の途中で完成）; with no such bound it is xxxx～.
 *  必要初期品質 is appended when some HQ initial quality is needed.
 *  Null when the reverse calculation cannot produce both ranges
 *  (no steps, unknown difficulty, missing recipe specs, unreachable
 *  progress/quality, or a craftsmanship range that is empty) — the
 *  caller then falls back to the effective-stats line. */
function requiredStatsLine(
  snapshot: ShareSnapshot,
  skills: SkillDef[],
  difficulties: DifficultyDef[],
): string | null {
  if (!snapshot.steps.some((s) => s !== "")) return null;
  const difficulty = difficulties.find((d) => d.label === snapshot.recipeLevel);
  if (!difficulty) return null;
  const eff = effectiveStats(snapshot);
  const reverse = reverseRequirements(
    {
      cp: eff.cp ?? 0,
      craftsmanship: eff.craftsmanship ?? 0,
      control: eff.control ?? 0,
      durabilityMax: snapshot.durabilityMax || null,
      requiredProgress: snapshot.requiredProgress,
      requiredQuality: snapshot.requiredQuality,
      cosmicSteadyHandAllowed: snapshot.cosmicSteadyHandAllowed,
    },
    difficulty,
    skills,
    snapshot.steps,
    { initialQuality: snapshot.initialQuality },
  );
  const craft = reverse.craftsmanship;
  const control = reverse.control;
  if (!craft || !control) return null;
  if (craft.max !== null && craft.max < craft.min) return null;
  const craftText =
    craft.max === null
      ? `作業精度${craft.min}～`
      : `作業精度${craft.min}～${craft.max}`;
  let line = `必要CP${reverse.cpRequired}～／${craftText}／加工精度${control.min}～`;
  if (control.initialQualityNeeded > 0) {
    line += `／必要初期品質${control.initialQualityNeeded}`;
  }
  return line;
}

/** Prefilled X post body: macro name, recipe specs, required stats
 *  (reverse calculation; effective stats as fallback), blank line,
 *  share link. Labels carry no space before the value
 *  (耐久80／必要工数4500…), and 耐久 uses the game's own term. */
export function xPostText(
  snapshot: ShareSnapshot,
  shareUrl: string,
  skills: SkillDef[],
  difficulties: DifficultyDef[],
): string {
  const spec = (value: number | null): string =>
    value === null ? "未入力" : String(value);
  const eff = effectiveStats(snapshot);
  const statsLine =
    requiredStatsLine(snapshot, skills, difficulties) ??
    `CP${spec(eff.cp)}／作業精度${spec(eff.craftsmanship)}／加工精度${spec(eff.control)}`;
  return [
    snapshot.name.trim() || "無題マクロ",
    `耐久${spec(snapshot.durabilityMax)}／必要工数${spec(snapshot.requiredProgress)}／最大品質${spec(snapshot.requiredQuality)}／初期品質${snapshot.initialQuality ?? 0}`,
    statsLine,
    "",
    shareUrl,
  ].join("\n");
}

export function ShareLinkButton({
  idPrefix,
  snapshot,
  skills,
  difficulties,
  disabled = false,
}: {
  /** Unique per tab so both tabs can stay mounted without duplicate ids. */
  idPrefix: string;
  /** Snapshot to share; null disables the buttons (nothing to share). */
  snapshot: ShareSnapshot | null;
  /** Skill / difficulty masters, for the reverse calculation in the
   *  X post text. */
  skills: SkillDef[];
  difficulties: DifficultyDef[];
  disabled?: boolean;
}) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // Fallback selection target when the clipboard API is unavailable:
  // the generated URL is shown in a readonly field for manual copy.
  const [fallbackUrl, setFallbackUrl] = useState("");
  const fallbackRef = useRef<HTMLInputElement | null>(null);

  // The X compose URL is precomputed whenever the snapshot content
  // changes so 「Xにポスト」 can be a plain link: building the share
  // URL is async (compression), and window.open after an await gets
  // popup-blocked in some browsers. The parent rebuilds the snapshot
  // object every render, so the effect keys on its JSON instead.
  const snapshotKey = snapshot ? JSON.stringify(snapshot) : null;
  const [postHref, setPostHref] = useState<string | null>(null);
  useEffect(() => {
    if (!snapshot) {
      setPostHref(null);
      return;
    }
    let cancelled = false;
    buildShareUrl(snapshot)
      .then((url) => {
        if (!cancelled) {
          setPostHref(
            `https://x.com/intent/post?text=${encodeURIComponent(xPostText(snapshot, url, skills, difficulties))}`,
          );
        }
      })
      .catch(() => {
        if (!cancelled) setPostHref(null);
      });
    return () => {
      cancelled = true;
    };
    // snapshotKey is the snapshot's content; the object identity
    // changes every render and must not retrigger the encode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshotKey, skills, difficulties]);

  const copyShareLink = async () => {
    if (!snapshot || busy) return;
    setBusy(true);
    try {
      const url = await buildShareUrl(snapshot);
      const result = await copyText(url);
      if (result === "copied") {
        setFallbackUrl("");
        setNotice(`共有リンクをコピーしました（${url.length}文字）`);
      } else {
        setFallbackUrl(url);
        setNotice(
          `下の欄を全選択しました。Ctrl+C（⌘+C）でコピーしてください（${url.length}文字）`,
        );
        requestAnimationFrame(() => {
          fallbackRef.current?.focus();
          fallbackRef.current?.select();
        });
      }
    } catch {
      setNotice("共有リンクを作成できませんでした");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={btnCls}
        disabled={disabled || busy || snapshot === null}
        onClick={() => void copyShareLink()}
      >
        {busy ? "共有リンク作成中…" : "共有リンクをコピー"}
      </button>
      {postHref && !disabled ? (
        <a
          className={xBtnCls}
          href={postHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Xにポスト"
          title="Xにポスト"
        >
          <XLogo />
          Post
        </a>
      ) : (
        <button
          type="button"
          className={xBtnCls}
          disabled
          aria-label="Xにポスト"
          title="Xにポスト"
        >
          <XLogo />
          Post
        </button>
      )}
      {notice && (
        <span role="status" className="text-xs text-[var(--dim)]">
          {notice}
        </span>
      )}
      {fallbackUrl && (
        <input
          ref={fallbackRef}
          id={`${idPrefix}-share-url`}
          aria-label="共有リンク"
          className="w-full min-w-0 rounded-md border border-[var(--border-strong)] bg-[var(--surface-alt)] px-2 py-1.5 font-mono text-xs text-[var(--text)]"
          readOnly
          value={fallbackUrl}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
    </span>
  );
}

export function ShareLinkNote() {
  return (
    <Note label="共有リンクの仕様">
      ステータス・食事／薬品・レシピ条件・手順を圧縮してリンク末尾（#以降）に埋め込みます。
      サーバーには保存されず、開いた側では手動構築タブに未保存の新規マクロとして表示されます
      （保存済みマクロや自分のステータス設定は上書きされません）。
      黒い「Post」ボタンは、マクロ名・レシピ条件・必要能力値（逆算。逆算できない場合は
      食事・薬品込みの実効ステータス）と共有リンクを入力済みにしたXの投稿画面を
      新しいタブで開きます。文字数がはみ出す場合は投稿画面で削ってください。
    </Note>
  );
}
