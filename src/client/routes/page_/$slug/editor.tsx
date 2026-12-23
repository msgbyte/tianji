import { useRememberedResource } from '@/hooks/useRememberedResource';
import React, { useState, useRef, useEffect } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { trpc } from '@/api/trpc';
import { useLocalStorageState, useDebounce } from 'ahooks';
import { CommonWrapper } from '@/components/CommonWrapper';
import { CommonHeader } from '@/components/CommonHeader';
import { HtmlEditor, HtmlEditorRef } from '@/components/CodeEditor';
import { Allotment } from 'allotment';
import {
  WebPreview,
  WebPreviewBody,
  WebPreviewNavigation,
  WebPreviewNavigationButton,
} from '@/components/ai-elements/web-preview';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import {
  LuMousePointer2,
  LuColumns2,
  LuPanelTop,
  LuSparkles,
  LuSave,
} from 'react-icons/lu';
import { cn } from '@/utils/style';
import { HtmlEditorAIChatPanel } from '@/components/page/HtmlEditorAIChatPanel';
import { useCurrentWorkspaceId } from '@/store/user';
import { ErrorTip } from '@/components/ErrorTip';
import { toast } from 'sonner';
import { useTranslation } from '@i18next-toolkit/react';
import { Separator } from '@/components/ui/separator';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useEvent } from '@/hooks/useEvent';

import 'allotment/dist/style.css';

export const Route = createFileRoute('/page/$slug/editor')({
  component: PageComponent,
});

type LayoutMode = 'split' | 'tabs';

const ELEMENT_SELECTOR_BRIDGE_SCRIPT = `<script data-tianji-element-selector="true">(function(){
  var enabled = false;
  var hovered = null;
  var styleId = 'element-selector-style';
  function ensureStyle() {
    if (document.getElementById(styleId)) return;
    var style = document.createElement('style');
    style.id = styleId;
    style.textContent = '.tianji-element-hover{outline:2px solid #3b82f6 !important;outline-offset:2px !important;cursor:pointer !important;background-color:rgba(59,130,246,0.1) !important;}';
    (document.head || document.documentElement).appendChild(style);
  }
  function clearHover() {
    if (hovered) {
      hovered.classList.remove('tianji-element-hover');
      hovered = null;
    }
  }
  function onMouseOver(e) {
    if (!enabled) return;
    var target = e.target;
    if (!target || target.nodeType !== 1) return;
    e.stopPropagation();
    if (hovered && hovered !== target) {
      hovered.classList.remove('tianji-element-hover');
    }
    target.classList.add('tianji-element-hover');
    hovered = target;
    window.parent.postMessage({
      type: 'tianji:element-hover',
      lineStart: target.getAttribute('data-line-start') || '',
      lineEnd: target.getAttribute('data-line-end') || ''
    }, '*');
  }
  function onMouseOut(e) {
    if (!enabled) return;
    var target = e.target;
    if (target && target.nodeType === 1) {
      target.classList.remove('tianji-element-hover');
    }
    window.parent.postMessage({ type: 'tianji:element-out' }, '*');
  }
  function onClick(e) {
    if (!enabled) return;
    var target = e.target;
    if (!target || target.nodeType !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    target.classList.remove('tianji-element-hover');
    var className = typeof target.className === 'string'
      ? target.className.replace('tianji-element-hover', '').trim()
      : '';
    window.parent.postMessage({
      type: 'tianji:element-select',
      element: {
        tagName: String(target.tagName || ''),
        className: className,
        id: String(target.id || ''),
        lineStart: target.getAttribute('data-line-start') || '',
        lineEnd: target.getAttribute('data-line-end') || '',
        textContent: String(target.textContent || '').substring(0, 100),
        outerHTML: String(target.outerHTML || '').substring(0, 300)
      }
    }, '*');
    enabled = false;
    hovered = null;
  }
  window.addEventListener('message', function(e) {
    if (e.source !== window.parent || !e.data || e.data.type !== 'tianji:set-select-mode') return;
    enabled = Boolean(e.data.enabled);
    if (enabled) {
      ensureStyle();
    } else {
      clearHover();
    }
  });
  document.addEventListener('mouseover', onMouseOver, true);
  document.addEventListener('mouseout', onMouseOut, true);
  document.addEventListener('click', onClick, true);
})();</script>`;

function injectElementSelectorBridge(html: string): string {
  if (/<\/body>/i.test(html)) {
    return html.replace(
      /<\/body>/i,
      (match) => `${ELEMENT_SELECTOR_BRIDGE_SCRIPT}${match}`
    );
  }
  return `${html}${ELEMENT_SELECTOR_BRIDGE_SCRIPT}`;
}

function PageComponent() {
  const workspaceId = useCurrentWorkspaceId();
  const { slug } = Route.useParams();
  const resourceQuery = trpc.page.getPageInfo.useQuery(
    { slug },
    {
      refetchOnWindowFocus: false,
    }
  );
  useRememberedResource(`/page/${slug}`, resourceQuery);
  const { data: pageInfo } = resourceQuery;
  const editPage = trpc.page.editPage.useMutation();
  const [htmlCode, setHtmlCode] = useState('');
  const { t } = useTranslation();

  useEffect(() => {
    if (pageInfo && pageInfo.type === 'static' && pageInfo.payload?.html) {
      setHtmlCode(pageInfo.payload.html);
    }
  }, [pageInfo, setHtmlCode]);

  const [layoutMode, setLayoutMode] = useLocalStorageState<LayoutMode>(
    'tianji-html-editor-layout',
    {
      defaultValue: 'split',
    }
  );
  const [aiPanelVisible, setAiPanelVisible] = useLocalStorageState(
    'tianji-html-editor-ai-panel',
    {
      defaultValue: false,
    }
  );
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedElement, setSelectedElement] = useState<{
    tagName: string;
    className: string;
    id: string;
    lineStart: string;
    lineEnd: string;
    textContent: string;
    outerHTML: string;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const editorRef = useRef<HtmlEditorRef>(null);

  // Inject line numbers into HTML for accurate element tracking
  const injectLineNumbers = React.useCallback((htmlSource: string): string => {
    const lines = htmlSource.split('\n');
    const result: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNum = i + 1;

      // Match opening tags (exclude closing tags, comments, doctype)
      const tagMatch = line.match(/<(\w+)(\s[^>]*?)?(\s*\/)?>/);

      if (
        tagMatch &&
        !line.trim().startsWith('</') &&
        !line.trim().startsWith('<!--') &&
        !line.trim().startsWith('<!DOCTYPE')
      ) {
        const tagName = tagMatch[1];
        const attributes = tagMatch[2] || '';
        const isSelfClosing = tagMatch[3];

        // Skip non-body tags
        const skipTags = ['meta', 'link', 'script', 'style', 'title'];
        if (skipTags.includes(tagName.toLowerCase())) {
          result.push(line);
          continue;
        }

        // Find closing tag for non-self-closing elements
        let endLine = lineNum;
        if (!isSelfClosing) {
          const closingTag = `</${tagName}>`;
          for (let j = i; j < lines.length; j++) {
            if (lines[j].includes(closingTag)) {
              endLine = j + 1;
              break;
            }
          }
        }

        // Inject data attributes
        const injected = line.replace(
          `<${tagName}${attributes}${isSelfClosing || ''}>`,
          `<${tagName}${attributes} data-line-start="${lineNum}" data-line-end="${endLine}"${isSelfClosing || ''}>`
        );
        result.push(injected);
      } else {
        result.push(line);
      }
    }

    return result.join('\n');
  }, []);

  // Use debounced value and inject line numbers and postMessage selector bridge for preview
  const debouncedHtmlCode = useDebounce(htmlCode, { wait: 500 });
  const processedHtmlCode = React.useMemo(() => {
    return injectElementSelectorBridge(injectLineNumbers(debouncedHtmlCode));
  }, [debouncedHtmlCode, injectLineNumbers]);

  // Clear highlight when code changes
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.clearHighlight();
    }
  }, [htmlCode]);

  // Clear highlight when exiting select mode
  useEffect(() => {
    if (!isSelectMode && editorRef.current) {
      editorRef.current.clearHighlight();
    }
  }, [isSelectMode]);

  const handleSave = useEvent(async () => {
    if (!pageInfo?.id) {
      return;
    }

    try {
      await editPage.mutateAsync({
        id: pageInfo.id,
        workspaceId: pageInfo.workspaceId,
        payload: {
          html: htmlCode,
        },
      });
      toast.success('Saved successfully');
    } catch (e: any) {
      toast.error(e.message);
    }
  });

  const syncSelectMode = useEvent(() => {
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'tianji:set-select-mode',
        enabled: isSelectMode,
      },
      '*'
    );
  });

  useEffect(() => {
    syncSelectMode();
  }, [isSelectMode, processedHtmlCode, syncSelectMode]);

  // Handle element selection from sandboxed opaque-origin iframe via postMessage
  useEffect(() => {
    if (!isSelectMode) {
      return;
    }

    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) {
        return;
      }

      const data = event.data;
      if (!data || typeof data !== 'object') {
        return;
      }

      if (data.type === 'tianji:element-hover') {
        const startLine = Number.parseInt(String(data.lineStart ?? ''), 10);
        const endLine = Number.parseInt(String(data.lineEnd ?? ''), 10);

        if (
          Number.isInteger(startLine) &&
          Number.isInteger(endLine) &&
          startLine > 0 &&
          endLine >= startLine &&
          editorRef.current
        ) {
          editorRef.current.highlightLines(startLine, endLine);
        }
      } else if (data.type === 'tianji:element-out') {
        editorRef.current?.clearHighlight();
      } else if (
        data.type === 'tianji:element-select' &&
        data.element &&
        typeof data.element === 'object'
      ) {
        const element = data.element as Record<string, unknown>;
        const elementInfo = {
          tagName: String(element.tagName ?? '').slice(0, 64),
          className: String(element.className ?? '').slice(0, 256),
          id: String(element.id ?? '').slice(0, 128),
          lineStart: String(element.lineStart ?? '').slice(0, 16),
          lineEnd: String(element.lineEnd ?? '').slice(0, 16),
          textContent: String(element.textContent ?? '').slice(0, 100),
          outerHTML: String(element.outerHTML ?? '').slice(0, 300),
        };

        setSelectedElement(elementInfo);
        setIsSelectMode(false);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [isSelectMode]);

  const handleToggleSelectMode = () => {
    setIsSelectMode((prev) => !prev);
  };

  const renderPreview = () => (
    <WebPreview>
      <WebPreviewNavigation>
        <WebPreviewNavigationButton
          onClick={handleToggleSelectMode}
          tooltip={
            isSelectMode
              ? 'Exit Select Mode (click an element)'
              : 'Select Element'
          }
          className={cn(isSelectMode && 'bg-primary text-primary-foreground')}
          size="icon"
          Icon={LuMousePointer2}
        />

        {isSelectMode && (
          <span className="text-muted-foreground text-xs">
            {t('Click on an element to select it')}
          </span>
        )}
      </WebPreviewNavigation>
      <WebPreviewBody
        ref={iframeRef}
        className="h-full w-full border-0 bg-white"
        srcDoc={processedHtmlCode}
        onLoad={syncSelectMode}
      />
    </WebPreview>
  );

  const renderEditor = () => (
    <HtmlEditor
      ref={editorRef}
      value={htmlCode}
      onChange={setHtmlCode}
      height="100%"
      onSave={handleSave}
    />
  );

  // Render toolbar buttons
  const renderToolbarButtons = () => (
    <div className="flex items-center gap-1">
      <SimpleTooltip content={t('Split Layout')}>
        <Button
          size="icon-sm"
          variant={layoutMode === 'split' ? 'default' : 'ghost'}
          onClick={() => setLayoutMode('split')}
        >
          <LuColumns2 className="size-4" />
        </Button>
      </SimpleTooltip>
      <SimpleTooltip content={t('Tab Layout')}>
        <Button
          size="icon-sm"
          variant={layoutMode === 'tabs' ? 'default' : 'ghost'}
          onClick={() => setLayoutMode('tabs')}
        >
          <LuPanelTop className="size-4" />
        </Button>
      </SimpleTooltip>

      <Separator orientation="vertical" className="mx-1 h-6" />

      <SimpleTooltip content={t('AI Assistant')}>
        <Button
          size="icon-sm"
          variant={aiPanelVisible ? 'default' : 'ghost'}
          onClick={() => setAiPanelVisible(!aiPanelVisible)}
        >
          <LuSparkles className="size-4" />
        </Button>
      </SimpleTooltip>

      <SimpleTooltip content={t('Save')}>
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={handleSave}
          disabled={editPage.isPending}
        >
          <LuSave className="size-4" />
        </Button>
      </SimpleTooltip>
    </div>
  );

  // Render AI panel
  const renderAIPanel = () =>
    aiPanelVisible ? (
      <Allotment.Pane minSize={400} preferredSize={400} maxSize={600}>
        <HtmlEditorAIChatPanel
          workspaceId={workspaceId}
          currentHtmlCode={htmlCode ?? null}
          selectedElement={selectedElement}
          onHtmlGenerated={setHtmlCode}
          onClearSelectedElement={() => setSelectedElement(null)}
        />
      </Allotment.Pane>
    ) : null;

  // Render header with title and toolbar
  const renderHeader = (centerContent?: React.ReactNode) => (
    <div className="border-b px-4 py-3">
      <CommonHeader
        title={t('HTML Editor')}
        backTo={`/page/${encodeURIComponent(slug)}`}
        actions={
          <>
            {centerContent}
            {renderToolbarButtons()}
          </>
        }
      />
    </div>
  );

  // Render split layout mode
  const renderSplitLayout = () => (
    <>
      {renderHeader()}
      <Allotment>
        <Allotment.Pane className="h-full">{renderEditor()}</Allotment.Pane>
        <Allotment.Pane>{renderPreview()}</Allotment.Pane>
        {renderAIPanel()}
      </Allotment>
    </>
  );

  // Render tabs layout mode
  const renderTabsLayout = () => (
    <Tabs defaultValue="editor" className="flex h-full flex-col">
      {renderHeader(
        <TabsList>
          <TabsTrigger value="editor">{t('Editor')}</TabsTrigger>
          <TabsTrigger value="preview">{t('Preview')}</TabsTrigger>
        </TabsList>
      )}
      <Allotment>
        <Allotment.Pane>
          <TabsContent value="editor" className="mt-0 h-full">
            {renderEditor()}
          </TabsContent>
          <TabsContent value="preview" className="mt-0 h-full">
            {renderPreview()}
          </TabsContent>
        </Allotment.Pane>
        {renderAIPanel()}
      </Allotment>
    </Tabs>
  );

  if (pageInfo?.type !== 'static') {
    return <ErrorTip />;
  }

  return (
    <CommonWrapper>
      <div className="bg-background flex h-screen flex-col overflow-hidden">
        {layoutMode === 'split' ? renderSplitLayout() : renderTabsLayout()}
      </div>
    </CommonWrapper>
  );
}

export default PageComponent;
