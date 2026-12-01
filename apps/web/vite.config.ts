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

export default defineConfig({
  plugins: [react(), websiteRoutes()],
  server: { port: 5173, host: true },
  build: {
    rollupOptions: {
      // The app (index.html) and the public website (home/index.html, served at /, /pricing, /help …).
      input: { app: resolve(__dirname, 'index.html'), home: resolve(__dirname, 'home/index.html') },
      output: { manualChunks: vendorChunk },
    },
  },
});
