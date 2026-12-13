// Copy helper with fallbacks. The artifact runs inside the Muse shell's
// sandboxed iframe, where navigator.clipboard.writeText can be rejected
// (clipboard-write permission not delegated to the frame), so a plain
// writeText-only copy button silently fails there. Order matters:
//   1. document.execCommand("copy") synchronously inside the click
//      gesture, selecting the visible textarea (or a temporary one).
//   2. navigator.clipboard.writeText.
//   3. Leave the source textarea fully selected so the user only has to
//      press Ctrl+C / Cmd+C, and report "selected" so the UI can say so
//      next to the button that was pressed.

export type CopyResult = "copied" | "selected";

function execCopyFrom(el: HTMLTextAreaElement): boolean {
  el.focus();
  el.select();
  el.setSelectionRange(0, el.value.length);
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

export async function copyText(
  text: string,
  source?: HTMLTextAreaElement | null,
): Promise<CopyResult> {
  // 1. Synchronous legacy copy, still inside the user gesture.
  if (source && source.value === text) {
    if (execCopyFrom(source)) {
      source.setSelectionRange(0, 0);
      return "copied";
    }
  } else {
    const tmp = document.createElement("textarea");
    tmp.value = text;
    tmp.readOnly = true;
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    const ok = execCopyFrom(tmp);
    tmp.remove();
    if (ok) return "copied";
  }

  // 2. Async Clipboard API.
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return "copied";
    }
  } catch {
    // fall through to manual selection
  }

  // 3. Select everything in the visible textarea for a manual Ctrl+C.
  if (source) {
    source.focus();
    source.select();
    source.setSelectionRange(0, source.value.length);
  }
  return "selected";
}
