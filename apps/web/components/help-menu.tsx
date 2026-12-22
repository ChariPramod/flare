'use client';

import { BookOpen, CircleHelp, Compass, Play, ScanSearch, Search } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../lib/api';
import { IconButton } from './ds/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './ds/menu';
import { Tooltip } from './ds/tooltip';
import { startTour } from './tour/start';
import { readTour } from './tour/store';

export function HelpMenu({
  userId,
  shortcut,
  className,
  onSearch,
}: {
  userId: string;
  shortcut: string;
  className?: string;
  onSearch: () => void;
}) {
  const [open, setOpen] = useState(false);
  const paused = open && readTour(userId).paused;
  const me = useApi<{ api_url: string }>('platform/me');
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip label="Help" side="bottom">
        <MenuTrigger asChild>
          <IconButton label="Help" className={className}>
            <CircleHelp aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end">
        <MenuItem icon={<ScanSearch strokeWidth={1.6} />} onSelect={() => startTour('page')}>
          Explain this page
        </MenuItem>
        {paused && (
          <MenuItem icon={<Play strokeWidth={1.6} />} onSelect={() => startTour('resume')}>
            Continue the tour
          </MenuItem>
        )}
        <MenuItem icon={<Compass strokeWidth={1.6} />} onSelect={() => startTour('welcome')}>
          Take the whole tour
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<Search strokeWidth={1.6} />} shortcut={shortcut} onSelect={onSearch}>
          Search pages
        </MenuItem>
        {me.data?.api_url && (
          <MenuItem
            icon={<BookOpen strokeWidth={1.6} />}
            onSelect={() =>
              window.open(`${me.data!.api_url}/reference`, '_blank', 'noopener,noreferrer')
            }
          >
            API reference
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
