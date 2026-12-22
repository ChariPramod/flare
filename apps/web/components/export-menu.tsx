'use client';
import { Braces, Download, FileSpreadsheet } from 'lucide-react';
import { downloadFrom } from '../lib/download';
import { Button } from './ds/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { toast } from './ds/toast';
import { message } from './sending-parts';

const formats = [
  { id: 'csv', name: 'CSV', detail: 'Opens in a spreadsheet', Icon: FileSpreadsheet },
  { id: 'jsonl', name: 'JSON lines', detail: 'One JSON object a line, for scripts', Icon: Braces },
];

export function ExportMenu({
  path,
  params,
  file,
  what,
}: {
  path: string;
  params: Record<string, string>;
  file: string;
  what: string;
}) {
  const save = (format: string) =>
    toast
      .promise(
        downloadFrom(`${path}?${new URLSearchParams({ ...params, format })}`, `${file}.${format}`),
        {
          loading: 'Preparing the file…',
          success: 'File saved',
          error: (error) => ({ title: 'The export failed', description: message(error) }),
        },
      )
      .catch(() => undefined);
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          leading={<Download size={16} aria-hidden="true" />}
          aria-label="Export"
        >
          Export
        </Button>
      </MenuTrigger>
      <MenuContent align="end">
        {formats.map(({ id, name, detail, Icon }) => (
          <MenuItem
            key={id}
            icon={<Icon size={16} />}
            detail={detail}
            onSelect={() => void save(id)}
          >
            {what} as {name}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
