import { render } from 'preact-render-to-string'
import { h, ComponentType, FunctionComponent, ComponentChildren } from 'preact'
import { DefaultLayout, DefaultLayoutProps } from '../../layouts/default.js'
import { FastifyReply, FastifyRequest } from 'fastify'
import { Helmet } from 'react-helmet'
import { CleoConfig, CleoConfigCtx } from '../../cleoConfig.js'

export interface SharedRenderRouteOptions<P = {}> {
  component: ComponentType<P>
  props?: P & { children?: ComponentChildren; addClass?: string }
}

// Layout options when using an unspecified layout that has no props
export interface RenderRouteOptionsDefault<P = {}> extends SharedRenderRouteOptions<P> {
  layout?: undefined
  layoutProps?: DefaultLayoutProps
}

// Layout options when using an unspecified layout that has props specified from declaration merging
export interface RenderRouteOptionsDefaultWithProps<P = {}> extends SharedRenderRouteOptions<P> {
  layout?: undefined
  layoutProps: DefaultLayoutProps
}

// Layout options when using a specified layout that has no props
export interface RenderRouteOptionsWithLayout<P = {}, L = {}> extends SharedRenderRouteOptions<P> {
  layout: ComponentType<L>
  layoutProps?: undefined
}

// Layout options when using a specified layout that has no props
export interface RenderRouteOptionsWithLayoutWithProps<P = {}, L = {}> extends SharedRenderRouteOptions<P> {
  layout: ComponentType<L>
  layoutProps: L
}

export type RenderRouteOptions<P = {}, L = {}> =
  | (keyof DefaultLayoutProps extends never ? RenderRouteOptionsDefault<P> : RenderRouteOptionsDefaultWithProps<P>)
  | (keyof L extends never ? RenderRouteOptionsWithLayout<P, L> : RenderRouteOptionsWithLayoutWithProps<P, L>)

export type RenderFragmentOptions<P = {}> = {
  component: ComponentType<P>
  props?: P & { children?: ComponentChildren; addClass?: string }
}

export async function renderRoute<P extends h.JSX.IntrinsicAttributes, L>(
  options: RenderRouteOptions<P, L>,
  request: FastifyRequest,
  reply: FastifyReply,
  template: string,
  cleoConfig: CleoConfig
) {
  let propsToUse = options.props ?? ({} as P)
  let layoutPropsToUse = options.layoutProps ?? ({} as L)

  let defaultLayoutToUse = DefaultLayout
  try {
    // @ts-ignore
    let maybeUserDefaultLayout = Object.values(await import.meta.glob('/layouts/default.{tsx,jsx}')) as Array<() => Promise<any>>

    if (maybeUserDefaultLayout.length > 0) {
      let userDefaultLayout = (await (maybeUserDefaultLayout[0])()) as any
      if (userDefaultLayout.default) {
        defaultLayoutToUse = userDefaultLayout.default
      }
    }
  } catch (e) {
    // Noop
  }

  let layout = options?.layout === undefined ? defaultLayoutToUse : options.layout

  for (let renderRouteHook of cleoConfig?.hooks?.beforeRenderPage ?? []) {
    // @ts-ignore
    await renderRouteHook(request, reply, options)
  }

  return renderPage<P, L>(
    layout as ComponentType<L>,
    options.component,
    propsToUse,
    layoutPropsToUse as L,
    template,
    request,
    reply,
    cleoConfig
  )
}

export async function renderComponent<P extends h.JSX.IntrinsicAttributes>(
  options: RenderFragmentOptions<P>,
  request: FastifyRequest,
  reply: FastifyReply,
  cleoConfig: CleoConfig
) {
  const Component = options.component as ComponentType<P>

  for (let renderRouteHook of cleoConfig?.hooks?.beforeRenderPage ?? []) {
    // @ts-ignore
    await renderRouteHook(request, reply, options)
  }

  return render(<Component {...(options.props ?? ({} as P))} />)
}

function renderPage<P extends h.JSX.IntrinsicAttributes, L>(
  layout: ComponentType<L>,
  page: ComponentType<P>,
  props: P,
  layoutProps: L,
  template: string,
  request: FastifyRequest,
  reply: FastifyReply,
  cleoConfig: CleoConfig
) {
  const Layout = layout as FunctionComponent<L>
  const Page = page as FunctionComponent<P>

  const markup = render(
    <Layout {...(layoutProps as L)}>
      <Page {...props} />
    </Layout>
  )

  const headParts = Helmet.renderStatic()

  const headTags = `
  ${headParts.base.toString()}
  ${headParts.bodyAttributes.toString()}
  ${headParts.htmlAttributes.toString()}
  ${headParts.link.toString()}
  ${headParts.meta.toString()}
  ${headParts.noscript.toString()}
  ${headParts.script.toString()}
  ${headParts.style.toString()}
  ${headParts.title.toString()}
  `.replace(/data-react-helmet="true"/g, '')

  let html = template.replace(`<!--ssr-outlet-->`, markup).replace('<!--ssr-head-->', headTags ?? '')

  for (let transformHtmlHook of cleoConfig?.hooks?.afterRenderPage ?? []) {
    html = transformHtmlHook(request, reply, html)
  }

  return html
}
