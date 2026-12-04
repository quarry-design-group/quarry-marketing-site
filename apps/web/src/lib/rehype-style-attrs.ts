/**
 * rehype plugin: no `style=""` attribute leaves a rendered markdown body.
 *
 * The strict CSP (ADR-0015) hash-pins inline `<style>` elements and allows no
 * style *attributes* (those would need CSP's 'unsafe-hashes' weakening), so a
 * `style=""` in the emitted HTML is blocked by `style-src-attr` and its rule
 * silently never applies. Astro's Shiki highlighter writes every fenced code
 * block's theme as exactly that: the `<pre>` background and one colour per
 * token span.
 *
 * This plugin runs after the highlighter (MDX applies user rehype plugins after
 * Shiki) and moves each element's declarations into a generated scope class,
 * the same mechanism `style-scope.ts` gives components. The rules go into one
 * `<style>` element per document whose text the postbuild injector hashes
 * like any other inline style. The class is a pure hash of the declarations,
 * so identical input → identical block → a stable CSP hash, and identical
 * declarations share one rule. The block is placed immediately before the
 * top-level node holding the first styled element, so it is parsed before the
 * content it styles.
 *
 * The generated rules are unlayered, so they outrank Tailwind's layered base
 * and component styles the way the original attributes did.
 */
import { styleScope } from './style-scope';

/** The slice of a hast node this plugin reads and writes. */
interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  value?: string;
}

/** Characters that could end the generated rule or the `<style>` element. */
const UNSAFE = /[{}<>]/;

/** Class prefix of the generated scope classes ("markdown style"). */
export const STYLE_ATTR_CLASS_PREFIX = 'md-s';

/** An element's existing classes, whichever key (`className`, `class`) holds them. */
const classesOf = (props: Record<string, unknown>): string[] => {
  const out: string[] = [];
  for (const value of [props.className, props.class]) {
    if (Array.isArray(value)) out.push(...value.map(String));
    else if (typeof value === 'string') out.push(...value.split(/\s+/).filter(Boolean));
  }
  return out;
};

export function rehypeStyleAttrsToClasses() {
  return (tree: HastNode): void => {
    /** scope class → declarations, in document order (a stable block). */
    const rules = new Map<string, string>();
    /** Index of the top-level node that holds the first styled element. */
    let anchor: number | undefined;

    const walk = (node: HastNode, top: number): void => {
      const props = node.properties;
      if (node.type === 'element' && props && props.style !== undefined) {
        const declarations = String(props.style).trim().replace(/;\s*$/, '').trim();
        delete props.style;
        if (declarations) {
          if (UNSAFE.test(declarations)) {
            throw new Error(
              `rehype-style-attrs: <${node.tagName} style="${declarations}"> carries characters ({ } < >) that cannot move into a generated rule; remove the attribute from the content`,
            );
          }
          const cls = styleScope(STYLE_ATTR_CLASS_PREFIX, declarations);
          const existing = rules.get(cls);
          if (existing !== undefined && existing !== declarations) {
            throw new Error(
              `rehype-style-attrs: scope class ${cls} collides for "${existing}" and "${declarations}"`,
            );
          }
          rules.set(cls, declarations);
          const classes = classesOf(props);
          delete props.class;
          props.className = [...classes, cls];
          anchor ??= top;
        }
      }
      node.children?.forEach((child) => walk(child, top));
    };

    tree.children?.forEach((child, index) => walk(child, index));
    if (anchor === undefined || !tree.children) return;

    const css = [...rules].map(([cls, declarations]) => `.${cls}{${declarations}}`).join('');
    tree.children.splice(anchor, 0, {
      type: 'element',
      tagName: 'style',
      properties: {},
      children: [{ type: 'text', value: css }],
    });
  };
}
