export const DIFFS_CONTAINER_TAG = 'diffs-container';
const cleanedSheets = new WeakSet<CSSStyleSheet>();
let detachedContainer: HTMLElement | undefined;

function stripRules(parent: CSSStyleSheet | CSSGroupingRule): boolean {
  const rules = parent.cssRules;
  if (!rules) return false;
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i]!;
    const selector = rule instanceof CSSStyleRule ? rule.selectorText : '';
    if (selector.includes(':has(') && selector.includes('data-custom-styles')) {
      if (typeof parent.deleteRule !== 'function') return false;
      parent.deleteRule(i);
    } else if ('cssRules' in rule && rule.cssRules && !stripRules(rule as CSSGroupingRule)) {
      return false;
    }
  }
  return true;
}

// Pierre's scroll optimization excludes [data-custom-styles], which our always-on unsafeCSS sets
// on every diff. WebKit still invalidates styles document-wide on shadow DOM updates when the
// shared stylesheet contains that dead :has() selector. Remove it once per stylesheet.
export function stripPierreDeadHasRule(): void {
  try {
    if (typeof document === 'undefined' || typeof CSSStyleRule !== 'function') return;
    const container =
      document.querySelector(DIFFS_CONTAINER_TAG) ??
      (globalThis.customElements?.get?.(DIFFS_CONTAINER_TAG)
        ? (detachedContainer ??= document.createElement(DIFFS_CONTAINER_TAG))
        : undefined);
    for (const sheet of container?.shadowRoot?.adoptedStyleSheets ?? []) {
      if (!cleanedSheets.has(sheet) && stripRules(sheet)) cleanedSheets.add(sheet);
    }
  } catch {
    // CSSOM may be unavailable or read-only. Leave the diff functional without the optimization.
  }
}
