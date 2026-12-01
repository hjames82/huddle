import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { isSitePath } from './src/lib/sitePaths';

// polish: long-lived vendor code gets its own chunks (cached across deploys, keeps the app chunk small).
function vendorChunk(id: string): string | undefined {
  if (id.includes('composer-emoji-data')) return 'emoji-data'; // ~75 kB of static emoji tables
  if (!id.includes('node_modules')) return undefined;
  if (/[\\/]node_modules[\\/](\.pnpm[\\/])?(react|react-dom|scheduler|react-router|react-router-dom|@remix-run)[@\\/]/.test(id)) return 'react';
  if (/[\\/](socket\.io-client|socket\.io-parser|engine\.io-client|engine\.io-parser|@socket\.io)[@\\/]/.test(id)) return 'realtime';
  // Canvas editor stack (only reached through the lazy CanvasEditor chunk).
  if (/[\\/](prosemirror-[a-z-]+|orderedmap|rope-sequence|w3c-keyname|linkifyjs)[@\\/]/.test(id)) return 'prosemirror';
  if (/[\\/](@tiptap)[\\/]/.test(id)) return 'tiptap';
  if (/[\\/](yjs|y-prosemirror|y-protocols|lib0)[@\\/]/.test(id)) return 'yjs';
  return undefined;
}

/**
 * The website's clean URLs (/, /pricing, /help/…, /checkout/success …) in `vite` and `vite preview`, the
 * same way deploy/Caddyfile serves them in production: the page is /home/index.html, the URL stays.
 */
function websiteRoutes(): Plugin {
  const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
    const path = (req.url ?? '/').split(/[?#]/)[0];
    if (req.method === 'GET' && isSitePath(path)) req.url = '/home/index.html';
    else if (path === '/home' || path === '/home/') req.url = '/home/index.html';
    next();
  };
  return {
    name: 'broken-website-routes',
    configureServer: (server) => void server.middlewares.use(rewrite),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite),
  };
}

/**
 * comingsoon: `<!-- include:name -->` in the website's pages is replaced with home/partials/name.html, so
 * index.html (the whole website) and public.html (only the help and legal pages) share those pages.
 */
function htmlPartials(): Plugin {
  const dir = resolve(__dirname, 'home/partials');
  return {
    name: 'broken-html-partials',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => html.replace(/<!--\s*include:([\w-]+)[^>]*-->/g, (_, name: string) => readFileSync(resolve(dir, `${name}.html`), 'utf8')),
    },
    handleHotUpdate({ file, server }) {
      if (file.startsWith(dir)) server.ws.send({ type: 'full-reload' });
    },
  };
}

export default defineConfig({
  plugins: [react(), htmlPartials(), websiteRoutes()],
  server: { port: 5173, host: true },
  build: {
    rollupOptions: {
      // The app (index.html) and the public website (home/index.html, served at /, /pricing, /help …).
      // public: the help and legal pages on their own (home/public.html), served while the website is offline.
      input: { app: resolve(__dirname, 'index.html'), home: resolve(__dirname, 'home/index.html'), public: resolve(__dirname, 'home/public.html') },
      output: { manualChunks: vendorChunk },
    },
  },
});
