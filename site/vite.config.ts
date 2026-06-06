import { defineConfig, PluginOption } from 'vite'
import { cleo } from '@ordinal/cleo'
import preact from '@preact/preset-vite'
import mdx from '@mdx-js/rollup'
// @ts-ignore
import mdxPrism from 'mdx-prism'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(async () => ({
  plugins: [
    preact(),
    tailwindcss(),
    ...(await cleo({ prerender: true })),
    mdx({
      jsxImportSource: 'preact',
      rehypePlugins: [mdxPrism],
    }),
  ] as PluginOption[],
}))
