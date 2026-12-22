'use client';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import {
  createContext,
  use,
  type ComponentProps,
  type FocusEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import './input-modality';
import { Kbd } from './kbd';
import styles from './tooltip.module.css';

const Provided = createContext(false);

export function TooltipProvider({
  delayDuration = 300,
  skipDelayDuration = 300,
  children,
  ...rest
}: ComponentProps<typeof RadixTooltip.Provider>) {
  return (
    <RadixTooltip.Provider
      {...rest}
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
    >
      <Provided value={true}>{children}</Provided>
    </RadixTooltip.Provider>
  );
}

function keyboardOnly(event: FocusEvent<HTMLElement>) {
  if (!event.currentTarget.matches(':focus-visible')) event.preventDefault();
}

export function Tooltip({
  label,
  shortcut,
  side = 'top',
  children,
}: {
  label: ReactNode;
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  children: ReactElement;
}) {
  const provided = use(Provided);
  const tooltip = (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild onFocus={keyboardOnly}>
        {children}
      </RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          data-slot="tooltip"
          data-reduced="fade"
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className={styles.tooltip}
        >
          {label}
          {shortcut && <Kbd>{shortcut}</Kbd>}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  );
  return provided ? tooltip : <TooltipProvider>{tooltip}</TooltipProvider>;
}
