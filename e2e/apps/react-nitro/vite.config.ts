import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'

// Nitro runs via nitro/vite inside the Vite node process (same wiring as react-start),
// so PR #384's runtime bridge delivers server->client events identically to start.
export default defineConfig({
  plugins: [devtools(), nitro(), tanstackStart(), viteReact()],
  server: { port: 4176, strictPort: true },
  // Vite transforms the linked event client. It externalizes an installed one,
  // which the Nitro worker then loads natively. `test:e2e` covers both.
  ssr: process.env.EXTERNAL_EVENT_CLIENT
    ? { external: ['@tanstack/devtools-event-client'] }
    : {},
})
