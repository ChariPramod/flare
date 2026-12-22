import type { FocusEvent, PointerEvent } from 'react';
import './input-modality';

export const focusSource = {
  onPointerDownCapture(event: PointerEvent<HTMLElement>) {
    event.currentTarget.dataset.pointer = '';
  },
  onFocusCapture(event: FocusEvent<HTMLElement>) {
    if (document.documentElement.dataset.input === 'pointer') {
      event.currentTarget.dataset.pointer = '';
    } else delete event.currentTarget.dataset.pointer;
  },
};
