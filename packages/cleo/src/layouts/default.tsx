import { FunctionComponent } from 'preact'

export interface DefaultLayoutProps {}

export const DefaultLayout: FunctionComponent<DefaultLayoutProps> = ({ children }) => {
  return <>{children}</>
}
