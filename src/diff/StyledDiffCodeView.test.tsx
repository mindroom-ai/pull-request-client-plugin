// @vitest-environment jsdom
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../testing/act';
import { stripPierreDeadHasRule } from './stripPierreDeadHasRule';
import { StyledDiffCodeView, type StyledDiffCodeViewOptions } from './StyledDiffCodeView';

const captured = vi.hoisted(() => ({
  props: undefined as Record<string, unknown> | undefined,
}));

vi.mock('@pierre/diffs/react', () => ({
  CodeView: function CodeView(props: Record<string, unknown>) {
    captured.props = props;
    return <div data-testid="code-view" />;
  },
}));
// Keep Pierre's automatic custom element registration out of these lifecycle tests.
vi.mock('./diffRendering', () => ({ DIFF_SURFACE_THEME_UNSAFE_CSS: '' }));

const DEAD_SELECTOR = '[data-overflow=scroll]:not([data-custom-styles], :has(> [contenteditable]))';

function diffSheet() {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`@layer base {
    [data-custom-styles] { display: grid; }
    ${DEAD_SELECTOR} { display: flex; }
    div:has(> span) { color: red; }
  }`);
  return sheet;
}

function baseSelectors(sheet: CSSStyleSheet) {
  return Array.from(
    (sheet.cssRules[0] as CSSLayerBlockRule).cssRules,
    (rule) => (rule as CSSStyleRule).selectorText
  );
}

function connectDiffSheet(sheet: CSSStyleSheet) {
  const element = document.createElement('diffs-container');
  const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [sheet];
  container.append(element);
  return shadow;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  captured.props = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe('StyledDiffCodeView', () => {
  it('passes a referentially stable options object across re-renders when inputs are unchanged', async () => {
    const options: StyledDiffCodeViewOptions<undefined> = {
      theme: 'pierre-light',
      themeType: 'light',
      diffStyle: 'unified',
      overflow: 'wrap',
    };
    const items: never[] = [];

    await act(async () => {
      root.render(<StyledDiffCodeView items={items} options={options} unsafeCSSExtra="/* a */" />);
    });
    const firstOptions = captured.props?.options as Record<string, unknown>;

    await act(async () => {
      root.render(<StyledDiffCodeView items={items} options={options} unsafeCSSExtra="/* a */" />);
    });
    const secondOptions = captured.props?.options as Record<string, unknown>;
    expect(secondOptions).toBe(firstOptions);
    expect(secondOptions.itemMetrics).toBe(firstOptions.itemMetrics);
    expect(secondOptions.layout).toBe(firstOptions.layout);

    await act(async () => {
      root.render(<StyledDiffCodeView items={items} options={options} unsafeCSSExtra="/* b */" />);
    });
    const thirdOptions = captured.props?.options as Record<string, unknown>;
    expect(thirdOptions).not.toBe(secondOptions);
    expect(thirdOptions.itemMetrics).toBe(secondOptions.itemMetrics);
    expect(thirdOptions.layout).toBe(secondOptions.layout);
  });

  it('enables the worker pool when Worker is defined and falls back when Worker is undefined', async () => {
    await act(async () => {
      root.render(<StyledDiffCodeView items={[]} />);
    });
    expect(captured.props?.disableWorkerPool).toBe(true);

    vi.stubGlobal('Worker', class FakeWorker {});
    await act(async () => {
      root.render(<StyledDiffCodeView items={[]} />);
    });
    expect(captured.props?.disableWorkerPool).toBe(false);
  });

  it('cleans the shared base layer through one detached container across mounts', async () => {
    const sheet = diffSheet();
    const construct = vi.fn();
    const connect = vi.fn();
    customElements.define(
      'diffs-container',
      class extends HTMLElement {
        constructor() {
          super();
          construct();
          this.attachShadow({ mode: 'open' }).adoptedStyleSheets = [sheet];
        }
        connectedCallback() {
          connect();
        }
      }
    );

    await act(async () => root.render(<StyledDiffCodeView items={[]} />));
    expect(baseSelectors(sheet)).toEqual(['[data-custom-styles]', 'div:has(> span)']);

    const readRules = vi.spyOn(sheet, 'cssRules', 'get');
    await act(async () => root.render(null));
    await act(async () => root.render(<StyledDiffCodeView items={[]} />));
    expect(construct).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
    expect(readRules).not.toHaveBeenCalled();
    readRules.mockRestore();
  });

  it.each([true, false])('handles late definition (still mounted: %s)', async (mounted) => {
    let define!: () => void;
    const whenDefined = vi.fn(() => new Promise<void>((resolve) => (define = resolve)));
    vi.stubGlobal('customElements', { get: () => undefined, whenDefined });

    await act(async () => root.render(<StyledDiffCodeView items={[]} />));
    expect(whenDefined).toHaveBeenCalledWith('diffs-container');
    if (!mounted) await act(async () => root.render(null));

    const sheet = diffSheet();
    connectDiffSheet(sheet);
    await act(async () => define());
    expect(baseSelectors(sheet)).toHaveLength(mounted ? 2 : 3);
  });

  it.each(['adoptedStyleSheets', 'cssRules', 'deleteRule'] as const)(
    'skips unavailable or throwing %s',
    (property) => {
      const sheet = diffSheet();
      const shadow = connectDiffSheet(sheet);
      const target = {
        adoptedStyleSheets: shadow,
        cssRules: sheet,
        deleteRule: sheet.cssRules[0]!,
      }[property];
      Object.defineProperty(target, property, { configurable: true, value: undefined });
      expect(stripPierreDeadHasRule).not.toThrow();
      const fail = () => {
        throw new Error('CSSOM unavailable');
      };
      const descriptor = property === 'deleteRule' ? { value: fail } : { get: fail };
      Object.defineProperty(target, property, descriptor);
      expect(stripPierreDeadHasRule).not.toThrow();
    }
  );
});
