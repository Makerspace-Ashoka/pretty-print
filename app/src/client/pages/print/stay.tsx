import { useEffect, useRef, type ReactNode } from "react";

/** Space kept to the window's edge, px. */
const EDGE = 24;

/**
 * Beside a longer list, on wide screens: stays where it is while the list
 * scrolls past. One taller than the window stops once its bottom is in view,
 * so all of it can still be reached.
 */
export function Stay({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = () => el.style.setProperty("--stay-top", `${Math.min(EDGE, window.innerHeight - el.offsetHeight - EDGE)}px`);
    place();
    const seen = new ResizeObserver(place);
    seen.observe(el);
    window.addEventListener("resize", place);
    return () => {
      seen.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);
  return (
    <div ref={box} className="min-w-0 lg:sticky lg:top-[var(--stay-top,1.5rem)]">
      {children}
    </div>
  );
}
