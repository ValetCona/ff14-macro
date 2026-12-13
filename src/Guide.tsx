// Spotlight guide (tutorial) overlay: dims everything except the
// current step's target element and shows an explanation card next to
// it. The overlay itself ignores pointer events, so the highlighted
// inputs stay usable while the guide is running. Steps are defined by
// the caller (AutoBuild); this component only handles positioning.

import { useEffect, useRef, useState, type ReactNode } from "react";

export interface GuideStep {
  /** CSS selector of the element to spotlight. */
  target: string;
  title: string;
  body: ReactNode;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const CARD_WIDTH = 360;
// Rough card height used only to decide above/below placement.
const CARD_EST_HEIGHT = 240;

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

  // Scroll the target into view, then track its position (scrolling
  // and resizing move it under the fixed overlay).
  useEffect(() => {
    if (!step) return;
    const el = document.querySelector(step.target);
    if (!el) {
      setRect(null);
      return;
    }
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    el.scrollIntoView({
      block: "center",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
    measure();
    const timers = [setTimeout(measure, 150), setTimeout(measure, 450)];
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [step]);

  useEffect(() => {
    nextButtonRef.current?.focus();
    // Measure the real card height so above/below placement never
    // pushes it off-screen (the estimate is only for first paint).
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [stepIndex]);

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
  if (rect && rect.top + rect.height + 12 + cardHeight <= vh) {
    cardStyle = {
      top: clampTop(rect.top + rect.height + 12),
      left: Math.min(Math.max(12, rect.left), vw - cardWidth - 12),
      width: cardWidth,
    };
  } else if (rect && rect.top - 12 - cardHeight >= 0) {
    cardStyle = {
      top: clampTop(rect.top - 12 - cardHeight),
      left: Math.min(Math.max(12, rect.left), vw - cardWidth - 12),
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
      {rect && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-[60] rounded-lg border-2 border-[var(--accent)]"
          style={{
            top: rect.top - 6,
            left: rect.left - 6,
            width: rect.width + 12,
            height: rect.height + 12,
            boxShadow: "0 0 0 9999px rgba(10, 10, 16, 0.66)",
          }}
        />
      )}
      {!rect && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[60]"
          style={{ background: "rgba(10, 10, 16, 0.66)" }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="false"
        aria-label={`ガイド：${step.title}`}
        className="fixed z-[61] max-h-[70vh] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-[var(--text)] shadow-xl"
        style={cardStyle}
      >
        <p className="num text-xs text-[var(--dim)]">
          ガイド {stepIndex + 1} / {steps.length}
        </p>
        <h3 className="mt-0.5 text-sm font-bold">{step.title}</h3>
        <div className="mt-1 text-sm leading-relaxed">{step.body}</div>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            className="rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)]"
            onClick={onClose}
          >
            ガイドをやめる
          </button>
          <span className="flex-1" />
          {stepIndex > 0 && (
            <button
              type="button"
              className="rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-sm text-[var(--text)]"
              onClick={() => onStepChange(stepIndex - 1)}
            >
              戻る
            </button>
          )}
          <button
            ref={nextButtonRef}
            type="button"
            className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-sm font-bold text-[var(--on-accent)]"
            onClick={() => (isLast ? onClose() : onStepChange(stepIndex + 1))}
          >
            {isLast ? "ガイドを終える" : "次へ"}
          </button>
        </div>
      </div>
    </>
  );
}
