import { defineConfig } from 'vite';

// The website lives in web/ and builds to web/dist as plain static files.
export default defineConfig({
  root: 'web',
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    // The Nym mixnet client (Ghost Route) is one ~18 MB chunk; it loads only when routing is on.
    chunkSizeWarningLimit: 19000,
  },
  // The AnomaPay SDK finds its WebAssembly next to its own module; pre-bundling would move it.
  optimizeDeps: { exclude: ['@anomaorg/anoma-app-sdk', '@anomaorg/arm-bindings'] },
  server: { port: 5173, host: '127.0.0.1' },
  preview: { port: 4173, host: '127.0.0.1' },
});
