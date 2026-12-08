import React, { useMemo, useRef } from 'react';
import { useEvent } from './useEvent';

const KEYBOARD_OPEN_KEYS = new Set(['Enter', ' ', 'ArrowDown', 'ArrowUp']);
const KEYBOARD_CLOSE_KEYS = new Set([
  'Escape',
  'Enter',
  ' ',
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);
const TEXT_INPUT_EDIT_KEYS = new Set([
  ' ',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);

function isTextInputTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

interface UseKeyboardFocusReturnOptions {
  defaultRestore?: boolean;
  shouldSkipRestore?: () => boolean;
}

/**
 * Restores focus to an overlay trigger only after keyboard interaction,
 * avoiding unintended focus-visible rings and trapped trigger focus after
 * pointer selections.
 */
export function useKeyboardFocusReturn<T extends HTMLElement = HTMLButtonElement>(
  targetRef: React.RefObject<T | null>,
  options: UseKeyboardFocusReturnOptions = {}
) {
  const { defaultRestore = false, shouldSkipRestore } = options;
  const shouldRestoreRef = useRef(defaultRestore);

  const markPointer = useEvent(() => {
    shouldRestoreRef.current = false;
  });

  const markKeyboard = useEvent(() => {
    shouldRestoreRef.current = true;
  });

  const handleTriggerKeyDown = useEvent((event: React.KeyboardEvent) => {
    if (KEYBOARD_OPEN_KEYS.has(event.key)) {
      shouldRestoreRef.current = true;
    }
  });

  const handleContentClickCapture = useEvent((event: React.MouseEvent) => {
    if (event.detail > 0) {
      shouldRestoreRef.current = false;
    }
  });

  const handleContentKeyDownCapture = useEvent(
    (event: React.KeyboardEvent) => {
      if (
        TEXT_INPUT_EDIT_KEYS.has(event.key) &&
        isTextInputTarget(event.target)
      ) {
        return;
      }

      if (KEYBOARD_CLOSE_KEYS.has(event.key)) {
        shouldRestoreRef.current = true;
      }
    }
  );

  const handleCloseAutoFocus = useEvent((event: Event) => {
    event.preventDefault();
    const shouldRestore = shouldRestoreRef.current;
    shouldRestoreRef.current = defaultRestore;

    if (shouldSkipRestore?.()) {
      return;
    }

    if (shouldRestore) {
      targetRef.current?.focus();
    }
  });

  const triggerProps = useMemo(
    () => ({
      onPointerDown: markPointer,
      onKeyDown: handleTriggerKeyDown,
    }),
    [handleTriggerKeyDown, markPointer]
  );

  const contentProps = useMemo(
    () => ({
      onPointerDownCapture: markPointer,
      onClickCapture: handleContentClickCapture,
      onKeyDownCapture: handleContentKeyDownCapture,
      onEscapeKeyDown: markKeyboard,
      onInteractOutside: markPointer,
      onCloseAutoFocus: handleCloseAutoFocus,
    }),
    [
      handleCloseAutoFocus,
      handleContentClickCapture,
      handleContentKeyDownCapture,
      markKeyboard,
      markPointer,
    ]
  );

  return {
    triggerProps,
    contentProps,
  };
}
