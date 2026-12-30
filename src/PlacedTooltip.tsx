import { config, Portal, useTooltipContainer } from 'folds';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { hoverCardPlacement } from './hoverCard.logic';
import { rootFontSize } from './rootFontSize';
import { pluginRootStyle } from './theme';

/**
 * Keeps `card` by its `anchor` and on screen: placed before the first paint, and again when
 * its width changes (as on a page zoom), the page scrolls or the window resizes. Its height takes
 * no part: the card grows away from the anchor, and its cap comes from the available space.
 */
function usePlacement(anchor: Element, card: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!card) return undefined;
    const place = () => {
      // Sized in rem, so the gap and the margin follow the page's zoom.
      const rem = rootFontSize();
      const { width, height } = card.getBoundingClientRect();
      const placement = hoverCardPlacement({
        anchor: anchor.getBoundingClientRect(),
        card: { width, height },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        gap: 0.25 * rem,
        margin: 0.5 * rem,
        rightToLeft: getComputedStyle(anchor).direction === 'rtl',
      });
      // Leave the opposite edge unset so the tooltip grows away from its anchor.
      const px = (value: number | undefined) => (value === undefined ? '' : `${value}px`);
      Object.assign(card.style, {
        top: px(placement.top),
        bottom: px(placement.bottom),
        left: px(placement.left),
        maxHeight: px(placement.maxHeight),
      });
    };
    place();
    // Show the initial placement without waiting for an observer report.
    card.style.visibility = 'visible';
    const intersection =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => {
            const entry = entries.at(-1);
            if (entry) card.style.visibility = entry.isIntersecting ? 'visible' : 'hidden';
          });
    intersection?.observe(anchor);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place);
    observer?.observe(card);
    const scroll = { capture: true, passive: true };
    window.addEventListener('scroll', place, scroll);
    window.addEventListener('resize', place);
    return () => {
      intersection?.disconnect();
      intersection?.takeRecords?.();
      observer?.disconnect();
      window.removeEventListener('scroll', place, scroll);
      window.removeEventListener('resize', place);
    };
  }, [anchor, card]);
}

export function PlacedTooltip({
  anchor,
  id,
  className,
  children,
}: {
  anchor: Element;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  usePlacement(anchor, card);
  return (
    <Portal container={useTooltipContainer()}>
      <div
        ref={setCard}
        id={id}
        role="tooltip"
        className={className ? `mrpr-root mrpr-hover ${className}` : 'mrpr-root mrpr-hover'}
        style={{
          ...pluginRootStyle(),
          zIndex: config.zIndex.Max,
          boxShadow: config.shadow.E200,
          borderRadius: config.radii.R400,
        }}
      >
        {children}
      </div>
    </Portal>
  );
}
