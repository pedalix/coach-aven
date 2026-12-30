// Build the page URLs and the server's allow-list together, from the same bytes. An intermediary may keep
// a file longer than we ask, so changing the file must change its path even across a rolling upgrade.
import { createHash } from 'node:crypto';

export type AssetUrls = ReturnType<typeof webAssets>['urls'];

export function webAssets(read: (name: string) => Buffer) {
  const files = new Map<string, { body: Buffer; type: string; versioned: boolean }>();
  const add = (name: string) => {
    const body = read(name);
    const hash = createHash('sha256').update(body).digest('hex');
    const versioned = name.replace(/\.(css|js)$/, `.${hash}.$1`);
    const type = name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
    // Keep old pages working. Never answer a different hash with today's bytes under an immutable URL.
    files.set(name, { body, type, versioned: false });
    files.set(versioned, { body, type, versioned: true });
    return `/assets/${versioned}`;
  };
  const urls = { css: add('app.css'), head: add('head.js'), app: add('app.js'), map: add('map.js'),
    console: add('console.js'), consoleCss: add('console.css'), toolList: add('tool-list.js'),
    ensemble: add('ensemble.js'), ensembleCss: add('ensemble.css') };
  return { urls, files };
}
