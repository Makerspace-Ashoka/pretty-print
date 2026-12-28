import { useEffect, type RefObject } from "react";

/** How far the mouse goes, pressed, before it is a drag and not a click. */
const DRAG_FROM = 5;

/**
 * A mouse wheel only turns up and down: let it move a row that only goes
 * sideways. At either end the page scrolls as usual. Returns how to stop.
 */
export function wheelSideways(el: HTMLElement): () => void {
  const wheel = (e: WheelEvent) => {
    // Pinch zoom, and trackpads and tilting wheels that already go sideways, are left alone.
    if (e.ctrlKey || el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const before = el.scrollLeft;
    // Firefox can count in lines (1) or pages (2) instead of pixels.
    el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? el.clientWidth : 1);
    if (el.scrollLeft !== before) e.preventDefault();
  };
  el.addEventListener("wheel", wheel, { passive: false });
  return () => el.removeEventListener("wheel", wheel);
}

/**
 * Press anywhere on the row, also on what is in it, and pull it sideways. A
 * press that moved does not click what it started on. Fingers already scroll
 * by themselves, so this is for the mouse and the pen. Returns how to stop.
 */
export function dragSideways(el: HTMLElement): () => void {
  let press: { id: number; x: number; from: number } | null = null;
  let dragged = false;

  const down = (e: PointerEvent) => {
    dragged = false;
    if (e.pointerType === "touch" || e.button !== 0 || el.scrollWidth <= el.clientWidth) return;
    press = { id: e.pointerId, x: e.clientX, from: el.scrollLeft };
  };
  const move = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    // Let go somewhere we did not hear about it.
    if (e.buttons === 0) return end();
    const by = e.clientX - press.x;
    if (!dragged) {
      if (Math.abs(by) < DRAG_FROM) return;
      dragged = true;
      // Only now: capturing on the press would take plain clicks away from the buttons.
      el.setPointerCapture(press.id);
      el.dataset.dragging = "";
    }
    el.scrollLeft = press.from - by;
  };
  const end = () => {
    press = null;
    delete el.dataset.dragging;
  };
  // The click comes right after letting go; the next press clears the mark.
  const click = (e: MouseEvent) => {
    if (!dragged || e.detail === 0) return;
    dragged = false;
    e.preventDefault();
    e.stopPropagation();
  };
  // The browser would start dragging the picture itself.
  const native = (e: DragEvent) => e.preventDefault();

  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("click", click, true);
  el.addEventListener("dragstart", native);
  return () => {
    end();
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", end);
    el.removeEventListener("pointercancel", end);
    el.removeEventListener("click", click, true);
    el.removeEventListener("dragstart", native);
  };
}

/** Both, for a row that is there as long as its component. */
export function useSideScroll(row: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const stops = [wheelSideways(el), dragSideways(el)];
    return () => stops.forEach((stop) => stop());
  }, [row]);
}
