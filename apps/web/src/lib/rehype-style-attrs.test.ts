import { describe, expect, it } from 'vitest';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import { rehypeStyleAttrsToClasses } from './rehype-style-attrs';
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
    expect(cssOf(tree)).toBe(`.${preCls}{background-color:#24292e}.${spanCls}{color:#F97583}`);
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

  it('fails the build on declarations that could break out of the rule or the element', () => {
    for (const style of ['color:red}body{display:none', 'x:</style><script>', 'a:{b}']) {
      expect(() => run(root(el('p', { style })))).toThrow(/rehype-style-attrs/);
    }
  });
});

describe('rehypeStyleAttrsToClasses in the markdown pipeline (after Shiki)', () => {
  it('a highlighted fenced code block renders with no style attributes', async () => {
    const processor = await createMarkdownProcessor({
      rehypePlugins: [rehypeStyleAttrsToClasses],
    });
    const { code: html } = await processor.render(
      "## Setup\n\n```php\ndefine( 'DB_NAME', 'x' );\n```\n",
    );
    expect(html).toContain('<pre');
    expect(html).not.toMatch(/\sstyle=/);
    const css = html.match(/<style>([^<]*)<\/style>/)?.[1] ?? '';
    // The theme survives: the <pre> background and at least one token colour.
    expect(css).toMatch(/\.md-s-[0-9a-z]+\{background-color:#[0-9a-fA-F]{6};color:/);
    expect(css.match(/\.md-s-[0-9a-z]+\{color:#[0-9a-fA-F]{6}\}/g)?.length).toBeGreaterThan(0);
    // Every class the block defines is used, and every md-s class used is defined.
    const defined = new Set(css.match(/md-s-[0-9a-z]+/g));
    const used = new Set(html.replace(/<style>[^<]*<\/style>/, '').match(/md-s-[0-9a-z]+/g));
    expect([...used].sort()).toEqual([...defined].sort());
    // The block precedes the code it styles.
    expect(html.indexOf('<style>')).toBeLessThan(html.indexOf('<pre'));
  });
});
