---
title: "A strict, hash-pinned Content-Security-Policy"
description: "SECURITY.md and the non-functional requirements"
sidebar:
  order: 15
---

<!-- GENERATED from docs/adr/0015-strict-csp-via-build-time-script-hashes.md — do not edit. Run: pnpm --filter @quarry/docs sync -->

:::note[Mirrored doc]
Source of truth: [`docs/adr/0015-strict-csp-via-build-time-script-hashes.md`](https://github.com/quarry-design-group/quarry-marketing-site/blob/master/docs/adr/0015-strict-csp-via-build-time-script-hashes.md). Edit there; this page is generated.
:::

- **Status:** Accepted; amended 2026-12-03 (markdown bodies and the all-routes gate, see [Amendment](#amendment-2026-12-03-markdown-bodies-carry-no-style-attributes-and-the-gate-sweeps-every-built-route)) and 2026-12-04 (end-tag forms the hash collectors accept, see [Amendment](#amendment-2026-12-04-end-tag-forms-the-hash-collectors-accept))
- **Date:** 2026-07-12
- **Deciders:** Engineering, Security

## Context

`SECURITY.md` and the [non-functional requirements](/requirements/non-functional-requirements/)
describe the site as shipping "a strict, reviewed Content-Security-Policy." The
policy in `apps/web/public/_headers`, however, carried `'unsafe-inline'` in
both `script-src` and `style-src`:

```
script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://assets.calendly.com https://static.cloudflareinsights.com
style-src 'self' 'unsafe-inline' https://assets.calendly.com
```

`'unsafe-inline'` in `script-src` permits any injected inline `<script>` to
run, which defeats the XSS protection that is the point of a CSP. Under the
accepted definition — the [Google/W3C strict-CSP guidance](https://web.dev/articles/strict-csp),
nonce- or hash-based with no `'unsafe-inline'` — this policy was **not**
strict, and the gap was disprovable with a single `curl -I`. For the firm's own
security page, an inaccurate claim is itself a defect (AGENTS.md §7).

The site is `output: 'static'` served by Cloudflare Workers Static Assets, with
the CSP delivered as a response header via the static `_headers` file. That
constraint rules out the options that suit dynamic origins:

- **Per-request nonces** (`strict-dynamic` + a fresh nonce per response) need a
  server in the request path. Our HTML is static assets served directly by the
  edge; routing every page through Worker code (`run_worker_first` +
  `HTMLRewriter`) to stamp nonces would add per-request CPU, latency, and cost
  to an intentionally zero-JS, statically-served site — a poor trade.
- **Cloudflare Page Shield** manages CSP from the dashboard, but it generates
  **host-allowlist** directives and monitors/report-only; it does not emit the
  nonces or hashes that remove `'unsafe-inline'`. It is a monitoring and
  tamper-alerting layer, not a mechanism for a strict policy, and it is
  dashboard-managed, at odds with our git + Terraform posture.
- **Astro's built-in CSP** (`csp: true`, stable in Astro 6+) hashes inline
  scripts at build, but delivers them via a per-page `<meta>` tag. A `<meta>`
  CSP cannot express `frame-ancestors`/`report-uri`, and — decisively — it does
  **not** change the response header, so `curl -I` would still show
  `'unsafe-inline'`. The Cloudflare adapter's `experimentalStaticHeaders`
  (which would write hashes into `_headers`) is not yet shipped.

Two site-specific obstacles stood between the old policy and a strict one:

1. **Inline style attributes.** Six surfaces stamped per-instance CSS custom
   properties as `style=""` attributes (stack-wall brand/icon vars, the
   tools-band depth tiers, stat-band discipline tints, logo-marquee geometry,
   the team-page starfield, the hero pit SVG's stroke lengths). CSP can only
   pin style _attributes_ with `'unsafe-hashes'` — itself a weakening
   expression — so hashes alone couldn't cover them.
2. **The Calendly popup widget.** `widget.js`/`widget.css` from
   `assets.calendly.com` power the contact page's booking popup, and Calendly's
   embed officially requires `'unsafe-inline'` (and `'unsafe-eval'`) with no
   nonce/hash support offered — a vendor dead end for any strict policy while
   their code runs in our document.

## Decision

The CSP is made **fully strict: no `'unsafe-*'` source expression anywhere.**
Every inline `<script>` and `<style>` is pinned by SHA-256 hash, generated at
build:

- `apps/web/public/_headers` carries `__CSP_SCRIPT_HASHES__` and
  `__CSP_STYLE_HASHES__` placeholders. A `postbuild` step,
  `apps/web/scripts/inject-csp-hashes.mjs`, hashes every executable inline
  `<script>` and every `<style>` element in the emitted `dist/client/**/*.html`
  and expands the tokenized template in the deployed `dist/client/_headers`.
  It **fails the build** if a placeholder is missing or no inline
  scripts/styles are found, so a hashless (broken) strict CSP can never ship
  silently.
- The policy is emitted **per route family, not as one global rule**:
  Cloudflare caps `_headers` lines at 2000 characters (API error 100324),
  which a global hash union exceeds — and page-scoped policies are tighter
  anyway, since a page can only use its own inline content. The rules are
  **overlap-free by construction**: `/*` carries no CSP, and every HTML route
  family (`/`, `/404`, `/work` + `/work/*`, …) gets one plain rule with only
  its own hashes. A first iteration used a `/*` fallback that family rules
  detached (`! Content-Security-Policy`); local workerd (`wrangler dev`)
  honored it, but the **production `_headers` pipeline served the fallback
  policy anyway** — so nothing in this design may depend on detach or rule
  precedence. Unmatched paths, which serve `404.html` with no matching rule,
  are covered by a `<meta http-equiv>` CSP the injector writes into `404.html`
  itself (fetch directives only; `frame-ancestors` is meta-invalid and is
  stripped — `X-Frame-Options` and HSTS still arrive via `/*`'s other
  headers). The injector fails the build before Cloudflare's line (2000 chars)
  or rule-count (100) limits can bite.
- **Style attributes are eliminated rather than excused.** Components that
  stamped per-instance custom properties inline now emit generated
  per-instance `<style>` blocks targeted by a deterministic scope class
  (`src/lib/style-scope.ts` — a pure hash of the instance's data, so identical
  props yield identical blocks and stable CSP hashes). Enum-keyed styling
  (stat-band discipline tints) uses `data-*` attributes with one static rule
  per value. The hero SVG's hand-authored constants moved into the page's
  scoped stylesheet.
- **Calendly's code is evicted from our document.** The booking popup is a
  native `<dialog>` we own, framing a **lazy iframe** to `calendly.com` — CSP
  governs our document, not the iframe's interior, so the booking flow is
  unchanged while `assets.calendly.com` leaves `script-src` and `style-src`
  and `calendly.com` leaves `connect-src` entirely. Only
  `frame-src https://calendly.com` remains. The iframe's `src` is set on first
  open, so no request reaches Calendly until a visitor asks to book (a privacy
  and page-weight win over the always-loaded widget).
- **One vetted runtime carve-out.** cobe 2.0.1 (the `/team` globe) injects a
  constant `:root{}` `<style>` for its anchor-positioning feature; its
  re-writes also pass through an empty-text state that CSP checks separately.
  Both constants are pinned as two static hashes in `_headers` with a comment;
  an empty stylesheet styles nothing, and mutating it afterward is CSSOM,
  which the locked `script-src` already gates.
- External scripts (Turnstile, Cloudflare Insights) stay covered by the host
  allowlist; `strict-dynamic` is deliberately **not** used, so those
  `src`-based loaders keep working. JSON-LD and import-map blocks are not
  governed by `script-src` and are skipped. The same pass set
  **`object-src 'none'`** explicitly and tightened **`img-src`** to
  `'self' data:` (`data:` is required by the globe's WebGL texture; the old
  `https:` any-host wildcard matched nothing the site renders).

The contract is enforced three ways: unit tests on the hash collectors
(`src/lib/csp-hashes.test.ts`), the postbuild failure modes above, and a
Playwright e2e spec (`tests/e2e/csp.spec.ts`) that applies the built header to
every route the build emits and asserts **zero CSP violations**, that the policy
contains no `unsafe-*`, and that served HTML ships no `style=""` attributes
(every backbone route at first; every built route since the
[2026-12-03 amendment](#amendment-2026-12-03-markdown-bodies-carry-no-style-attributes-and-the-gate-sweeps-every-built-route)).

## Consequences

- The deployed `Content-Security-Policy` header carries no `'unsafe-*'`
  anywhere; the "strict" claim is true and curl-verifiable.
- Adding, removing, or editing an inline script or style re-pins its hash on
  the next build — no manual `_headers` maintenance, no drift. A new inline
  script/style without a hash, a reintroduced style attribute, or a dependency
  changing its runtime injection is caught by the e2e CSP gate before merge.
- Per-instance styling must use the generated-block pattern
  (`src/lib/style-scope.ts`) or enum-keyed `data-*` rules — never `style=""`
  attributes. This is now a build-verified convention, not a preference.
- Third-party UI code does not run in the document. Embeds that cannot meet
  the policy (Calendly-style widgets) are integrated as iframes; their pages
  are governed by their own CSP inside the frame.
- `astro dev` does not apply `_headers`, so the strict policy is exercised
  against the built site (e2e, preview, deploy), consistent with how the other
  headers already behave.
- No new runtime dependency and no per-request cost: the work happens once at
  build, and pages are still served as pure static assets.
- If we later adopt Cloudflare Page Shield in report-only, it complements this
  policy as a monitoring layer; it does not replace the build-time hashing.

## Alternatives considered

- **Reword the docs, drop "strict."** Truthful and zero-risk, but it forfeits a
  real security property the static architecture can support cheaply. Rejected
  in favour of actually being strict.
- **Per-request nonces via a Worker.** The strongest model, but it regresses
  the static-serving architecture (ADR-0002, ADR-0006). Rejected.
- **Cloudflare Page Shield policies.** Host-allowlist + monitoring only; cannot
  remove `'unsafe-inline'`. Kept in reserve as a complementary monitor.
- **Astro built-in CSP (`<meta>`) or `astro-static-headers`.** The former does
  not fix the response header; the latter does not integrate with Astro's CSP
  hashing (it captures `Astro.response.headers` only), needs a
  `prerenderEnvironment: 'node'` adapter change, and adds a third-party build
  dependency against the repo's hermetic-build preference. A small in-repo
  postbuild step is simpler and fully owned.
- **Keep `style-src 'unsafe-inline'` as a documented exception.** Defensible
  (style injection is a far weaker vector than script injection) and common
  practice — but the refactor cost was bounded, the Calendly dependency was
  the only true blocker, and a policy with zero `unsafe-*` is categorically
  easier to defend on a security page than one with a footnote.
- **`'unsafe-hashes'` for the style attributes.** Narrower than
  `'unsafe-inline'`, but it still weakens the policy and reads as exactly the
  kind of qualifier the audit flagged. Eliminating the attributes was cheap
  enough to make it moot.
- **Patching cobe (pnpm patch) to remove its stylesheet injection.** Total, but
  adds patch-maintenance for a constant, harmless string; two documented
  static hashes achieve the same containment with less machinery.

## Amendment (2026-12-03): markdown bodies carry no style attributes, and the gate sweeps every built route

**Context.** The refactor above removed the style attributes components wrote, but not those the markdown pipeline writes. Astro's Shiki highlighter renders each fenced code block's theme as `style=""` attributes: the `<pre>` background and one color per token span. `/blog/remove-wp-engine-plugins-wordpress`, the only post with fenced code, shipped 57 of them. The enforced policy blocked every one (`style-src-attr`), so the block rendered with no background and no syntax colors. The e2e gate missed it because it loaded the backbone routes only, and no backbone page has a code block.

**Decision.**

- **The MDX pipeline moves style attributes into a hashed block.** A rehype plugin, `src/lib/rehype-style-attrs.ts`, runs after the highlighter (MDX applies user rehype plugins after Shiki and rehype-raw) and gives each hast element's declarations a deterministic scope class from `style-scope.ts`. It writes the rules, sorted by class, into one `<style>` element per document, placed before the content it styles, and the postbuild injector hashes that element like any other inline style. A block depends only on the set of declarations its document uses, so it is stable across builds and documents with the same set share one hash. A declaration that could break the rule or the block fails the build instead of being moved. That covers braces, angle brackets, a backslash, a comment delimiter, and any unbalanced component value. An unclosed parenthesis, bracket or string would swallow the rules after it: in Chromium, `line-height:var(--line-height` ahead of a valid color rule loses that color. The check is conservative. It also rejects stray closers, which swallow nothing, and any quote, parenthesis or bracket inside an unquoted `url()`. The browser reads `#url(` or `@url(` as an ordinary block rather than a url token, and rejecting those characters makes both readings close at the same `)`. Failing the build is chosen over dropping the declaration: a dropped declaration loses its styling with no CSP violation and no `style=""` for the sweep to catch, which is the silent failure this plugin removes. `tests/e2e/style-attrs.spec.ts` checks in Chromium that a valid rule after each accepted form still applies. It uses the same fixture list as the unit test (`src/lib/rehype-style-attrs.fixtures.ts`). The plugin stays last in the rehype list, since a plugin after it would not be converted. A `style` prop written as JSX in MDX is not a hast element and is not converted; the e2e sweep below catches it.
- **Code is highlighted with an AA theme.** Shiki's theme is set in `src/lib/code-theme.ts`: `github-dark-default`, whose code token colors all hold at least 4.5:1 on its background. Astro's default, `github-dark`, puts comments at about 3:1. A unit test renders a multi-language fixture through the MDX pipeline with that config and fails on any emitted token color under 4.5:1. `Prose` frames the block from tokens (padding, radius, spacing, `--text-sm`, and the blog hero image's `border border-(--color-border)` frame, which keeps it distinct on the dark palette) and sets no text or background color, because its scoped rule outranks the generated classes.
- **The e2e gate covers every built route.** `tests/e2e/csp.spec.ts` loads each HTML page under `dist/client` as its own test under its family's policy, and checks every one for `style=""`, not only the backbone (`builtRoutes()` in `tests/e2e/routes.ts`). A post, case study, position or policy is under the contract as soon as it builds.

**Consequences.** Fenced code renders with its theme under the unchanged policy: no `unsafe-*` and no `'unsafe-hashes'`. Each post whose code uses a new set of declarations adds one 54-character style hash to its route family's rule. The injector fails the build when a rule passes 1900 characters, a margin under Cloudflare's 2000. `/blog/*` is at about 1050 characters with this change, which leaves room for about 15 more posts with distinct code palettes. When that limit nears, the remedy is one shared block per theme that defines every token color of the theme, so all code posts share a single hash. The per-route sweep adds about 150 short tests across the two browser projects (about 45 seconds locally); they parallelize across workers and E2E shards. Style attributes written by the highlighter or by any rehype plugin listed before this one are converted automatically, and an unbalanced one fails the build; any other source is caught by the sweep before merge.

**Alternatives considered.** _`'unsafe-hashes'` for the token colors:_ rejected for the same reason as above. _Prism (`syntaxHighlight: 'prism'`), which emits classes only:_ needs a hand-maintained token theme stylesheet; moving Shiki's own output keeps a maintained theme. _Shiki's CSS-variables theme or `defaultColor: false`:_ both still emit a `style=""` per token. _A Shiki transformer instead of a rehype plugin:_ it sees one block at a time, so it would emit one style element and one CSP hash per block instead of one per document, and it would not cover style attributes from other hast sources. _One shared block per theme now:_ needs the theme's full token palette in the exact form Shiki emits; not worth it while one post has code, and kept as the remedy above. _A build-output scan instead of the e2e sweep:_ it catches only the attributes, not other violations such as a missing hash, and the e2e spec already holds this contract ([ADR 0012](/architecture/0012-testing-strategy/)).

## Amendment (2026-12-04): end-tag forms the hash collectors accept

**Context.** The collectors find each inline `<script>` and `<style>` with a regular expression, and the hash covers the text between the start tag and the end tag. The end-tag pattern was the literal `</script>` (`</style>`). The HTML tokenizer also ends script data at `</script` followed by whitespace or `/` and anything up to `>`, in any case. A body closed by `</script >` therefore ran on to the next literal `</script>`, and the pinned hash did not match what the browser runs. CodeQL reported the pattern as `js/bad-tag-filter`. On-demand routes ([ADR 0017](/architecture/0017-stakeholder-grievance-intake/)) fill the same CSP at request time with `apps/web/src/lib/csp-runtime.ts`, which carried its own copy of the pattern.

**Decision.**

- **Supported end tags.** Tag names match case-insensitively. A body ends at the first `</script` (`</style`) that is followed by `>`, or by tab, LF, FF, CR, space or `/` and then anything up to the next `>`: `</script>`, `</script >`, `</SCRIPT` + newline + `>`, `</script/>`, `</script foo="bar">`. These are the terminators the tokenizer's "script data end tag name" state (and, for `<style>`, its "RAWTEXT end tag name" state) accepts. `</scripts>`, `</script-x>`, `</script.x>` and a bare `</script` with no terminator, inside a string for example, stay body text, as they do in the browser. One tokenizer path is not modelled: after an unbalanced `<!--<script` inside a script, the browser's double-escaped state reads past the next `</script>`, while the pattern ends there. A page with that text is already broken, so it is outside the contract.
- **One matcher, two places.** `inject-csp-hashes.mjs` (build, static HTML) and `csp-runtime.ts` (Worker, on-demand HTML) use the same patterns. `csp-runtime.test.ts` runs a fixture of every form listed above, and the `</style` counterparts, through both and asserts the same bodies and identical hash sets; `csp-hashes.test.ts` pins each form on the build collector.
- **Known constraint: a `>` inside a quoted attribute value.** The pattern ends a tag at the first `>`. The tokenizer parses attributes and does not end a tag at a `>` inside a quoted value. On an end tag (`</script a=">">`) the collectors then resume scanning inside the attribute value: the body and its hash are still correct, but a `<script` or `<style` written after a `>` in that value would be read as a start tag. That adds a hash for text the browser never runs, and can pair with a later element's end tag, so that element's hash is missed. Attributes on an end tag are a parse error (`end-tag-with-attributes`), and no template emits one. The same limit applies to start tags, and there it is more plausible, because a quoted attribute value may legally hold a raw `>`: `<style media="(width > 40rem)">` would end the start tag early and pin the wrong body. None of the 852 `<script>` and `<style>` start tags in the current build has a `>` in an attribute value, and `set:html` output is either escaped (search results) or written by the site's authors. The matcher is not extended to parse attributes.

**Consequences.** Every end-tag form the site can emit, and every form above, pins the hash of exactly the text the browser runs, on static and on-demand pages alike. A change to either copy of the pattern that alters how one of the listed forms is read fails the parity test. The built `_headers` and `404.html` are byte-identical to the output of the previous pattern, because the site's HTML uses only `</script>` and `</style>`. Input that hits the quoted-`>` constraint is outside the contract and can fail in two directions. A missed hash blocks an element the browser runs, and the e2e CSP gate reports it as a violation on every built route; an on-demand page is covered only where its own spec checks for violations. An extra hash allows only the exact text it was computed from, and no gate reports it.

**Alternatives considered.** _An HTML parser (parse5 or `HTMLRewriter`) instead of a regular expression:_ exact for every input, but it adds a build dependency to the injector and a second code path in the Worker for a case the site never produces. Rejected. _Extend the pattern to skip quoted attribute values:_ closes the constraint without a parser, at the cost of a pattern that is harder to read and keep in step across two files, again for input no template emits. Rejected. _Keep the literal `</script>`:_ leaves the hash wrong for valid HTML and the CodeQL alerts open. Rejected.

