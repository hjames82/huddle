import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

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

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: true },
  build: {
    rollupOptions: {
      // The app (index.html) and the public website (home/index.html, served at /home/).
      input: { app: resolve(__dirname, 'index.html'), home: resolve(__dirname, 'home/index.html') },
      output: { manualChunks: vendorChunk },
    },
  },
});
