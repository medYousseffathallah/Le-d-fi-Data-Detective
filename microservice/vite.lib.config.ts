import { defineConfig } from 'vite';

/** Builds src/p2p as the browser library the website consumes. No server is involved. */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-lib',
    emptyOutDir: true,
    lib: { entry: 'src/p2p/index.ts', formats: ['es'], fileName: 'index' },
    rollupOptions: { external: ['yjs', 'y-indexeddb', 'trystero'] },
  },
});
