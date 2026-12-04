/**
 * Syntax-highlighting theme for fenced code blocks in MDX (`markdown.shikiConfig`).
 *
 * `github-dark-default`: every token colour it uses for code holds at least
 * 4.5:1 on its background, so highlighted code meets WCAG 2.2 AA at the
 * `--text-sm` size `Prose` sets. Astro's default `github-dark` does not: its
 * comment colour is about 3:1. `rehype-style-attrs.test.ts` renders a fixture
 * through the MDX pipeline with this config and holds the emitted palette to
 * 4.5:1, so a theme change that lowers contrast fails the unit suite.
 */
export const shikiConfig = { theme: 'github-dark-default' } as const;
