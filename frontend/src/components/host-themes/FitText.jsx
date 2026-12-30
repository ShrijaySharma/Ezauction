import React, { useLayoutEffect, useRef } from 'react';

/**
 * Text that is as large as its space allows and never cropped or overlapping.
 * Shrinks until the longest word fits the width and all lines fit the height.
 *
 * maxPx     – largest font size
 * vw        – also cap the size at this % of screen width
 * maxVh     – all lines together may use this % of screen height
 */
export default function FitText({ children, text, maxPx = 96, vw = 5, maxVh = 30, minPx = 14, className = '', style }) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;

    const fit = () => {
      const heightLimit = (window.innerHeight * maxVh) / 100;
      const fits = (size) => {
        el.style.fontSize = `${size}px`;
        return el.scrollWidth <= el.clientWidth && el.scrollHeight <= heightLimit;
      };
      el.style.overflowWrap = 'normal';
      let low = minPx;
      let high = Math.max(minPx, Math.floor(Math.min(maxPx, (window.innerWidth * vw) / 100)));
      if (!fits(high)) {
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (fits(middle)) low = middle;
          else high = middle;
        }
        // Even the smallest size is too wide: break the word rather than crop it
        if (!fits(low)) el.style.overflowWrap = 'anywhere';
      }
    };

    fit();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return; // ignore our own height changes
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    window.addEventListener('resize', fit);
    let active = true;
    document.fonts?.ready.then(() => { if (active) fit(); });
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [text, maxPx, vw, maxVh, minPx]);

  return (
    <div ref={ref} className={`w-full ${className}`} style={style}>
      {children ?? text}
    </div>
  );
}
