import fs from 'fs'
import path from 'path'
import FastifyStatic, { FastifyStaticOptions } from '@fastify/static'
import { FastifyReply, fastify } from 'fastify'

import { createApp } from './app.js'
import { renderComponent, renderRoute, RenderFragmentOptions, RenderRouteOptions } from './lib/view/render.js'
import { parseFilePathToRoutePath, routeMethods } from './lib/parseRoutes.js'
import { CleoConfig, CleoConfigCtx, DefineCleoConfigResolver } from './cleoConfig.js'
import { UserConfig } from 'vite'

export async function createServer(ctx: CleoConfigCtx) {
  const root = process.cwd()
  // Find all the routes
  // Note: Patterns here have to be passed as literals (https://vitejs.dev/guide/features.html#glob-import-caveats)
  // Should match patterns found in ./shared.ts
  let routeModules = await import.meta.glob(['/routes/**/*.{ts,tsx,js,jsx}', '!/routes/**/_*.{ts,tsx,js,jsx}'])

  // @ts-ignore
  let viteConfigModule = await import('/vite.config.ts')
  let resolvedViteConfig = (await viteConfigModule.default()) as UserConfig

  // Load the Cleo config
  // @ts-ignore
  let cleoConfigModule = (await import('/cleo.config.ts')).default as DefineCleoConfigResolver | undefined
  let cleoConfig: CleoConfig
  if (typeof cleoConfigModule === 'function') cleoConfig = await cleoConfigModule(ctx)
  else cleoConfig = cleoConfigModule ?? {}

  let app = fastify(cleoConfig.fastifyOpts ?? {})

  await createApp(app, {})

  for (let hook of cleoConfig?.hooks?.fastifyHooks ?? []) {
    await hook(app, ctx)
  }

  for (const filePath in routeModules) {
    let module = (await routeModules[filePath]()) as any
    let path = parseFilePathToRoutePath(filePath, root)

    for (let method of routeMethods) {
      // @ts-ignore
      if (module[method] || module[method.toUpperCase()]) {
        let methodName = module[method] ? method : method.toUpperCase()
        let resolvedMethod
        if (typeof module[methodName] === 'function') resolvedMethod = await module[methodName](app)
        else resolvedMethod = module[methodName]

        // @ts-ignore
        app[methodName.toLowerCase()](path, { ...resolvedMethod })
      }
    }
  }

  const PUBLIC_DIR = path.join(root, '/dist/client')

  // Register static files
  app.register(FastifyStatic, {
    root: PUBLIC_DIR,
    index: false,

    // TODO: Allow passing custom headers for static assets
    setHeaders: (res, pathName) => {
      const relativePath = pathName.replace(PUBLIC_DIR, '')
      if (relativePath.startsWith('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600')
      }
    },
  })

  // Get the production html template
  let prodTemplate = fs.readFileSync(path.resolve(root, './dist/client/index.html'), 'utf-8')

  // Add render helpers via preHandler hook
  app.addHook('preHandler', async (req, reply) => {
    // @ts-ignore
    reply.renderFragment = async function (this: FastifyReply, options: RenderFragmentOptions) {
      let result = await renderComponent(options, this.request, this, cleoConfig)
      return this.header('c-fragment', true).type('text/html; charset=utf-8').send(result)
    }

    // @ts-ignore
    reply.render = async function (this: FastifyReply, options: RenderRouteOptions) {
      let result = await renderRoute(options, this.request, this, prodTemplate, cleoConfig)
      return this.type('text/html; charset=utf-8').send(result)
    }
  })

  // TODO: Confirm behavior with vite.resolveHostname - https://github.com/vitejs/vite/blob/0a699856b248116632c1ac18515c0a5c7cf3d1db/packages/vite/src/node/utils.ts#L820-L846
  let resolvedHost = resolvedViteConfig.server?.host ?? 'localhost'
  resolvedHost = resolvedHost === true ? '0.0.0.0' : resolvedHost === false ? 'localhost' : resolvedHost

  return { app, port: resolvedViteConfig.server?.port ?? 5173, host: resolvedHost }
}
