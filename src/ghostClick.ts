/**
 * A touch fires pointerup, then (a moment later) a compatibility click at the same spot. When a control acts
 * on pointerup and the layout changes under the finger (a list closes, the chips re-flow after Save), that click
 * lands on whatever moved there, such as a chip that asks the AI. Swallow just that one click.
 */
export function swallowGhostClick(x: number, y: number, keep?: Element | null, ms = 450) {
  const stop = (event: MouseEvent) => {
    if (Math.abs(event.clientX - x) > 30 || Math.abs(event.clientY - y) > 30) return;
    if (keep && event.target instanceof Node && keep.contains(event.target)) { done(); return; }
    event.preventDefault();
    event.stopPropagation();
    done();
  };
  const done = () => { window.removeEventListener("click", stop, true); window.clearTimeout(timer); };
  window.addEventListener("click", stop, true);
  const timer = window.setTimeout(done, ms);
}
