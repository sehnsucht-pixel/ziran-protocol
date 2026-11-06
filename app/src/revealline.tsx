// The line of text through Home's ring (111C-111F), as the build before 89A had it: the
// characters revealed so far on the left, faintest at the far edge, and dots for those still
// to come on the right. The dots drift slowly toward the ring, and when a window closes its
// character slides out of the ring into the line. Still for anyone who asks for less motion.
import type { ReactNode } from "react";
import { TEXT, type Clock } from "../../client/src";
import { revealLine } from "./collect";

export function RevealLine({ clock, first, children }: { clock: Clock | null; first: number; children: ReactNode }) {
  const wide = revealLine(clock, first, 14, 12);
  const narrow = revealLine(clock, first, 5, 3);
  const newest = wide.left[wide.left.length - 1] ?? -1;
  return (
    <div className="line">
      <div className="side l" aria-hidden="true">
        {/* Re-made when a new character arrives, so it slides in from the ring. */}
        <span className="strip" key={newest}>
          {wide.left.map((i) => <span key={i} className={narrow.left.includes(i) ? "c near" : "c"}>{TEXT[i]}</span>)}
        </span>
      </div>
      {children}
      <div className="side r" aria-hidden="true">
        {wide.right > 0 && (
          <span className="strip drift">
            {/* One more than shown, so the drift loops without a jump. */}
            {Array.from({ length: wide.right + 1 }, (_, i) => <span key={i} className={i < narrow.right + 1 ? "c near" : "c"}>·</span>)}
          </span>
        )}
      </div>
    </div>
  );
}
