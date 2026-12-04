import { test, expect } from '@playwright/test';
import { rehypeStyleAttrsToClasses } from '../../apps/web/src/lib/rehype-style-attrs';

/**
 * Declaration isolation in the generated style block (ADR-0015), checked in the
 * browser engine. `rehypeStyleAttrsToClasses` moves every element's `style=""`
 * declarations into one shared block of `.md-s-…{…}` rules. A declaration still
 * open when its rule's `}` arrives carries into the rules after it, so the
 * plugin fails the build on unbalanced values. The unit tests cover which
 * inputs it rejects. This spec covers the other half in Chromium: every form
 * the plugin accepts closes inside its own rule, so a valid rule written after
 * it still applies.
 */

type Node = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
  value?: string;
};

/** The rule the plugin writes for one element's declarations. */
const ruleFor = (declarations: string): string => {
  const tree: Node = {
    type: 'root',
    children: [
      { type: 'element', tagName: 'span', properties: { style: declarations }, children: [] },
    ],
  };
  rehypeStyleAttrsToClasses()(tree);
  return tree.children![0]!.children![0]!.value!;
};

/** The colour the `.valid` span computes when `css` is the page's only stylesheet. */
const validColour = async (page: import('@playwright/test').Page, css: string): Promise<string> => {
  await page.setContent(
    `<style>${css}</style><span class="probe">a</span><span class="valid">b</span>`,
  );
  return page.locator('.valid').evaluate((el) => getComputedStyle(el).color);
};

const VALID = '.valid{color:rgb(1, 2, 3)}';

/** Accepted by the plugin and written ahead of a valid rule (the riskiest order). */
const ACCEPTED = [
  'line-height:var(--line-height, 1.5)',
  'width:calc((1px + 2px) * 2)',
  'grid-template-columns:[a] 1fr [b]',
  'content:var(--x, ")")',
  "content:'(['",
  'background:url(data:,a)',
  'background:url("data:,a)b")',
  'color:#79C0FF',
];

test.describe('generated style block: declaration isolation in Chromium', () => {
  test('the guard has something to catch: an open var() swallows the next rule', async ({
    page,
  }) => {
    // Written by hand: the plugin refuses to emit this rule.
    expect(await validColour(page, `.probe{line-height:var(--line-height}${VALID}`)).not.toBe(
      'rgb(1, 2, 3)',
    );
  });

  for (const declarations of ACCEPTED) {
    test(`a valid rule after "${declarations}" still applies`, async ({ page }) => {
      const rule = ruleFor(declarations).replace(/^\.md-s-[a-z0-9]+\{/, '.probe{');
      expect(rule).toBe(`.probe{${declarations}}`);
      expect(await validColour(page, `${rule}${VALID}`)).toBe('rgb(1, 2, 3)');
    });
  }
});
