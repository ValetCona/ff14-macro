// Spotlight guide (tutorial) overlay: dims everything except the
// current step's target element and shows an explanation card next to
// it. The overlay itself ignores pointer events, so the highlighted
// inputs stay usable while the guide is running. Steps are defined by
// the caller (AutoBuild); this component only handles positioning.
//
// Positioning notes (mobile alignment): the spotlight frame is
// absolutely positioned in document coordinates and portaled to
// <body>, so it scrolls together with the page content on the
// compositor. A position:fixed frame updated from scroll events lags
// behind compositor-driven scrolling on phones (smooth
// scrollIntoView, momentum scrolling, collapsing browser toolbars),
// which showed up as the frame sitting slightly off the target. The
// target is re-measured every animation frame while the guide is
// open, so layout shifts (values injected at guide start, wrapping
// text, search results rendering) and viewport changes are followed
// without relying on scroll/resize events firing. The explanation
// card stays position:fixed; only its above/below placement uses the
// viewport-relative rect.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

export interface GuideStep {
  /** CSS selector of the element to spotlight. */
  target: string;
  title: string;
  body: ReactNode;
  /** Block 次へ until the step's action has been carried out. */
  nextDisabled?: boolean;
  /** Short status line above the buttons (e.g. why 次へ is blocked,
   *  or that the action finished). */
  nextHint?: string;
}

interface Rect {
  /** Document coordinates, for the absolutely positioned frame. */
  docTop: number;
  docLeft: number;
  /** Viewport coordinates, for placing the fixed card. */
  viewTop: number;
  viewLeft: number;
  width: number;
  height: number;
}

const CARD_WIDTH = 360;
// Rough card height used only to decide above/below placement.
const CARD_EST_HEIGHT = 240;

function sameRect(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.docTop - b.docTop) < 0.5 &&
    Math.abs(a.docLeft - b.docLeft) < 0.5 &&
    Math.abs(a.viewTop - b.viewTop) < 0.5 &&
    Math.abs(a.viewLeft - b.viewLeft) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

export function GuideOverlay({
  steps,
  stepIndex,
  onStepChange,
  onClose,
}: {
  steps: GuideStep[];
  stepIndex: number;
  onStepChange: (index: number) => void;
  onClose: () => void;
}) {
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardHeight, setCardHeight] = useState(CARD_EST_HEIGHT);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextButtonRef = useRef<HTMLButtonElement | null>(null);
  const step = steps[stepIndex];
  const isLast = stepIndex >= steps.length - 1;
  const target = step?.target;

  // Scroll the target into view when the step changes, then keep
  // measuring it every frame. Keyed by the target selector (not the
  // step object, which the caller recreates on every render) so
  // unrelated re-renders — typing, search progress — do not restart
  // the scroll or fight the user's own scrolling. A layout effect so
  // the frame is on the new target before the first paint of the
  // step, not one frame late at the previous target.
  useLayoutEffect(() => {
    if (!target) return;
    const el = document.querySelector(target);
    if (el) {
      el.scrollIntoView({
        block: "center",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
          .matches
          ? "auto"
          : "smooth",
      });
    }
    let raf = 0;
    const measure = () => {
      // Re-query each frame: the target node can be replaced by a
      // re-render (e.g. recipe rows) while the guide is open.
      const node = document.querySelector(target);
      if (!node) {
        setRect((prev) => (prev === null ? prev : null));
      } else {
        const r = node.getBoundingClientRect();
        // Sections separated by a top border carry padding above
        // their content; including that strip makes the spotlight
        // look like it has a large blank area at the top (most
        // noticeable on the 自動構築する step). Exclude the border
        // and top padding so the frame hugs the content.
        const style = getComputedStyle(node);
        const borderTop = parseFloat(style.borderTopWidth) || 0;
        const topInset =
          borderTop > 0
            ? borderTop + (parseFloat(style.paddingTop) || 0)
            : 0;
        const next: Rect = {
          docTop: r.top + topInset + window.scrollY,
          docLeft: r.left + window.scrollX,
          viewTop: r.top + topInset,
          viewLeft: r.left,
          width: r.width,
          height: r.height - topInset,
        };
        setRect((prev) => (prev && sameRect(prev, next) ? prev : next));
      }
      raf = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(raf);
  }, [target]);

  useEffect(() => {
    // A disabled 次へ (action step not carried out yet) cannot take
    // focus; leave focus where it is so the user can operate the
    // spotlighted control instead.
    if (!step?.nextDisabled) nextButtonRef.current?.focus();
    // nextDisabled flips back to false when an action step's action
    // finishes, moving focus to 次へ so the flow can continue.
  }, [stepIndex, step?.nextDisabled]);

  // Measure the real card height so above/below placement never
  // pushes it off-screen (the estimate is only for first paint).
  // Runs after every render; the guard keeps it from looping.
  useLayoutEffect(() => {
    const h = cardRef.current?.offsetHeight;
    if (h && Math.abs(h - cardHeight) > 1) setCardHeight(h);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!step) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardWidth = Math.min(CARD_WIDTH, vw - 24);
  let cardStyle: React.CSSProperties;
  const clampTop = (top: number) =>
    Math.min(Math.max(12, top), Math.max(12, vh - cardHeight - 12));
  if (rect && rect.viewTop + rect.height + 12 + cardHeight <= vh) {
    cardStyle = {
      top: clampTop(rect.viewTop + rect.height + 12),
      left: Math.min(Math.max(12, rect.viewLeft), vw - cardWidth - 12),
      width: cardWidth,
    };
  } else if (rect && rect.viewTop - 12 - cardHeight >= 0) {
    cardStyle = {
      top: clampTop(rect.viewTop - 12 - cardHeight),
      left: Math.min(Math.max(12, rect.viewLeft), vw - cardWidth - 12),
      width: cardWidth,
    };
  } else {
    // Target fills most of the viewport: pin the card to the bottom.
    cardStyle = {
      bottom: 12,
      left: Math.max(12, (vw - cardWidth) / 2),
      width: cardWidth,
    };
  }

  return (
    <>
      {rect &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-[60] rounded-lg border-2 border-[var(--accent)]"
            style={{
              top: rect.docTop - 6,
              left: rect.docLeft - 6,
              width: rect.width + 12,
              height: rect.height + 12,
              boxShadow: "0 0 0 9999px rgba(10, 10, 16, 0.66)",
            }}
          />,
          document.body,
        )}
      {!rect && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[60]"
          style={{ background: "rgba(10, 10, 16, 0.66)" }}
        />
      )}
      {/* The card is portaled to <body> alongside the frame: inside
          the app root its z-index would only compete within the
          root's stacking context, leaving the frame's dimming shadow
          painted over the card. */}
      {createPortal(
        <div
          ref={cardRef}
          role="dialog"
        aria-modal="false"
        aria-label={`ガイド：${step.title}`}
        className="fixed z-[61] max-h-[70vh] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--surface)] p-3 text-[var(--text)] shadow-xl"
        style={cardStyle}
      >
        <p className="num text-xs text-[var(--dim)]">
          ガイド {stepIndex + 1} / {steps.length}
        </p>
        <h3 className="mt-0.5 text-sm font-bold">{step.title}</h3>
        <div className="mt-1 text-sm leading-relaxed">{step.body}</div>
        {step.nextHint && (
          <p
            id="guide-next-hint"
            role="status"
            className="mt-2 rounded-md bg-[var(--surface-alt)] px-2 py-1.5 text-xs font-bold"
          >
            {step.nextHint}
          </p>
        )}
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] hover:bg-[var(--surface-alt)]"
            onClick={onClose}
          >
            ガイドをやめる
          </button>
          <span className="flex-1" />
          {stepIndex > 0 && (
            <button
              type="button"
              className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)] hover:bg-[var(--surface-alt)]"
              onClick={() => onStepChange(stepIndex - 1)}
            >
              戻る
            </button>
          )}
          <button
            ref={nextButtonRef}
            type="button"
            disabled={step.nextDisabled}
            aria-describedby={step.nextHint ? "guide-next-hint" : undefined}
            className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)] hover:bg-[var(--accent-hover)] active:bg-[var(--accent-active)] disabled:opacity-40"
            onClick={() => (isLast ? onClose() : onStepChange(stepIndex + 1))}
          >
            {isLast ? "ガイドを終える" : "次へ"}
          </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
