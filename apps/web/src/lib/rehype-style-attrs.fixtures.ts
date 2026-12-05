/**
 * Declaration fixtures for `rehypeStyleAttrsToClasses`, shared by its unit
 * test (which forms it accepts and rejects) and `tests/e2e/style-attrs.spec.ts`
 * (that, in Chromium, a valid rule written after each accepted form still
 * applies). One list keeps the two in step.
 */

/** Unclosed or unmatched component values: the plugin fails the build on each. */
export const UNBALANCED_DECLARATIONS = [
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
  'background:url(data:,a',
  'background:url(  "data:,a"',
  'background:URL(data:,a',
  // An unquoted url() ends at its first ")"; the quote after it opens a string.
  "background:url(a'b)c')",
  // After "#", "@" or a NUL, "url(" opens an ordinary block whose contents the
  // browser scans, so unquoted url contents may not hold quotes or brackets.
  'x:#url((a)',
  "x:#url(a'b)",
  'x:@url((a)',
  "x:@url(a'b)",
  'x:\u0000url((a)',
] as const;

/** Balanced forms the plugin accepts and moves. */
export const BALANCED_DECLARATIONS = [
  'color:#79C0FF',
  'line-height:var(--line-height, 1.5)',
  'width:calc((1px + 2px) * 2)',
  'grid-template-columns:[a] 1fr [b]',
  'width:min(1px, var(--x, calc(2px)))',
  'content:")"',
  "content:'(['",
  'content:var(--x, ")")',
  'background:url(data:,a)',
  'background:url( data:,a )',
  'background:url("data:,a)b")',
  "background:url('data:,a(b')",
  'x:#url(data:,a)',
  // Not a url token: the function name only ends in "url".
  'background:my-url(")")',
] as const;
