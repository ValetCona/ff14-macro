// 「共有リンクをコピー」 and 「Xにポスト」 buttons, shared by the
// manual tab (the macro being edited) and the auto-build copy-paste
// area (the result shown there). The link carries the whole snapshot
// in its hash fragment (see share.ts); opening it shows the macro in
// the manual tab as an unsaved new macro. The copied length is
// reported next to the button so the user can judge whether it fits
// where they want to paste it (a URL shortener layer can come later).
// 「Xにポスト」 opens X's compose screen in a new tab with a terse
// summary (macro name, recipe specs, effective stats) and the share
// link prefilled; no length trimming is done here — if the name makes
// it overflow, the user edits it down in the compose screen.

import { useEffect, useRef, useState } from "react";
import { copyText } from "./clipboard";
import { Note } from "./Note";
import { buildShareUrl, type ShareSnapshot } from "./share";

const btnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-50";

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

/** Prefilled X post body: macro name, recipe specs, effective stats,
 *  blank line, share link. Labels carry no space before the value
 *  (耐久80／必要工数4500…), and 耐久 uses the game's own term. */
export function xPostText(snapshot: ShareSnapshot, shareUrl: string): string {
  const spec = (value: number | null): string =>
    value === null ? "未入力" : String(value);
  const eff = effectiveStats(snapshot);
  return [
    snapshot.name.trim() || "無題マクロ",
    `耐久${spec(snapshot.durabilityMax)}／必要工数${spec(snapshot.requiredProgress)}／最大品質${spec(snapshot.requiredQuality)}／初期品質${snapshot.initialQuality ?? 0}`,
    `CP${spec(eff.cp)}／作業精度${spec(eff.craftsmanship)}／加工精度${spec(eff.control)}`,
    "",
    shareUrl,
  ].join("\n");
}

export function ShareLinkButton({
  idPrefix,
  snapshot,
  disabled = false,
}: {
  /** Unique per tab so both tabs can stay mounted without duplicate ids. */
  idPrefix: string;
  /** Snapshot to share; null disables the buttons (nothing to share). */
  snapshot: ShareSnapshot | null;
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
            `https://x.com/intent/post?text=${encodeURIComponent(xPostText(snapshot, url))}`,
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
  }, [snapshotKey]);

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
          className={`${btnCls} inline-flex min-h-9 items-center`}
          href={postHref}
          target="_blank"
          rel="noopener noreferrer"
        >
          Xにポスト
        </a>
      ) : (
        <button type="button" className={btnCls} disabled>
          Xにポスト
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
          className="w-full min-w-0 rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-2 py-1.5 font-mono text-xs text-[var(--text)]"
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
      「Xにポスト」は、マクロ名・レシピ条件・実効ステータス（食事・薬品込み）と共有リンクを
      入力済みにしたXの投稿画面を新しいタブで開きます。文字数がはみ出す場合は投稿画面で削ってください。
    </Note>
  );
}
