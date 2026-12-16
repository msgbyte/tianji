import { ConfigProvider } from 'antd';
import { ANTD_FOCUS_TOKENS } from './hooks/useTheme';
import { initI18N } from './utils/i18n';

initI18N();

// Static calls such as Modal.confirm render outside the app's ConfigProvider.
ConfigProvider.config({ theme: { token: ANTD_FOCUS_TOKENS } });
