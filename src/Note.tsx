// Collapsible annotation: long explanatory notes stay folded behind a
// short "?" heading so they do not push the actual controls down the
// page. Native <details> keeps it usable with touch and keyboard alike
// (no hover-only tooltips), and the full text is one tap away.

import type { ReactNode } from "react";

export function Note({
  label,
  children,
  className = "",
}: {
  /** Short heading shown while folded, e.g. 「保存仕様の注釈」. */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={className}>
      <summary className="flex min-h-0 cursor-pointer list-none items-center gap-1.5 py-1 text-xs font-bold text-[var(--dim)] [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-alt)] text-[10px] leading-none"
        >
          ?
        </span>
        {label}
      </summary>
      <div className="mt-1 pl-5 text-xs leading-relaxed text-[var(--dim)]">
        {children}
      </div>
    </details>
  );
}
