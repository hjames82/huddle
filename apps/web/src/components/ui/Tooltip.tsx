import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * One tooltip for the whole app. Any element with `data-tooltip="…"` shows it on hover
 * (after a short delay) and on keyboard focus. Rendered in a portal, so overflow never clips it.
 * Purely visual: the element itself must carry an accessible name (aria-label).
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const current = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const show = (el: HTMLElement, delay: number) => {
      window.clearTimeout(timer.current);
      current.current = el;
      timer.current = window.setTimeout(() => {
        const text = el.getAttribute('data-tooltip');
        if (!text || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        const below = r.top < 44 || el.hasAttribute('data-tooltip-below');
        setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
      }, delay);
    };
    const hide = () => {
      window.clearTimeout(timer.current);
      current.current = null;
      setTip(null);
    };
    const over = (e: MouseEvent) => {
      const el = (e.target as HTMLElement)?.closest?.<HTMLElement>('[data-tooltip]');
      if (el === current.current) return;
      if (el) show(el, 450);
      else hide();
    };
    const focus = (e: FocusEvent) => {
      const el = (e.target as HTMLElement)?.closest?.<HTMLElement>('[data-tooltip]');
      if (el && el.matches(':focus-visible')) show(el, 150);
      else hide();
    };
    document.addEventListener('mouseover', over);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', hide);
    document.addEventListener('mousedown', hide, true);
    document.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('mouseover', over);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('mousedown', hide, true);
      document.removeEventListener('keydown', hide, true);
      window.removeEventListener('scroll', hide, true);
    };
  }, []);

  if (!tip) return null;
  return createPortal(
    <div className={`tooltip ${tip.below ? 'below' : ''}`} aria-hidden style={{ left: Math.max(8, Math.min(tip.x, window.innerWidth - 8)), top: tip.y }}>
      {tip.text}
    </div>,
    document.body,
  );
}
