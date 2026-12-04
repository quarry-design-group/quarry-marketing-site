/**
 * rehype plugin: moves the `style=""` attributes in an MDX body's hast into a
 * hashed `<style>` block.
 *
 * The strict CSP (ADR-0015) hash-pins inline `<style>` elements and allows no
 * style *attributes* (those would need CSP's 'unsafe-hashes' weakening), so a
 * `style=""` in the emitted HTML is blocked by `style-src-attr` and its rule
 * silently never applies. Astro's Shiki highlighter writes every fenced code
 * block's theme as exactly that: the `<pre>` background and one colour per
 * token span.
 *
 * This plugin runs after the highlighter (MDX applies user rehype plugins after
 * Shiki and rehype-raw) and moves each hast element's declarations into a
 * generated scope class, the same mechanism `style-scope.ts` gives components.
 * The rules go into one `<style>` element per document whose text the
 * postbuild injector hashes like any other inline style. The class is a pure
 * hash of the declarations and the rules are sorted by class, so a document's
 * block depends only on the set of declarations it uses: identical sets give
 * an identical block and share one CSP hash across documents. The block is
 * placed immediately before the top-level node holding the first styled
 * element, so it is parsed before the content it styles.
 *
 * Scope: hast elements only — what the highlighter, other rehype plugins and
 * raw HTML produce. A `style` prop written as JSX in MDX is an `mdxJsx*` node
 * and is not converted; the e2e CSP gate (tests/e2e/csp.spec.ts) catches it on
 * the built page. Rehype plugins registered after this one are not converted
 * either, so it stays last in `astro.config.mjs`.
 *
 * Precedence: each element carries one generated class, so the rules never
 * compete with each other. They are unlayered and outrank Tailwind's layered
 * base and component styles, as the attributes did, but not a more specific
 * unlayered rule: an Astro-scoped `.prose :global(pre)` rule (0,2,1) beats
 * `.md-s-…` (0,1,0), so `Prose` must not set colour or background on code.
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

/**
 * Declarations that cannot move into a generated rule safely: braces and angle
 * brackets could end the rule or the `<style>` element, and a backslash, a
 * comment opener/closer or an unterminated string could swallow the rules
 * after it in the block.
 */
const isUnsafe = (declarations: string): boolean =>
  /[{}<>\\]|\/\*|\*\//.test(declarations) || hasUnterminatedString(declarations);

/** A quoted string left open at the end, or broken by a newline (CSS ends a
 *  string at either). Backslashes are already rejected, so no escapes. */
const hasUnterminatedString = (declarations: string): boolean => {
  let open: string | undefined;
  for (const ch of declarations) {
    if (open) {
      if (ch === open) open = undefined;
      else if (ch === '\n' || ch === '\r' || ch === '\f') return true;
    } else if (ch === '"' || ch === "'") {
      open = ch;
    }
  }
  return open !== undefined;
};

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
    /** scope class → declarations. */
    const rules = new Map<string, string>();
    /** Index of the top-level node that holds the first styled element. */
    let anchor: number | undefined;

    const walk = (node: HastNode, top: number): void => {
      const props = node.properties;
      if (node.type === 'element' && props && props.style !== undefined) {
        const declarations = String(props.style).trim().replace(/;\s*$/, '').trim();
        delete props.style;
        if (declarations) {
          if (isUnsafe(declarations)) {
            throw new Error(
              `rehype-style-attrs: <${node.tagName} style="${declarations}"> carries characters ({ } < > \\ /* or an unterminated string) that cannot move into a generated rule; remove the attribute from the content`,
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

    const css = [...rules]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([cls, declarations]) => `.${cls}{${declarations}}`)
      .join('');
    tree.children.splice(anchor, 0, {
      type: 'element',
      tagName: 'style',
      properties: {},
      children: [{ type: 'text', value: css }],
    });
  };
}
