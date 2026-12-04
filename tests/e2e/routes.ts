import { existsSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGES_DIR = fileURLToPath(new URL('../../apps/web/src/pages', import.meta.url));
const CLIENT_DIR = fileURLToPath(new URL('../../apps/web/dist/client', import.meta.url));

/** Top-level entries that exist but are not indexable backbone pages.
 *  `search` is rendered on demand — it never exists in dist/client, so the
 *  static projects cannot reach it; the `worker` project covers it. */
const EXCLUDE = new Set(['404', 'api', 'search']);

/**
 * Every level-1 ("backbone") route, derived from the pages directory so a new
 * top-level page is under the e2e contract the moment its file exists — no
 * hand-maintained URL list to forget. `foo.astro` → /foo, `foo/index.astro`
 * → /foo, `index.astro` → /.
 */
export const backboneRoutes = (): string[] => {
  const routes = new Set<string>();
  for (const entry of readdirSync(PAGES_DIR, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!EXCLUDE.has(entry.name) && existsSync(join(PAGES_DIR, entry.name, 'index.astro'))) {
        routes.add(`/${entry.name}`);
      }
    } else if (entry.name.endsWith('.astro')) {
      const name = entry.name.slice(0, -'.astro'.length);
      if (!EXCLUDE.has(name)) routes.add(name === 'index' ? '/' : `/${name}`);
    }
  }
  return [...routes].sort();
};

/**
 * Every route the static build emits: each HTML page under dist/client
 * (`index.html` → /, `foo/index.html` → /foo, `404.html` → /404), so every
 * post, case study, position and policy is under the contract the moment it
 * builds, not only the backbone. Routes rendered on demand by the Worker never
 * exist in dist/client; the `worker` project exercises those. Throws when the
 * build is missing, because an empty list would pass vacuously.
 */
export const builtRoutes = (): string[] => {
  if (!existsSync(CLIENT_DIR)) {
    throw new Error(`no build at ${CLIENT_DIR}: run \`pnpm --filter @quarry/web build\` first`);
  }
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
    );
  return walk(CLIENT_DIR)
    .filter((file) => file.endsWith('.html'))
    .map((file) => {
      const rel = relative(CLIENT_DIR, file).split(sep).join('/');
      if (rel === 'index.html') return '/';
      return `/${rel.replace(/\/index\.html$/, '').replace(/\.html$/, '')}`;
    })
    .sort();
};
