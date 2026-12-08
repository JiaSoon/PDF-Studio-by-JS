import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command, mode }) => {
  // Desktop production build (`npm run build`) substitutes `webEngineStub.ts`
  // so the 10 MB MuPDF WASM binary is never bundled into Windows .exe / macOS .app.
  // Web build (`npm run build:web`) and dev server (`npm run dev:web`) include the
  // full 100% in-browser MuPDF WebAssembly engine.
  const isWebEnabled = mode === 'web' || command === 'serve';
  const isWebBuild = command === 'build' && mode === 'web';

  return {
    plugins: [react(), tailwindcss()],
    base: './',
    define: {
      __WEB_ENGINE_ENABLED__: JSON.stringify(isWebEnabled),
    },
    resolve: isWebEnabled
      ? undefined
      : {
          alias: [{ find: './webEngine', replacement: '/src/lib/webEngineStub.ts' }],
        },
    optimizeDeps: {
      exclude: ['mupdf'],
    },
    build: {
      outDir: isWebBuild ? 'dist-web' : 'dist',
      emptyOutDir: true,
      sourcemap: false,
      target: isWebBuild ? 'es2022' : 'es2020',
    },
  };
});
