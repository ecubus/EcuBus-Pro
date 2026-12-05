import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import ConditionalCompile from 'vite-plugin-conditional-compiler'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), ConditionalCompile()],
    resolve: {
      // src
      alias: {
        src: resolve(__dirname, 'src'),
        nodeCan: resolve(__dirname, 'src/main/share')
      }
    },
    build: {
      target: 'node18',
      sourcemap: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/mcp/index.ts')
        },
        output: {
          entryFileNames: 'ecb_mcp.js',
          format: 'cjs',
          dir: resolve(__dirname, 'mcp/out/')
        }
      }
    }
  }
})
