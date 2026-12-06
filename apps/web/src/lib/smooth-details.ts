/**
 * Smooth open/close (height + fade) for the static home-page footer: the FAQ
 * panel behind its button, and each <details> question inside it.
 * Respects Reduce Motion; without JavaScript the content is simply in the page.
 * Heights use offsetHeight/scrollHeight (layout units), so they stay right under the
 * desktop `zoom` in styles.css (getBoundingClientRect would include the zoom).
 */
const OPEN = { duration: 320, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };
const CLOSE = { duration: 200, easing: "cubic-bezier(0.4, 0, 1, 1)" };
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Animate `el` between its current height and open/closed. Calls `done` when finished. */
function slide(el: HTMLElement, open: boolean, from: number, done?: () => void): Animation | null {
  if (reduced() || typeof el.animate !== "function") {
    done?.();
    return null;
  }
  const to = open ? el.scrollHeight : 0;
  const anim = el.animate(
    [
      { height: `${from}px`, opacity: open && !from ? 0 : 1, overflow: "hidden" },
      { height: `${to}px`, opacity: open ? 1 : 0, overflow: "hidden" },
    ],
    open ? OPEN : CLOSE,
  );
  anim.onfinish = () => done?.();
  return anim;
}

export function smoothDetails(details: HTMLDetailsElement): void {
  const summary = details.querySelector<HTMLElement>(":scope > summary");
  const body = details.querySelector<HTMLElement>(":scope > .details-body");
  if (!summary || !body) return;
  let anim: Animation | null = null;
  summary.addEventListener("click", (event) => {
    if (reduced()) return;
    event.preventDefault();
    const closing = details.open && !details.hasAttribute("data-closing");
    const from = details.open ? body.offsetHeight : 0;
    anim?.cancel();
    if (closing) {
      details.setAttribute("data-closing", "");
      anim = slide(body, false, from, () => {
        details.open = false;
        details.removeAttribute("data-closing");
      });
    } else {
      details.removeAttribute("data-closing");
      details.open = true;
      anim = slide(body, true, from);
    }
  });
}

/** A button that shows/hides a panel (aria-expanded + hidden), animated. */
export function disclosure(button: HTMLButtonElement, panel: HTMLElement): void {
  let anim: Animation | null = null;
  button.addEventListener("click", () => {
    const open = button.getAttribute("aria-expanded") !== "true";
    const from = panel.hidden ? 0 : panel.offsetHeight;
    anim?.cancel();
    button.setAttribute("aria-expanded", String(open));
    if (open) {
      panel.hidden = false;
      anim = slide(panel, true, from);
      if (!reduced()) setTimeout(() => panel.scrollIntoView({ behavior: "smooth", block: "nearest" }), 80);
    } else {
      anim = slide(panel, false, from, () => {
        if (button.getAttribute("aria-expanded") === "false") panel.hidden = true;
      });
    }
  });
}
