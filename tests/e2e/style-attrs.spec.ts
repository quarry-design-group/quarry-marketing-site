import { test, expect, type Page } from '@playwright/test';
import { rehypeStyleAttrsToClasses } from '../../apps/web/src/lib/rehype-style-attrs';
import { BALANCED_DECLARATIONS } from '../../apps/web/src/lib/rehype-style-attrs.fixtures';

/**
 * Declaration isolation in the generated style block (ADR-0015), checked in the
 * browser engine. `rehypeStyleAttrsToClasses` moves every element's `style=""`
 * declarations into one shared block of `.md-s-…{…}` rules. A declaration still
 * open when its rule's `}` arrives carries into the rules after it, so the
 * plugin fails the build on unbalanced values. The unit test covers which forms
 * it rejects and accepts, from the same fixture list. This spec covers the
 * other half in Chromium: each accepted form closes inside its own rule, so a
 * valid rule written after it still applies.
 */

/** The slice of a hast tree the plugin reads and writes. */
type HastNode = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  value?: string;
};

/** The rule the plugin writes for one element's declarations. */
const ruleFor = (declarations: string): string => {
  const tree: HastNode = {
    type: 'root',
    children: [
      { type: 'element', tagName: 'span', properties: { style: declarations }, children: [] },
    ],
  };
  rehypeStyleAttrsToClasses()(tree);
  return tree.children![0]!.children![0]!.value!;
};

/** The colour the `.valid` span computes when `css` is the page's only stylesheet. */
const validColour = async (page: Page, css: string): Promise<string> => {
  await page.setContent(
    `<style>${css}</style><span class="probe">a</span><span class="valid">b</span>`,
  );
  return page.locator('.valid').evaluate((span) => getComputedStyle(span).color);
};

const VALID = '.valid{color:rgb(1, 2, 3)}';

test.describe('generated style block: declaration isolation in Chromium', () => {
  // Written by hand: the plugin refuses to emit these rules. Each shows a form
  // the guard rejects swallowing the valid rule after it.
  for (const unbalanced of ['line-height:var(--line-height', 'x:#url((a)']) {
    test(`the guard has something to catch: "${unbalanced}" swallows the next rule`, async ({
      page,
    }) => {
      expect(await validColour(page, `.probe{${unbalanced}}${VALID}`)).not.toBe('rgb(1, 2, 3)');
    });
  }

  // Each accepted form, written ahead of a valid rule (the riskiest order).
  for (const declarations of BALANCED_DECLARATIONS) {
    test(`a valid rule after "${declarations}" still applies`, async ({ page }) => {
      const rule = ruleFor(declarations).replace(/^\.md-s-[a-z0-9]+\{/, '.probe{');
      expect(rule).toBe(`.probe{${declarations}}`);
      expect(await validColour(page, `${rule}${VALID}`)).toBe('rgb(1, 2, 3)');
    });
  }
});
