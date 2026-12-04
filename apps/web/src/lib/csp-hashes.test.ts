import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
// The injector is a build-time .mjs (runs in `postbuild`); we exercise its pure
// hash-collection helper here so the strict-CSP contract (ADR-0015) is covered
// by the unit suite, not only by the e2e run against the built site.
import { collectScriptHashes, collectStyleHashes } from '../../scripts/inject-csp-hashes.mjs';

const sha256 = (s: string) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

describe('collectScriptHashes (strict-CSP script-src pinning)', () => {
  it('hashes an executable inline script over its exact text content', () => {
    const body = "\n  console.log('hi');\n";
    const hashes = collectScriptHashes(`<script>${body}</script>`);
    expect([...hashes]).toEqual([sha256(body)]);
  });

  it('skips external scripts — they are covered by the host allowlist', () => {
    const hashes = collectScriptHashes('<script src="/_astro/app.js"></script>');
    expect(hashes.size).toBe(0);
  });

  it('skips non-executable blocks (JSON-LD, import maps) that script-src does not govern', () => {
    const html =
      '<script type="application/ld+json">{"@type":"Org"}</script>' +
      '<script type="importmap">{}</script>';
    expect(collectScriptHashes(html).size).toBe(0);
  });

  it('treats module and text/javascript scripts as executable', () => {
    const html = '<script type="module">a()</script><script type="text/javascript">b()</script>';
    expect(collectScriptHashes(html)).toEqual(new Set([sha256('a()'), sha256('b()')]));
  });

  it('deduplicates identical inline scripts across a document (and pages)', () => {
    const one = '<script>init()</script>';
    expect(collectScriptHashes(one + one).size).toBe(1);
  });

  it.each([
    ['a space', '</script >'],
    ['a newline', '</script\n>'],
    ['tabs, newlines, and a bare attribute', '</script\t\n bar>'],
    ['an attribute', '</script foo="bar">'],
    ['a self-closing slash', '</script/>'],
    ['upper case', '</SCRIPT>'],
  ])('ends an inline script at an end tag with %s', (_, endTag) => {
    // The body ends at the first end tag the HTML tokenizer recognises; a
    // narrower match would run on to the next `</script>` and hash both.
    const html = `<script>a()${endTag}<p>between</p><script>b()</script>`;
    expect(collectScriptHashes(html)).toEqual(new Set([sha256('a()'), sha256('b()')]));
  });

  it('matches upper- and mixed-case script tags', () => {
    expect([...collectScriptHashes('<SCRIPT>a()</SCRIPT>')]).toEqual([sha256('a()')]);
    expect([...collectScriptHashes('<sCrIpT>a()</ScRiPt>')]).toEqual([sha256('a()')]);
  });

  it.each([
    ['a longer tag name', 'x = "</scripts>"; y()'],
    ['a hyphenated tag name', 'x = "</script-x>"; y()'],
    ['a dotted tag name', 'x = "</script.x>"; y()'],
    ['a bare </script followed by a quote', "s.indexOf('</script'); y('>')"],
  ])('does not end a script at %s', (_, body) => {
    // The tokenizer ends script data only at `</script` + whitespace, `/` or
    // `>`; anything else is body text and stays inside the hash.
    const html = `<script>${body}</script><script>b()</script>`;
    expect(collectScriptHashes(html)).toEqual(new Set([sha256(body), sha256('b()')]));
  });

  it('accumulates into a shared sink across documents', () => {
    const sink = new Set<string>();
    collectScriptHashes('<script>a()</script>', sink);
    collectScriptHashes('<script>b()</script>', sink);
    expect(sink.size).toBe(2);
  });
});

describe('collectStyleHashes (strict-CSP style-src pinning)', () => {
  it('hashes a style element over its exact text content', () => {
    const body = '.a{--x:1}';
    expect([...collectStyleHashes(`<style>${body}</style>`)]).toEqual([sha256(body)]);
  });

  it('hashes style elements regardless of attributes (media, data-*)', () => {
    const hashes = collectStyleHashes('<style media="print">.p{display:none}</style>');
    expect([...hashes]).toEqual([sha256('.p{display:none}')]);
  });

  it.each([
    ['a space', '</style >'],
    ['a newline and an attribute', '</style\nfoo="bar">'],
    ['upper case', '</STYLE>'],
  ])('ends a style element at an end tag with %s', (_, endTag) => {
    const html = `<style>.a{}${endTag}<style>.b{}</style>`;
    expect(collectStyleHashes(html)).toEqual(new Set([sha256('.a{}'), sha256('.b{}')]));
  });

  it('does not end a style element at a hyphenated tag name such as </style-x>', () => {
    const body = '.a{content:"</style-x>"}';
    const html = `<style>${body}</style><style>.b{}</style>`;
    expect(collectStyleHashes(html)).toEqual(new Set([sha256(body), sha256('.b{}')]));
  });

  it('deduplicates identical style blocks across documents via a shared sink', () => {
    const sink = new Set<string>();
    collectStyleHashes('<style>.a{}</style>', sink);
    collectStyleHashes('<style>.a{}</style><style>.b{}</style>', sink);
    expect(sink.size).toBe(2);
  });

  it('does not confuse styles with scripts', () => {
    const html = '<style>.a{}</style><script>b()</script>';
    expect(collectStyleHashes(html).size).toBe(1);
    expect(collectScriptHashes(html).size).toBe(1);
  });
});
