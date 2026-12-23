import React, { forwardRef } from 'react';
import { cn } from '@/utils/style';
import { useTheme } from '@/store/settings';
import { useIsMount } from '@/hooks/useIsMount';

export const DEFAULT_HTML_RENDER_SANDBOX =
  'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox';

interface HTMLRenderProps extends React.ComponentPropsWithoutRef<'iframe'> {
  html?: string;
  title?: string;
  className?: string;
  useTianjiTheme?: boolean;
}

export const HTMLRender = React.memo(
  forwardRef<HTMLIFrameElement, HTMLRenderProps>((props, ref) => {
    const {
      html,
      title,
      className,
      srcDoc,
      style,
      useTianjiTheme = true,
      sandbox,
      referrerPolicy = 'no-referrer',
      ...rest
    } = props;
    const theme = useTheme();
    const isMount = useIsMount();

    // Use html prop for srcDoc if provided, otherwise fallback to srcDoc from props
    const content = React.useMemo(() => {
      const raw = html ?? srcDoc;

      if (typeof raw !== 'string') {
        return raw;
      }

      if (!useTianjiTheme) {
        return raw;
      }

      // inject some style for improve display in tianji
      return `
      <style>
        :root {
          color-scheme: ${theme};
        }
      </style>
      ${raw}
    `;
    }, [html, srcDoc, theme, useTianjiTheme]);

    const resolvedSandbox = React.useMemo(() => {
      if (sandbox === undefined) {
        return DEFAULT_HTML_RENDER_SANDBOX;
      }
      // Never allow allow-same-origin alongside scripts for untrusted HTML previews.
      return sandbox
        .split(/\s+/)
        .filter((token) => token && token !== 'allow-same-origin')
        .join(' ');
    }, [sandbox]);

    return (
      <iframe
        ref={ref}
        srcDoc={content}
        className={cn(
          'border-0',
          isMount ? 'bg-white' : 'bg-transparent',
          className
        )}
        title={title}
        sandbox={resolvedSandbox}
        referrerPolicy={referrerPolicy}
        style={{ ...style }}
        {...rest}
      />
    );
  })
);
HTMLRender.displayName = 'HtmlRender';
