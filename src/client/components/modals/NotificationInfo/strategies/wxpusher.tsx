import { Form, Input } from 'antd';
import React from 'react';
import { useTranslation } from '@i18next-toolkit/react';

export const NotificationWxPusher: React.FC = React.memo(() => {
  const { t } = useTranslation();

  return (
    <Form.Item
      label={t('Simple Push Token (SPT)')}
      name={['payload', 'simplePushToken']}
      normalize={(value: string) => value.trim()}
      rules={[
        { required: true },
        {
          pattern: /^SPT_[A-Za-z0-9_-]+$/,
          message: t('Enter one WxPusher token starting with SPT_'),
        },
      ]}
      extra={
        <a
          href="https://wxpusher.zjiecode.com/docs/spt.html?utm_source=tianji&utm_medium=integration&utm_campaign=native-integration&utm_content=help-spt"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('How to get your personal WxPusher token')}
        </a>
      }
    >
      <Input.Password autoComplete="off" />
    </Form.Item>
  );
});
NotificationWxPusher.displayName = 'NotificationWxPusher';
