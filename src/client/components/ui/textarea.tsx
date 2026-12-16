import * as React from 'react';

import { cn } from '@/utils/style';

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<'textarea'>
>(({ className, ...props }, ref) => {
  return (
    <textarea
      className={cn(
        'ui-textarea border-input placeholder:text-muted-foreground focus-visible:bg-accent flex min-h-[60px] w-full rounded-md border bg-transparent px-3 py-2 text-base shadow-sm disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        className
      )}
      ref={ref}
      {...props}
    />
  );
});
Textarea.displayName = 'Textarea';

export { Textarea };
