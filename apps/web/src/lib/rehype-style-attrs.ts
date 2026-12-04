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
 * Declarations that cannot move into a generated rule safely. Every element's
 * declarations share one block, so a declaration that is still open when its
 * rule's `}` arrives carries into the rules after it. Braces and angle
 * brackets could end the rule or the `<style>` element. A backslash could
 * escape a delimiter or a quote, and a comment opener or closer could hide the
 * rules after it. An unclosed component value (see `isBalanced`) consumes
 * the `}` and the rule after it. Rejecting backslashes outright leaves no
 * escapes for the balance scan to read.
 *
 * An unsafe declaration fails the build instead of being dropped. Dropping it
 * would lose its styling with no CSP violation and no `style=""` for the e2e
 * gate to see, the silent failure this plugin exists to remove. The content
 * and the rehype plugins that run before this one are both in the repository,
 * so the error names the element and its declarations, and the fix belongs at
 * the source.
 */
const isUnsafe = (declarations: string): boolean =>
  /[{}<>\\]|\/\*|\*\//.test(declarations) || !isBalanced(declarations);

const NEWLINE = /[\n\r\f]/;
const WHITESPACE = /[ \t\n\r\f]/;
/** A character that can continue a CSS identifier (CSS Syntax §4.2). */
const isNameChar = (ch: string | undefined): boolean =>
  ch !== undefined && (/[\w-]/.test(ch) || ch.charCodeAt(0) >= 0x80);

/**
 * Whether the declarations are balanced CSS component values, judged
 * conservatively against the CSS tokenizer (CSS Syntax §4.3). Every `(` and
 * `[` must close in order, and every string must close on its own line. An
 * open function or block, such as `var(--x`, swallows the rule's `}` and the
 * rule after it. An open string swallows the rest of the line, which is the
 * whole block. A closer without its opener swallows nothing, but it is
 * rejected too, to stay on the safe side.
 *
 * The browser can read `url(` two ways. After a name boundary it is an
 * unquoted url token that ends at the first `)`. After `#`, `@` or a NUL
 * (which becomes a name character) it is an ordinary function or block whose
 * contents are scanned. So unquoted url contents may hold no quote,
 * parenthesis or bracket, and both readings then close at the same `)` with
 * nothing left open. Backslashes are rejected before this scan, so there are
 * no escapes to read.
 */
const isBalanced = (declarations: string): boolean => {
  const s = declarations;
  const closers: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"' || ch === "'") {
      const end = s.indexOf(ch, i + 1);
      if (end === -1 || NEWLINE.test(s.slice(i + 1, end))) return false;
      i = end;
    } else if (ch === '(') {
      let next = i + 1;
      while (next < s.length && WHITESPACE.test(s[next]!)) next++;
      const unquotedUrl =
        /url$/i.test(s.slice(0, i)) && !isNameChar(s[i - 4]) && s[next] !== '"' && s[next] !== "'";
      if (unquotedUrl) {
        const end = s.indexOf(')', i + 1);
        if (end === -1 || /["'(\[\]]/.test(s.slice(i + 1, end))) return false;
        i = end;
      } else {
        closers.push(')');
      }
    } else if (ch === '[') {
      closers.push(']');
    } else if (ch === ')' || ch === ']') {
      if (closers.pop() !== ch) return false;
    }
  }
  return closers.length === 0;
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
              `rehype-style-attrs: <${node.tagName} style="${declarations}"> cannot move into a generated rule: it carries { } < > \\ /* or */, or an unclosed parenthesis, bracket or string that would swallow the rules after it (a stray closer, or a quote, parenthesis or bracket inside an unquoted url(), is rejected too); fix the content or the rehype plugin that wrote it`,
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
