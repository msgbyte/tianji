import type { CommonListItem } from '../CommonList';

export interface LayoutProps extends React.PropsWithChildren {
  topbar?: React.ReactNode;
  renderList?: (inDrawer: boolean) => React.ReactNode;
  resources?: Pick<CommonListItem, 'title' | 'href'>[];
  listAsPage?: boolean;
  persistentSidebar?: boolean;
}
