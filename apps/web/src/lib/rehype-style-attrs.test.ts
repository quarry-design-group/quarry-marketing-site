import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { unified } from '@astrojs/markdown-remark';
import { rehypeStyleAttrsToClasses } from './rehype-style-attrs';
import { shikiConfig } from './code-theme';
import { styleScope } from './style-scope';

/** Minimal hast builders — the plugin only reads type/tagName/properties/children. */
type Node = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
  value?: string;
};
const el = (tagName: string, properties: Record<string, unknown> = {}, children: Node[] = []) => ({
  type: 'element',
  tagName,
  properties,
  children,
});
const text = (value: string): Node => ({ type: 'text', value });
const root = (...children: Node[]): Node => ({ type: 'root', children });

const run = (tree: Node): Node => {
  rehypeStyleAttrsToClasses()(tree);
  return tree;
};
const styleBlocks = (tree: Node) => (tree.children ?? []).filter((n) => n.tagName === 'style');
const cssOf = (tree: Node) => styleBlocks(tree)[0]?.children?.[0]?.value;

describe('rehypeStyleAttrsToClasses (no style="" under the strict CSP)', () => {
  it('moves every style attribute into a scope class and one <style> block', () => {
    const span = el('span', { style: 'color:#F97583' }, [text('define')]);
    const pre = el('pre', { className: ['astro-code'], style: 'background-color:#24292e' }, [
      el('code', {}, [span]),
    ]);
    const tree = run(root(el('h3', {}, [text('Heading')]), pre));

    const preCls = styleScope('md-s', 'background-color:#24292e');
    const spanCls = styleScope('md-s', 'color:#F97583');
    expect(pre.properties).toEqual({ className: ['astro-code', preCls] });
    expect(span.properties).toEqual({ className: [spanCls] });
    expect(styleBlocks(tree)).toHaveLength(1);
    const rules = [`.${preCls}{background-color:#24292e}`, `.${spanCls}{color:#F97583}`];
    expect(cssOf(tree)).toBe(rules.sort().join(''));
  });

  it('places the block right before the top-level node holding the first styled element', () => {
    const tree = run(
      root(
        el('h2', {}, [text('A')]),
        el('p', {}, [text('b')]),
        el('div', {}, [el('pre', { style: 'color:red' })]),
        el('pre', { style: 'color:blue' }),
      ),
    );
    expect(tree.children?.map((n) => n.tagName)).toEqual(['h2', 'p', 'style', 'div', 'pre']);
  });

  it('shares one rule between identical declarations, ignoring a trailing semicolon', () => {
    const tree = run(
      root(
        el('pre', { style: 'color:red;' }),
        el('pre', { style: ' color:red ' }),
        el('pre', { style: 'color:red' }),
      ),
    );
    const cls = styleScope('md-s', 'color:red');
    expect(cssOf(tree)).toBe(`.${cls}{color:red}`);
  });

  it('is deterministic: identical documents yield an identical block (a stable CSP hash)', () => {
    const doc = () =>
      root(
        el('pre', { style: 'background-color:#24292e;color:#e1e4e8' }, [
          el('span', { style: 'color:#79B8FF' }),
          el('span', { style: 'color:#9ECBFF' }),
        ]),
      );
    expect(cssOf(run(doc()))).toBe(cssOf(run(doc())));
  });

  it('depends only on the set of declarations, so documents using the same set share a hash', () => {
    const a = run(root(el('span', { style: 'color:red' }), el('span', { style: 'color:blue' })));
    const b = run(root(el('span', { style: 'color:blue' }), el('span', { style: 'color:red' })));
    expect(cssOf(a)).toBe(cssOf(b));
  });

  it('merges with existing classes under either hast key', () => {
    const a = el('span', { class: 'line token', style: 'color:red' });
    const b = el('span', { className: ['line'], style: 'color:red' });
    run(root(a, b));
    const cls = styleScope('md-s', 'color:red');
    expect(a.properties).toEqual({ className: ['line', 'token', cls] });
    expect(b.properties).toEqual({ className: ['line', cls] });
  });

  it('drops an empty style attribute without emitting a rule', () => {
    const p = el('p', { style: ' ; ' }, [text('x')]);
    const tree = run(root(p));
    expect(p.properties).toEqual({});
    expect(styleBlocks(tree)).toHaveLength(0);
  });

  it('leaves a document without style attributes untouched', () => {
    const tree = root(el('p', { className: ['credit'] }, [text('x')]));
    const before = JSON.stringify(tree);
    expect(JSON.stringify(run(tree))).toBe(before);
  });

  it('fails the build on declarations that could break the rule, the block or the element', () => {
    const unsafe = [
      'color:red}body{display:none',
      'x:</style><script>',
      'a:{b}',
      'content:x\\',
      'color:red/*',
      'color:red*/',
      "font-family:'Open",
      'content:"a',
      // Even quote counts, but the double-quoted string never closes.
      `content:'a"b' "c`,
      // A newline ends a CSS string.
      'content:"a\nb"',
    ];
    for (const style of unsafe) {
      expect(() => run(root(el('p', { style }))), style).toThrow(/rehype-style-attrs/);
    }
  });

  it('accepts balanced quotes', () => {
    const p = el('p', { style: 'font-family:\'Fira Code\', "Mono"' });
    expect(cssOf(run(root(p)))).toContain(`font-family:'Fira Code', "Mono"`);
  });

  it('fails the build on unbalanced component values, which swallow the rules after them', () => {
    const unbalanced = [
      'line-height:var(--line-height',
      'color:rgb(0 0 0',
      'width:calc((1px + 2px) * 2',
      'grid-template-columns:[a 1fr',
      'width:calc(1px))',
      'grid-area:a]',
      'color:red)',
      'width:min(1px, [a)]',
      // A parenthesis inside a string does not close the function.
      'content:var(--x, ")"',
      'background:url(a.png',
      'background:url(  "a.png"',
      // An unquoted url() ends at its first ")"; the quote after it opens a string.
      "background:url(a'b)c')",
      'background:URL(a.png',
    ];
    for (const style of unbalanced) {
      expect(() => run(root(el('span', { style }))), style).toThrow(/rehype-style-attrs/);
    }
  });

  it('fails the build on a malformed declaration ahead of a valid rule instead of shipping both', () => {
    // Unguarded, ".<malformed>{line-height:var(--line-height}.<valid>{color:…}"
    // reads as one open var() to the end of the block, so the valid colour is
    // lost (tests/e2e/style-attrs.spec.ts shows the accepted forms in Chromium).
    const malformed = el('span', { style: 'line-height:var(--line-height' });
    const valid = el('span', { style: 'color:#79C0FF' });
    expect(() => run(root(el('pre', {}, [malformed, valid])))).toThrow(
      /style="line-height:var\(--line-height"/,
    );
    // The valid rule alone moves as before.
    const tree = run(root(el('pre', {}, [el('span', { style: 'color:#79C0FF' })])));
    expect(cssOf(tree)).toBe(`.${styleScope('md-s', 'color:#79C0FF')}{color:#79C0FF}`);
  });

  it('accepts balanced functions, brackets, strings and url() tokens', () => {
    const balanced = [
      'line-height:var(--line-height, 1.5)',
      'width:calc((1px + 2px) * 2)',
      'grid-template-columns:[a] 1fr [b]',
      'width:min(1px, var(--x, calc(2px)))',
      'content:")"',
      "content:'(['",
      'content:var(--x, ")")',
      'background:url(/a.png)',
      'background:url( /a.png )',
      'background:url("a)b.png")',
      "background:url('a(b.png')",
      // Not a url token: the function name only ends in "url".
      'background:my-url(")")',
    ];
    for (const style of balanced) {
      const tree = run(root(el('span', { style })));
      expect(cssOf(tree), style).toBe(`.${styleScope('md-s', style)}{${style}}`);
    }
  });
});

/** WCAG relative luminance and contrast ratio of two `#rrggbb` colours. */
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** Fenced code in the languages a post is likely to show, comments included. */
const FIXTURE = [
  '## Setup',
  '',
  '```php',
  '// Database settings',
  "define( 'DB_NAME', 'database_name_here' ); /* name */",
  "$table_prefix = 'wp_'; # prefix",
  'function f( $x ) { return $x * 2 + 0x1F; }',
  '```',
  '',
  '```ts',
  '/** Doc comment. */',
  'export const n: number = 42; // trailing',
  'class A extends B { private x = `t${n}`; }',
  '```',
  '',
  '```bash',
  '# comment',
  'export FOO="bar" && echo $FOO | grep -c 1',
  '```',
  '',
  '```css',
  '/* comment */',
  '.a:hover > b { color: red; margin: 1px !important; }',
  '```',
  '',
  '```json',
  '{ "a": [1, true, null, "s"] }',
  '```',
  '',
  '```html',
  '<!-- comment --><a href="/x" class="y">z</a>',
  '```',
  '',
].join('\n');

describe('rehypeStyleAttrsToClasses in the MDX pipeline the site builds with', () => {
  it('a highlighted fenced code block compiles with no style props and a readable theme', async () => {
    const renderer = await unified({ rehypePlugins: [rehypeStyleAttrsToClasses] })
      .createMdxRenderer!(
      {
        syntaxHighlight: { type: 'shiki', excludeLangs: ['math'] },
        shikiConfig,
        gfm: true,
        smartypants: true,
      },
      { optimize: false, srcDir: new URL('../', import.meta.url), sourcemap: false },
    );
    const { code } = await renderer.process(
      FIXTURE,
      fileURLToPath(new URL('../content/posts/fixture/index.mdx', import.meta.url)),
      {},
    );

    // The compiled component passes no style prop to any element (the
    // `_components` map names `style: "style"` itself, so it is left out)…
    expect(code.replace(/const _components = \{[^}]*\};/, '')).not.toMatch(/\bstyle: /);
    // …and carries exactly one generated block, emitted verbatim via set:html.
    const blocks = [...code.matchAll(/"set:html": "([^"]*)"/g)].map((m) => m[1]!);
    expect(blocks).toHaveLength(1);
    const css = blocks[0]!;
    // Every class the block defines is used, and every md-s class used is defined.
    const defined = new Set(css.match(/md-s-[0-9a-z]+/g));
    const used = new Set(code.replace(css, '').match(/md-s-[0-9a-z]+/g));
    expect([...used].sort()).toEqual([...defined].sort());

    // The theme survives: the <pre> background and the token colours, and every
    // token colour holds WCAG AA (4.5:1) on that background (AGENTS.md §7).
    // The <pre> background is the rule on the class the <pre> itself carries.
    const preCls = code.match(/class: "astro-code[^"]*\b(md-s-[0-9a-z]+)"/)?.[1];
    expect(preCls).toBeDefined();
    const bg = css.match(
      new RegExp(String.raw`\.${preCls}\{background-color:(#[0-9a-fA-F]{6})`),
    )?.[1];
    expect(bg).toBeDefined();
    const colours = [...css.matchAll(/(?<!-)color:(#[0-9a-fA-F]{6})/g)].map((m) => m[1]!);
    expect(colours.length).toBeGreaterThan(5);
    for (const colour of colours) {
      expect(contrast(colour, bg!), `${colour} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
