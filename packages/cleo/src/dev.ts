import fs from 'fs'
import path from 'path'
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { restartable } from '@fastify/restartable'
import type { ConfigEnv, ViteDevServer } from 'vite'

import { createRouteIncludes, parseFilePathToRoutePath, routeMethods } from './lib/parseRoutes.js'
import { root, __dirname } from './shared.js'
import { debounce } from 'lodash-es'
import { RenderRouteOptions } from './lib/view/render.js'
import { CleoConfig, DefineCleoConfigResolver } from './cleoConfig.js'
import { globby } from 'globby'
import { CleoTypeProviderOpts, includeCleo } from './lib/includes.js'

const routesGlob = [`${root}/routes/**/*.{ts,tsx,js,jsx}`, `!${root}/routes/**/_*.{ts,tsx,js,jsx}`]

async function initializeRoutes(typeProvider?: CleoTypeProviderOpts) {
  // Create the initial includes files
  // Find all the routes
  let routeFilePaths = await globby(routesGlob)
  let { routeOptionsString, routeDefinitionsString } = await createRouteIncludes(routeFilePaths, root)
  await includeCleo({ routeDefinitions: routeDefinitionsString, routeOptions: routeOptionsString, typeProvider })

  return routeFilePaths
}

async function loadCleoConfig(vite: ViteDevServer): Promise<CleoConfig> {
  // Load the Cleo config
  let cleoConfigModule = (await vite.ssrLoadModule('/cleo.config.ts')).default as DefineCleoConfigResolver | undefined
  let cleoConfig: CleoConfig
  if (typeof cleoConfigModule === 'function') cleoConfig = await cleoConfigModule({ isDev: true, prerender: false })
  else cleoConfig = cleoConfigModule ?? {}
  return cleoConfig
}

export async function createDevServer(vite: ViteDevServer, configEnv: ConfigEnv, typeProvider?: CleoTypeProviderOpts) {
  let app: FastifyInstance
  let restart: (restartOpts?: unknown) => Promise<void>
  let listen: FastifyInstance['listen']

  await initializeRoutes(typeProvider)

  /**
   * Note: Unlink/add are triggered simultaneously when renaming a file leading to
   * two restarts, so the restart function here is debounced
   **/
  const restartFastify = debounce(async function (file: string) {
    if (!file.startsWith(root + '/routes/') && !file.includes('cleo.config')) return
    let cleoConfig = await loadCleoConfig(vite)

    console.time('Rebooting Fastify server')
    // @ts-ignore
    await restart({
      runAfterLoad,
      app: appLoader,
      ssrFixStacktrace: vite.ssrFixStacktrace,

      ...(cleoConfig.fastifyOpts ?? {}),
    })
    vite.ws.send({ type: 'full-reload' })
    console.timeEnd('Rebooting Fastify server')
  }, 50)

  vite.watcher.on('add', restartFastify)
  vite.watcher.on('change', restartFastify)
  vite.watcher.on('unlink', restartFastify)

  // Create the Fastify app from app.ts
  let appLoader = (await vite.ssrLoadModule(path.resolve(__dirname, './app.js'))).createApp

  /**
   * This will be called every time the Fastify server is restarted due to route file changes
   */
  async function runAfterLoad(app: FastifyInstance) {
    let cleoConfig = await loadCleoConfig(vite)
    // Reload the route files and update the includes files
    let routeFilePaths = await initializeRoutes(typeProvider)

    // Run all fastify hooks on the app instance
    for (let hook of cleoConfig?.hooks?.fastifyHooks ?? []) {
      await hook(app, { isDev: true, prerender: false })
    }

    for (let i = 0; i < routeFilePaths.length; i++) {
      let filePath = routeFilePaths[i]
      // Load the route file
      let module = await vite.ssrLoadModule(filePath)
      // Transform the file path to a Fastify route path config
      let path = parseFilePathToRoutePath(filePath, root)
      for (let method of routeMethods) {
        if (module[method] || module[method.toUpperCase()]) {
          let methodName = module[method] ? method : method.toUpperCase()
          // TODO: Add dynamic error handler/other functions?
          let dynamicHandler = async function (req: FastifyRequest, res: FastifyReply) {
            const newModule = await vite.ssrLoadModule(filePath)
            let newHandler
            if (typeof newModule[methodName] === 'function') newHandler = (await newModule[methodName](app)).handler
            else newHandler = newModule[methodName].handler
            return await newHandler(req, res)
          }

          let resolvedMethod
          if (typeof module[methodName] === 'function') resolvedMethod = await module[methodName](app)
          else resolvedMethod = module[methodName]

          // @ts-ignore
          app[methodName.toLowerCase()](path, { ...resolvedMethod, handler: dynamicHandler })
        }
      }
    }

    app.addHook('preHandler', async (req, reply) => {
      let { url } = req.raw

      if (url) {
        let templateHtml = fs.readFileSync(path.resolve(root, './index.html'), 'utf-8')

        let template = await vite.transformIndexHtml(url, templateHtml)
        let { renderRoute, renderComponent } = await vite.ssrLoadModule(path.resolve(__dirname, './lib/view/render.js'))

        // @ts-ignore
        reply.renderFragment = async function (this: FastifyReply, options: RenderRouteOptions) {
          let result = await renderComponent(options, this.request, this, cleoConfig)
          return this.header('c-fragment', true).type('text/html; charset=utf-8').send(result)
        }

        // @ts-ignore
        reply.render = async function (this: FastifyReply, options: RenderRouteOptions) {
          let result = await renderRoute(options, req, reply, template, cleoConfig)
          return this.type('text/html; charset=utf-8').send(result)
        }
      }
    })
  }

  let cleoConfig = await loadCleoConfig(vite)

  const createApplication = async (fastify: any, opts: any) => {
    const app = fastify({ ...opts, ...cleoConfig.fastifyOpts }) as FastifyInstance
    await runAfterLoad(app)
    return app
  }

  const restartableApp = await restartable(createApplication as any, {
    ...cleoConfig.fastifyOpts,
  })

  // Pass requests to the Vite dev server through to the Fastify server
  vite.middlewares.use(async function (req, res, next) {
    await restartableApp.ready()
    return (restartableApp as any).routing(req, res)
  })

  restart = restartableApp.restart
  listen = restartableApp.listen.bind(restartableApp) as FastifyInstance['listen']
  app = restartableApp as unknown as FastifyInstance

  return { app, vite, listen }
}
