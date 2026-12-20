import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// Keep the guest's start page independent: opening it must not boot the owner workspace.
const entry = name => fileURLToPath(new URL(name, import.meta.url))
export default defineConfig({
  build: { rollupOptions: { input: { main: entry('./index.html'), visitor: entry('./visitor.html') } } }
})
