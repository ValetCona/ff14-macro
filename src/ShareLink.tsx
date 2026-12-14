// 「共有リンクをコピー」 button, shared by the manual tab (the macro
// being edited) and the auto-build copy-paste area (the result shown
// there). The link carries the whole snapshot in its hash fragment
// (see share.ts); opening it shows the macro in the manual tab as an
// unsaved new macro. The copied length is reported next to the button
// so the user can judge whether it fits where they want to paste it
// (a URL shortener layer can come later).

import { useRef, useState } from "react";
import { copyText } from "./clipboard";
import { Note } from "./Note";
import { buildShareUrl, type ShareSnapshot } from "./share";

const btnCls =
  "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-50";

export function ShareLinkButton({
  idPrefix,
  snapshot,
  disabled = false,
}: {
  /** Unique per tab so both tabs can stay mounted without duplicate ids. */
  idPrefix: string;
  /** Snapshot to share; null disables the button (nothing to share). */
  snapshot: ShareSnapshot | null;
  disabled?: boolean;
}) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // Fallback selection target when the clipboard API is unavailable:
  // the generated URL is shown in a readonly field for manual copy.
  const [fallbackUrl, setFallbackUrl] = useState("");
  const fallbackRef = useRef<HTMLInputElement | null>(null);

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
    </Note>
  );
}
