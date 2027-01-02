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
//
// Frame fit: the dim's cutout floats OUTSET px outside the target's
// border box, with the geometry rounded to whole CSS pixels and
// each corner radius grown by exactly OUTSET, so the cutout's
// corners are concentric with the target's and the undimmed strip
// between the target's border and the cutout's edge is a uniform
// OUTSET wide on every side. The frame draws no border of its own:
// on targets that carry their own accent border (the selected
// recipe row) two outlines overlapped and competed, so the target
// is marked by the cutout's edge alone. History: a 6px outset with
// a fixed (non-concentric) radius and fractional coordinates left
// that strip uneven — worst at the corners — where it read as a
// bright jagged outline; hugging the border box exactly (no outset)
// fixed the jaggies but felt cramped, and a uniform 4px gap still
// read as tight on most steps, so the gap is 8px.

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
  /** The cutout's corner radii (TL/TR/BR/BL): the target's computed
   *  radii grown by OUTSET per corner, so the corners are concentric
   *  with the target's. */
  radius: [string, string, string, string];
}

/** Gap between the target's border box and the spotlight frame, on
 *  every side. The frame's corner radii grow by the same amount so
 *  the strip stays uniform around the corners too. */
const OUTSET = 8;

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
    Math.abs(a.height - b.height) < 0.5 &&
    a.radius[0] === b.radius[0] &&
    a.radius[1] === b.radius[1] &&
    a.radius[2] === b.radius[2] &&
    a.radius[3] === b.radius[3]
  );
}

/** Parse one corner's computed border-radius ("8px", "8px 4px", or
 *  a percentage resolved against the box) into [horizontal,
 *  vertical] pixel radii. */
function parseRadiusCorner(
  value: string,
  width: number,
  height: number,
): [number, number] {
  const parts = value.trim().split(/\s+/);
  const toPx = (token: string, basis: number): number => {
    if (token.endsWith("%")) return ((parseFloat(token) || 0) / 100) * basis;
    return parseFloat(token) || 0;
  };
  const h = toPx(parts[0] ?? "0px", width);
  const v = toPx(parts[1] ?? parts[0] ?? "0px", height);
  return [h, v];
}

/** Format a corner radius grown by OUTSET. The concentric formula
 *  grows the horizontal and vertical radii by the gap on their own
 *  axes; both grow by OUTSET here because the gap is uniform. */
function grownRadius(value: string, width: number, height: number): string {
  const [h, v] = parseRadiusCorner(value, width, height);
  const clean = (n: number) => Math.round(n * 100) / 100;
  const gh = clean(h + OUTSET);
  const gv = clean(v + OUTSET);
  return gh === gv ? `${gh}px` : `${gh}px ${gv}px`;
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
    // Settle correction: a target inside a container that opens a
    // beat later (the auto tab's 詳細設定 drawer on the 最大手数 /
    // 探索の強さ steps) is not in the DOM yet at step change — the
    // drawer renders from a passive effect in the parent, after
    // this layout effect — or shifts once it opens. The highlight
    // follows anyway (re-measured every frame) but the scroll did
    // not (2027-01-02, user). While the layout settles, scroll to
    // the target when it appears outside the viewport, and
    // re-center when its document position moves. The user's own
    // scrolling never moves the document position, so this does
    // not fight them.
    let raf = 0;
    const settleDeadline = performance.now() + 1200;
    let lastDocTop: number | null = null;
    let appearedLate = el === null;
    const measure = () => {
      // Re-query each frame: the target node can be replaced by a
      // re-render (e.g. recipe rows) while the guide is open.
      const node = document.querySelector(target);
      if (!node) {
        setRect((prev) => (prev === null ? prev : null));
      } else {
        const r = node.getBoundingClientRect();
        const targetDocTop = r.top + window.scrollY;
        if (lastDocTop === null) {
          lastDocTop = targetDocTop;
          if (
            appearedLate &&
            performance.now() < settleDeadline &&
            (r.top < 0 || r.bottom > window.innerHeight)
          ) {
            node.scrollIntoView({ block: "center", behavior: "auto" });
          }
          appearedLate = false;
        } else if (
          performance.now() < settleDeadline &&
          Math.abs(targetDocTop - lastDocTop) > 1
        ) {
          lastDocTop = targetDocTop;
          if (r.top < 0 || r.bottom > window.innerHeight) {
            node.scrollIntoView({ block: "center", behavior: "auto" });
          }
        }
        const style = getComputedStyle(node);
        // Sections separated by a top border carry padding above
        // their content; including that strip makes the spotlight
        // look like it has a large blank area at the top (most
        // noticeable on the 自動構築する step). For such a target —
        // a divider line is its ONLY border — exclude the border
        // and top padding so the frame wraps the content. A fully
        // bordered box (e.g. the recipe row) is framed as-is:
        // insetting only its top edge left the frame asymmetric,
        // slicing through the box's own top border while the other
        // three sides floated outside it. The outset below applies
        // around whichever region this leaves.
        const borderTop = parseFloat(style.borderTopWidth) || 0;
        const dividerOnly =
          borderTop > 0 &&
          (parseFloat(style.borderLeftWidth) || 0) === 0 &&
          (parseFloat(style.borderRightWidth) || 0) === 0 &&
          (parseFloat(style.borderBottomWidth) || 0) === 0;
        const topInset = dividerOnly
          ? borderTop + (parseFloat(style.paddingTop) || 0)
          : 0;
        // The cutout sits OUTSET px outside the (top-inset) target
        // box on every side. Round the cutout geometry to whole CSS
        // pixels: at fractional offsets its edge anti-aliases
        // unevenly (a soft step here, a hard one there) and looks
        // jagged. Because
        // OUTSET is an integer, each frame edge lands exactly OUTSET
        // beyond the pixel-snapped target edge, so the undimmed
        // strip is a uniform OUTSET wide on all four sides;
        // width/height are derived from the rounded far edge so
        // opposite sides stay consistent. The corner radii grow by
        // OUTSET per corner (grownRadius), keeping them concentric
        // with the target's — a fixed radius would pinch the strip
        // at the corners and widen it along the sides.
        const docLeft = Math.round(r.left - OUTSET + window.scrollX);
        const docTop = Math.round(r.top + topInset - OUTSET + window.scrollY);
        const next: Rect = {
          docTop,
          docLeft,
          viewTop: docTop - window.scrollY,
          viewLeft: docLeft - window.scrollX,
          width: Math.round(r.right + OUTSET + window.scrollX) - docLeft,
          height: Math.round(r.bottom + OUTSET + window.scrollY) - docTop,
          radius: [
            grownRadius(style.borderTopLeftRadius, r.width, r.height),
            grownRadius(style.borderTopRightRadius, r.width, r.height),
            grownRadius(style.borderBottomRightRadius, r.width, r.height),
            grownRadius(style.borderBottomLeftRadius, r.width, r.height),
          ],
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
            className="pointer-events-none absolute z-[60]"
            style={{
              top: rect.docTop,
              left: rect.docLeft,
              width: rect.width,
              height: rect.height,
              borderTopLeftRadius: rect.radius[0],
              borderTopRightRadius: rect.radius[1],
              borderBottomRightRadius: rect.radius[2],
              borderBottomLeftRadius: rect.radius[3],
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
