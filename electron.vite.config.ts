import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          // Parse worker runs session-file parsing off the main thread
          'parse-worker': resolve('src/main/workers/parse-worker.ts'),
          // Saves imported messages through its own database connection
          'session-import-worker': resolve('src/main/workers/session-import-worker.ts'),
          'folder-sync-read-worker': resolve('src/main/workers/folder-sync-read-worker.ts')
        }
      }
    }
  },
  preload: {},
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
