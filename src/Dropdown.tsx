// Custom dropdown (listbox) replacing every native <select> in the
// tool (user decision, 2026-12-25). A native select's popup list is
// drawn by the browser/OS, so it cannot take the field's rounded
// corners, cannot open with a gap under the field, and its chevron
// placement cannot be tuned — the AWS console look the user pointed
// at is only reachable with a hand-rolled listbox. One shared
// component keeps every dropdown's grammar identical:
//
// - Field: the form-element grammar of DESIGN.md §3 — a
//   --border-strong frame at --radius-sm; focus (and the open state)
//   is shown by the frame's own color change to --accent, never by
//   an outline ring. The chevron is an inline SVG with real padding
//   between it and the frame, and it flips while the list is open.
// - List: a floating surface (DESIGN.md §5) — --radius-lg corners,
//   shadow only, no border — opened a few px away from the field,
//   flipping upward when the viewport bottom is near, with a max
//   height and internal scroll for long lists. Selected option: a
//   check plus bold text on the plain surface (no wash);
//   highlighted (hover / keyboard) option: --surface-alt wash
//   only. Bold follows the selection, never the highlight — a
//   weight change mid-hover shifts the text width and makes the
//   row appear to vibrate (user report, 2026-12-26, replacing the
//   earlier highlight-bold rule).
// - An option may be disabled: it stays listed (dimmed, aria-
//   disabled) but cannot be hovered onto, navigated to, or
//   committed — e.g. コスモステディハンド while the recipe does
//   not allow it.
// - The list is portaled to <body> and positioned with `fixed`
//   coordinates recomputed on scroll/resize, so no ancestor's
//   overflow (the side pane's internal scroll, the set-select row's
//   overflow-hidden, the drawer's slide) can clip it. Its z-index
//   (50) sits above the drawer (40) and below the guide overlay
//   (60/61).
// - Keyboard follows the listbox pattern: Up/Down move, Home/End
//   jump, PageUp/PageDown move by a page, Enter/Space commit,
//   Esc closes, Tab closes and moves on, and typing jumps to the
//   next option starting with the typed text. Focus stays on the
//   button throughout (aria-activedescendant), so closing never
//   loses the user's place in the tab order.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

export type DropdownOption = {
  value: string;
  label: string;
  /** Listed but not selectable (see the header note). */
  disabled?: boolean;
};
export type DropdownEntry =
  | DropdownOption
  | { group: string; options: DropdownOption[] };

type FlatOption = DropdownOption & { flatIndex: number };

const LIST_GAP = 4;
const LIST_MAX_HEIGHT = 264;
const LIST_EDGE = 8;

export function Dropdown({
  id,
  ariaLabel,
  ariaLabelledBy,
  value,
  onChange,
  options,
  disabled = false,
  className = "",
  fieldClassName = "px-2 py-1.5 text-base",
  listSize = "base",
}: {
  /** Applied to the button; surrounding <label htmlFor> keeps working. */
  id?: string;
  ariaLabel?: string;
  /** Id of an external label element; the button's own id is appended
   *  so the accessible name reads "label + current value", as it did
   *  for the native select. */
  ariaLabelledBy?: string;
  value: string;
  onChange: (value: string) => void;
  options: DropdownEntry[];
  disabled?: boolean;
  /** Layout classes for the wrapper (width / flex sizing), replacing
   *  the ones the native select carried. */
  className?: string;
  /** Sizing classes for the field itself (padding / text size),
   *  mirroring what the native select carried. */
  fieldClassName?: string;
  /** Option text size in the popup list; match the field's. */
  listSize?: "base" | "sm";
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [pos, setPos] = useState<{
    left: number;
    minWidth: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const typeBufferRef = useRef("");
  const typeTimerRef = useRef<number | undefined>(undefined);

  // Flatten (groups keep a header row in the render, but keyboard
  // navigation and typeahead walk one flat option list).
  const flat = useMemo<FlatOption[]>(() => {
    const out: FlatOption[] = [];
    for (const entry of options) {
      if ("group" in entry) {
        for (const o of entry.options) out.push({ ...o, flatIndex: out.length });
      } else {
        out.push({ ...entry, flatIndex: out.length });
      }
    }
    return out;
  }, [options]);

  const selectedIndex = useMemo(() => {
    const i = flat.findIndex((o) => o.value === value);
    return i >= 0 ? i : 0;
  }, [flat, value]);
  const selectedLabel = flat[selectedIndex]?.label ?? "";

  const optionId = (i: number) => (id ? `${id}-opt-${i}` : undefined);

  const measure = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    if (rect.width === 0) {
      // The field left the layout (e.g. its tab was hidden): a
      // floating list would point at nothing.
      setOpen(false);
      return;
    }
    const vh = window.innerHeight;
    const spaceBelow = vh - rect.bottom - LIST_GAP - LIST_EDGE;
    const spaceAbove = rect.top - LIST_GAP - LIST_EDGE;
    if (spaceBelow >= Math.min(LIST_MAX_HEIGHT, 200) || spaceBelow >= spaceAbove) {
      setPos({
        left: rect.left,
        minWidth: rect.width,
        top: rect.bottom + LIST_GAP,
        maxHeight: Math.max(96, Math.min(LIST_MAX_HEIGHT, spaceBelow)),
      });
    } else {
      setPos({
        left: rect.left,
        minWidth: rect.width,
        bottom: vh - rect.top + LIST_GAP,
        maxHeight: Math.max(96, Math.min(LIST_MAX_HEIGHT, spaceAbove)),
      });
    }
  }, []);

  const openList = useCallback(() => {
    if (disabled) return;
    setActiveIndex(selectedIndex);
    measure();
    setOpen(true);
  }, [disabled, measure, selectedIndex]);

  const closeList = useCallback(() => setOpen(false), []);

  const commit = useCallback(
    (i: number) => {
      const opt = flat[i];
      if (!opt || opt.disabled) return;
      onChange(opt.value);
      setOpen(false);
    },
    [flat, onChange],
  );

  // While open: follow the field on any scroll (the side pane
  // scrolls internally, hence the capture phase) and on resize,
  // and close on an outside pointerdown.
  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => measure();
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t) || listRef.current?.contains(t)) return;
      setOpen(false);
    };
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, measure]);

  // Keep the popup inside the viewport's right edge: its width is
  // content-driven (at least the field's), so measure once rendered
  // and shift left if it would overflow.
  useLayoutEffect(() => {
    if (!open || !pos || !listRef.current) return;
    const w = listRef.current.offsetWidth;
    const maxLeft = window.innerWidth - w - LIST_EDGE;
    if (pos.left > maxLeft) {
      setPos({ ...pos, left: Math.max(LIST_EDGE, maxLeft) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pos?.top, pos?.bottom, pos?.minWidth]);

  // Scroll the highlighted option into view inside the list.
  useEffect(() => {
    if (!open) return;
    document
      .getElementById(optionId(activeIndex) ?? "")
      ?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeIndex]);

  const moveActive = (next: number) => {
    if (flat.length === 0) return;
    // Land on the nearest enabled option, scanning in the direction
    // of travel first and then back the other way.
    const clamped = Math.max(0, Math.min(flat.length - 1, next));
    const dir = next >= activeIndex ? 1 : -1;
    for (const d of [dir, -dir]) {
      for (let i = clamped; i >= 0 && i < flat.length; i += d) {
        if (!flat[i]?.disabled) {
          setActiveIndex(i);
          return;
        }
      }
    }
  };

  const typeahead = (ch: string) => {
    window.clearTimeout(typeTimerRef.current);
    typeBufferRef.current += ch;
    typeTimerRef.current = window.setTimeout(() => {
      typeBufferRef.current = "";
    }, 600);
    const buf = typeBufferRef.current;
    // A repeated single character cycles through its matches; a
    // growing buffer matches from the current position onward.
    const start = buf.length > 1 ? activeIndex : activeIndex + 1;
    for (let step = 0; step < flat.length; step++) {
      const i = (start + step) % flat.length;
      const opt = flat[i];
      if (opt && !opt.disabled && opt.label.startsWith(buf)) {
        setActiveIndex(i);
        return;
      }
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "Enter" ||
        e.key === " "
      ) {
        e.preventDefault();
        openList();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        moveActive(activeIndex + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        moveActive(activeIndex - 1);
        break;
      case "Home":
        e.preventDefault();
        moveActive(0);
        break;
      case "End":
        e.preventDefault();
        moveActive(flat.length - 1);
        break;
      case "PageDown":
        e.preventDefault();
        moveActive(activeIndex + 10);
        break;
      case "PageUp":
        e.preventDefault();
        moveActive(activeIndex - 10);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        commit(activeIndex);
        break;
      case "Escape":
        e.preventDefault();
        closeList();
        break;
      case "Tab":
        // Close and let the focus move on naturally.
        closeList();
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          typeahead(e.key);
        }
    }
  };

  let flatCursor = -1;
  const renderEntry = (entry: DropdownEntry, key: string) => {
    if ("group" in entry) {
      return (
        <div key={key} role="presentation">
          <div className="px-3 pb-0.5 pt-2.5 text-xs font-bold text-[var(--dim)]">
            {entry.group}
          </div>
          {entry.options.map((o) => renderOption(o))}
        </div>
      );
    }
    return renderOption(entry, key);
  };
  const renderOption = (o: DropdownOption, key?: string) => {
    flatCursor += 1;
    const i = flatCursor;
    const selected = o.value === value;
    const active = i === activeIndex;
    return (
      <div
        key={key ?? o.value}
        id={optionId(i)}
        role="option"
        aria-selected={selected}
        aria-disabled={o.disabled || undefined}
        className={`flex items-center gap-2 px-3 py-1.5 ${
          listSize === "sm" ? "text-sm" : "text-base"
        } ${
          o.disabled
            ? "cursor-not-allowed opacity-45"
            : "cursor-pointer"
        } ${active && !o.disabled ? "bg-[var(--surface-alt)]" : ""} ${
          selected ? "font-bold" : ""
        }`}
        onMouseEnter={() => {
          if (!o.disabled) setActiveIndex(i);
        }}
        onClick={() => commit(i)}
      >
        <span className="min-w-0 flex-1">{o.label}</span>
        {selected && (
          <span aria-hidden="true" className="shrink-0 font-bold text-[var(--accent)]">
            ✓
          </span>
        )}
      </div>
    );
  };

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-labelledby={
          ariaLabelledBy && id ? `${ariaLabelledBy} ${id}` : undefined
        }
        aria-activedescendant={open ? optionId(activeIndex) : undefined}
        data-open={open || undefined}
        className={`dropdown-field flex w-full items-center justify-between gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] text-left text-[var(--text)] disabled:opacity-50 ${fieldClassName}`}
        onClick={() => (open ? closeList() : openList())}
        onKeyDown={onKeyDown}
      >
        <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
        <span
          aria-hidden="true"
          className="mr-1 flex shrink-0 items-center"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            className={`text-[var(--dim)] transition-transform duration-150 ${
              open ? "rotate-180" : ""
            }`}
          >
            <path
              d="M3 5.25 L7 9.25 L11 5.25"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={listRef}
            role="listbox"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className="fixed z-50 overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--surface)] py-1 shadow-xl"
            style={{
              left: pos.left,
              top: pos.top,
              bottom: pos.bottom,
              minWidth: pos.minWidth,
              maxWidth: "min(90vw, 30rem)",
              maxHeight: pos.maxHeight,
            }}
          >
            {options.map((entry, i) => renderEntry(entry, `e${i}`))}
          </div>,
          document.body,
        )}
    </div>
  );
}
