import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiProxyTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:5106'
const isDocker = process.env.VITE_DOCKER === 'true'

// Heavy vendors get their own long-cacheable chunks instead of one oversized bundle.
// Paths are matched with [\\/] so the split also works on Windows.
const VENDOR_CHUNKS: Array<{ name: string; test: RegExp }> = [
  { name: 'vendor-twilio', test: /[\\/]node_modules[\\/]@twilio[\\/]/ },
  { name: 'vendor-signalr', test: /[\\/]node_modules[\\/]@microsoft[\\/]signalr[\\/]/ },
  { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
  {
    name: 'vendor-markdown',
    test: /[\\/]node_modules[\\/](react-markdown|remark-[^\\/]+|rehype-[^\\/]+|micromark[^\\/]*|mdast-[^\\/]+|hast-[^\\/]+|unist-[^\\/]+|unified|vfile[^\\/]*|property-information|space-separated-tokens|comma-separated-tokens|decode-named-character-reference|character-entities[^\\/]*|html-url-attributes|devlop|bail|trough|is-plain-obj|zwitch|longest-streak|ccount|trim-lines|estree-util-[^\\/]+|style-to-js|style-to-object|inline-style-parser)[\\/]/,
  },
  { name: 'vendor-papaparse', test: /[\\/]node_modules[\\/]papaparse[\\/]/ },
]

export default defineConfig({
  plugins: [react()],
  server: {
    host: isDocker ? '0.0.0.0' : undefined,
    // Dev server only: accept any Host header only when running inside docker (reached via a container hostname).
    allowedHosts: isDocker ? true : undefined,
    watch: {
      usePolling: true,
      interval: 300,
    },
    proxy: {
      '/api': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
      '/uploads': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
      '/hubs': {
        target: apiProxyTarget,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    // Vite 8 bundles with Rolldown: `codeSplitting.groups` is the supported replacement for
    // Rollup's (deprecated here) `output.manualChunks`.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: VENDOR_CHUNKS.map((group, index) => ({
            name: group.name,
            test: group.test,
            priority: VENDOR_CHUNKS.length - index,
          })),
        },
      },
    },
  },
})
