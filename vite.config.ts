import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cover, demoData } from './scripts/demo';

// Vite normally copies public/ recursively. Only emit the selected files,
// even if somebody has put a raw snapshot or stale catalog in that folder.
function siteFiles(library: boolean): Plugin {
  const files = new Map<string, string>();
  const demo = library ? null : demoData();
  for (const key of ['meta', 'catalog', 'stats'] as const) {
    files.set(`data/${key}.json`, demo
      ? JSON.stringify(demo[key])
      : readFileSync(`.site/library/${key}.json`, 'utf8'));
  }
  demo?.catalog.tracks.forEach((track, i) => files.set(track.coverUrl, cover(i)));
  files.set('img/placeholder-cover.svg', readFileSync('public/img/placeholder-cover.svg', 'utf8'));
  const notices = ['react', 'react-dom', 'scheduler', 'lucide-react'].map(name =>
    name + '\n' + readFileSync(`node_modules/${name}/LICENSE`, 'utf8'));
  files.set('LICENSE.txt', [readFileSync('NOTICE.md', 'utf8'), readFileSync('LICENSE', 'utf8'),
    ...notices].join('\n\n'));
  return {
    name: 'musicarch-site-files',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0].slice(1);
        const text = files.get(path);
        if (text === undefined) return next();
        const mime = path.endsWith('.json') ? 'application/json'
          : path.endsWith('.svg') ? 'image/svg+xml' : 'text/plain';
        res.setHeader('Content-Type', mime + '; charset=utf-8');
        res.end(text);
      });
    },
    generateBundle() {
      for (const [fileName, source] of files) {
        this.emitFile({ type: 'asset', fileName, source });
      }
    },
  };
}

export default defineConfig(({ mode, command, isPreview }) => {
  const library = mode === 'library';
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const serving = command === 'serve' && !isPreview;
  if (serving && library) throw new Error('Use npm run build:library and npm run preview:library');
  return {
    base: serving ? '/' : env.VITE_BASE_PATH || './',
    publicDir: false,
    plugins: [react(), ...(isPreview ? [] : [siteFiles(library)])],
    server: {
      fs: { deny: ['.env', '.env.*', '*.{crt,pem,key,bin,manifest,zst}', '**/.git/**',
        '**/{.site,private,.cache,.backup-snapshot,dist-library,public}/**'] },
    },
    build: { outDir: library ? 'dist-library' : 'dist', emptyOutDir: true, sourcemap: false },
  };
});
