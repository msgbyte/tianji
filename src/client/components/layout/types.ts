import type { CommonListItem } from '../CommonList';

export interface LayoutProps extends React.PropsWithChildren {
  renderList?: (inDrawer: boolean) => React.ReactNode;
  resources?: Pick<CommonListItem, 'title' | 'href'>[];
  listAsPage?: boolean;
  persistentSidebar?: boolean;
}
