import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      // Tools that save via a sibling temp dir (atomic writes) create transient
      // files the watcher can race on (EBUSY), and a watcher error would kill
      // the dev server. Ignore those patterns.
      ignored: ['**/.*.tmpdir/**', '**/*.tmp'],
    },
  },
})