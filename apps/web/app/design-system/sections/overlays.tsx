'use client';

import {
  Archive,
  ArrowUpDown,
  Clock,
  Copy,
  Ellipsis,
  Eye,
  Filter,
  FolderInput,
  MousePointerClick,
  Pencil,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, IconButton } from '../../../components/ds/button';
import { Command, CommandDialog, type CommandEntry } from '../../../components/ds/command';
import command from '../../../components/ds/command.module.css';
import {
  ConfirmDialog,
  ConfirmFace,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTrigger,
} from '../../../components/ds/dialog';
import dialog from '../../../components/ds/dialog.module.css';
import { Drawer, DrawerContent, DrawerHandle, DrawerTrigger } from '../../../components/ds/drawer';
import drawer from '../../../components/ds/drawer.module.css';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from '../../../components/ds/menu';
import {
  Popover,
  PopoverArrow,
  PopoverClose,
  PopoverContent,
  PopoverHeader,
  PopoverTrigger,
} from '../../../components/ds/popover';
import popover from '../../../components/ds/popover.module.css';
import { Select, SelectItem } from '../../../components/ds/select';
import { Field } from '../../../components/ds/text-field';
import { Toaster, toast } from '../../../components/ds/toast';
import { Tooltip, TooltipProvider } from '../../../components/ds/tooltip';
import tooltip from '../../../components/ds/tooltip.module.css';
import { Kbd } from '../../../components/ds/kbd';
import { Specimen } from '../specimen';
import { campaigns, commands } from './overlays-data';
import {
  ContactDetails,
  DangerStill,
  FilterForm,
  MenuStill,
  PhonePanel,
  SegmentForm,
  Themes,
} from './overlays-parts';
import styles from './overlays.module.css';

function Tooltips() {
  return (
    <Specimen
      title="Tooltip"
      description="Names an icon. Rest on one, then slide along: the next ones are there at once."
      motion="opens after 300ms · in 150ms ease-panel from 0.97 at the trigger · out 100ms · neighbours at once"
      layout="block"
    >
      <div className={styles.row}>
        <Tooltip label="Duplicate" shortcut="⌘D">
          <IconButton label="Duplicate">
            <Copy size={16} />
          </IconButton>
        </Tooltip>
        <Tooltip label="Edit">
          <IconButton label="Edit">
            <Pencil size={16} />
          </IconButton>
        </Tooltip>
        <Tooltip label="Archive">
          <IconButton label="Archive">
            <Archive size={16} />
          </IconButton>
        </Tooltip>
        <Tooltip label="Opens to the right" side="right">
          <Button variant="outline">Right</Button>
        </Tooltip>
      </div>
      <Themes>
        <div className={styles.tips}>
          <div className={styles.tip}>
            <span className={tooltip.surface}>Archive</span>
            <IconButton label="Archive">
              <Archive size={16} />
            </IconButton>
          </div>
          <div className={styles.tip}>
            <span className={tooltip.surface} data-slot="tooltip-still">
              Search <Kbd>⌘K</Kbd>
            </span>
            <IconButton label="Search">
              <Search size={16} />
            </IconButton>
          </div>
        </div>
      </Themes>
    </Specimen>
  );
}

function Menus() {
  const [opens, setOpens] = useState(true);
  const [clicks, setClicks] = useState(false);
  const [sort, setSort] = useState('newest');
  return (
    <Specimen
      title="Menu"
      description="Actions for one thing. The highlight follows the pointer at once and never slides."
      motion="in 150ms ease-panel, opacity and scale from 0.96 · out 120ms ease-soft · from the trigger · from the keyboard: at once"
      layout="block"
    >
      <div className={styles.row}>
        <Menu>
          <MenuTrigger asChild>
            <Button variant="outline" trailing={<Ellipsis />}>
              Campaign
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuLabel>Campaign</MenuLabel>
            <MenuItem icon={<Copy />} shortcut="⌘D">
              Duplicate
            </MenuItem>
            <MenuItem icon={<Send />} detail="To maya@northwind.example">
              Send a test
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger icon={<FolderInput />}>Move to</MenuSubTrigger>
              <MenuSubContent>
                <MenuItem>Autumn</MenuItem>
                <MenuItem>Product news</MenuItem>
                <MenuItem>Archive</MenuItem>
              </MenuSubContent>
            </MenuSub>
            <MenuSeparator />
            <MenuLabel>Show</MenuLabel>
            <MenuCheckboxItem
              icon={<Eye />}
              checked={opens}
              onCheckedChange={(next) => setOpens(next === true)}
            >
              Open rate
            </MenuCheckboxItem>
            <MenuCheckboxItem
              icon={<MousePointerClick />}
              checked={clicks}
              onCheckedChange={(next) => setClicks(next === true)}
            >
              Click rate
            </MenuCheckboxItem>
            <MenuSeparator />
            <MenuItem icon={<Clock />} disabled>
              Pause sending
            </MenuItem>
            <MenuItem icon={<Trash2 />} tone="danger">
              Delete
            </MenuItem>
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" leading={<ArrowUpDown />}>
              Sort
            </Button>
          </MenuTrigger>
          <MenuContent align="end">
            <MenuRadioGroup value={sort} onValueChange={setSort}>
              <MenuRadioItem value="newest">Newest first</MenuRadioItem>
              <MenuRadioItem value="name">By name</MenuRadioItem>
              <MenuRadioItem value="opens">Most opened</MenuRadioItem>
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      </div>
      <Themes>
        <MenuStill />
        <DangerStill />
      </Themes>
    </Specimen>
  );
}

function Popovers() {
  return (
    <Specimen
      title="Popover"
      description="A small surface for a form or a few details. Focus moves in, and back when it closes."
      motion="in 150ms ease-panel, opacity and scale from 0.96 · out 120ms ease-soft · from the trigger · from the keyboard: at once"
      layout="block"
    >
      <div className={styles.row}>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" leading={<Filter />}>
              Filter
            </Button>
          </PopoverTrigger>
          <PopoverContent title="Filter campaigns" description="Show only what you need.">
            <FilterForm
              close={
                <PopoverClose asChild>
                  <Button variant="primary">Apply</Button>
                </PopoverClose>
              }
            />
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost">With an arrow</Button>
          </PopoverTrigger>
          <PopoverContent arrow align="center" aria-label="Open rate">
            45.2% of the people who got it opened it.
          </PopoverContent>
        </Popover>
      </div>
      <Themes>
        <Popover open>
          <div className={`${popover.surface} ${styles.popoverStill}`}>
            <span className={styles.arrowStill}>
              <PopoverArrow />
            </span>
            <PopoverHeader title="Filter campaigns" description="Show only what you need." />
            <FilterForm />
          </div>
        </Popover>
      </Themes>
    </Specimen>
  );
}

function SendDialog() {
  return (
    <>
      <DialogHeader
        title="Send Holiday hours now?"
        description="It goes to 8,240 people on Newsletter. Once it starts, it can’t be called back."
        close={false}
      />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <DialogClose asChild>
          <Button variant="primary">Send now</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function Dialogs() {
  return (
    <Specimen
      title="Dialog"
      description="One question at a time, over a dimmed page. The button says what will happen."
      motion="scrim 200ms · panel in 200ms ease-panel, opacity and scale from 0.96 · out 150ms ease-soft · from its centre"
      layout="block"
    >
      <div className={styles.row}>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="outline">Open dialog</Button>
          </DialogTrigger>
          <DialogContent>
            <SendDialog />
          </DialogContent>
        </Dialog>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="ghost">Wide, 640</Button>
          </DialogTrigger>
          <DialogContent size="wide">
            <SendDialog />
          </DialogContent>
        </Dialog>
      </div>
      <Themes dimmed>
        <Dialog open modal={false}>
          <div className={dialog.surface} style={{ width: '100%', maxWidth: 480 }}>
            <SendDialog />
          </div>
        </Dialog>
      </Themes>
    </Specimen>
  );
}

const removal = {
  title: 'Remove mail.northwind.example?',
  description:
    'Email from this address stops at once. To bring it back you verify its DNS records again.',
  confirmLabel: 'Hold to remove',
  hold: { busyLabel: 'Removing', doneLabel: 'Removed' },
  cancelLabel: 'Keep it',
};

function Confirms() {
  const [open, setOpen] = useState(false);
  return (
    <Specimen
      title="Confirm dialog"
      description="Before something is lost. The safe button has the focus, and a click outside does nothing."
      motion="as the dialog · hold 1.5s, let go and it drains in 200ms · removed: 900ms, then it closes"
      layout="block"
    >
      <Button variant="danger-outline" onClick={() => setOpen(true)}>
        Remove domain
      </Button>
      <ConfirmDialog
        {...removal}
        open={open}
        onOpenChange={setOpen}
        onConfirm={() => new Promise((done) => setTimeout(done, 900))}
      />
      <Themes dimmed>
        <Dialog open modal={false}>
          <div className={dialog.surface} style={{ width: '100%', maxWidth: 480 }}>
            <ConfirmFace {...removal} />
          </div>
        </Dialog>
      </Themes>
    </Specimen>
  );
}

function FormDialogs() {
  return (
    <Specimen
      title="Form dialog"
      description="The fields scroll under a fixed header and footer. A hairline shows only where more is hidden."
      motion="as the dialog · hairline 100ms"
      layout="block"
    >
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline">New segment</Button>
        </DialogTrigger>
        <DialogContent style={{ maxHeight: 'min(560px, 100dvh - 32px)' }}>
          <SegmentForm long />
        </DialogContent>
      </Dialog>
      <Themes dimmed>
        <Dialog open modal={false}>
          <div className={dialog.surface} style={{ width: '100%', maxWidth: 480, height: 420 }}>
            <SegmentForm long />
          </div>
        </Dialog>
      </Themes>
    </Specimen>
  );
}

function Drawers() {
  return (
    <Specimen
      title="Drawer"
      description="The details of one row, without leaving the list. On touch it follows the finger; a flick closes it."
      motion="in 300ms ease-drawer from its edge · out 200ms ease-soft · let go early: back with spring soft"
      layout="block"
    >
      <div className={styles.row}>
        <Drawer>
          <DrawerTrigger asChild>
            <Button variant="outline">From the right</Button>
          </DrawerTrigger>
          <DrawerContent>
            <ContactDetails />
          </DrawerContent>
        </Drawer>
        <Drawer>
          <DrawerTrigger asChild>
            <Button variant="outline">From the left</Button>
          </DrawerTrigger>
          <DrawerContent side="left" aria-describedby={undefined}>
            <PhonePanel />
          </DrawerContent>
        </Drawer>
        <Drawer>
          <DrawerTrigger asChild>
            <Button variant="outline">Bottom sheet</Button>
          </DrawerTrigger>
          <DrawerContent side="bottom">
            <ContactDetails />
          </DrawerContent>
        </Drawer>
      </div>
      <Themes dimmed edge="right">
        <Drawer open>
          <div className={drawer.surface} data-side="right" style={{ width: '88%', height: 620 }}>
            <ContactDetails />
          </div>
        </Drawer>
      </Themes>
      <Themes dimmed edge="bottom">
        <Drawer open>
          <div className={drawer.surface} data-side="bottom" style={{ maxWidth: 390 }}>
            <DrawerHandle />
            <ContactDetails />
          </div>
        </Drawer>
      </Themes>
      <Themes dimmed edge="left">
        <Drawer open>
          <div className={drawer.surface} data-side="left" style={{ height: 320 }}>
            <PhonePanel />
          </div>
        </Drawer>
      </Themes>
    </Specimen>
  );
}

function Palette() {
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState('');
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setOpen((now) => !now);
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, []);
  const choose = (entry: CommandEntry) => {
    setLast(entry.title);
    setOpen(false);
  };
  return (
    <Specimen
      title="Command palette"
      description="Every page and action, one shortcut away. Press ⌘K here, then click the button and compare."
      motion="opened with a click: 150ms ease-panel, opacity and scale from 0.98 · opened with ⌘K: at once · the highlight jumps"
      layout="block"
    >
      <div className={styles.row}>
        <Button variant="outline" leading={<Search />} shortcut="⌘K" onClick={() => setOpen(true)}>
          Search
        </Button>
        <span className={styles.last} role="status">
          {last && `You chose ${last}`}
        </span>
      </div>
      <CommandDialog open={open} onOpenChange={setOpen} groups={commands} onSelect={choose} />
      <Themes dimmed>
        {['', 'new', 'invite', 'fernhill'].map((query) => (
          <div key={query} className={command.surface} style={{ width: '100%' }}>
            <Command groups={commands} onSelect={() => undefined} defaultQuery={query} />
          </div>
        ))}
      </Themes>
    </Specimen>
  );
}

function Layers() {
  return (
    <Specimen
      title="On top of each other"
      description="A popover, a list and a toast over an open dialog. Escape closes the top one first. A toast never closes what is under it."
      layout="block"
    >
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline">Schedule</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader
            title="Schedule Holiday hours"
            description="It goes to 8,240 people on Newsletter."
          />
          <DialogBody>
            <Field label="Time zone">
              <Select defaultValue="own">
                <SelectItem value="own">Their own time</SelectItem>
                <SelectItem value="lisbon">Lisbon</SelectItem>
                <SelectItem value="new-york">New York</SelectItem>
              </Select>
            </Field>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" leading={<Filter />}>
                  Who gets it
                </Button>
              </PopoverTrigger>
              <PopoverContent title="Who gets it" description="Leave some people out.">
                <FilterForm
                  close={
                    <PopoverClose asChild>
                      <Button variant="primary">Apply</Button>
                    </PopoverClose>
                  }
                />
              </PopoverContent>
            </Popover>
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() =>
                toast('Draft saved', { action: { label: 'Undo', onClick: () => undefined } })
              }
            >
              Save draft
            </Button>
            <DialogClose asChild>
              <Button variant="primary">Schedule</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Toaster />
    </Specimen>
  );
}

function InUse() {
  const [names, setNames] = useState(campaigns);
  const [removing, setRemoving] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <Specimen
      title="In use"
      description="A row’s menu. Delete asks first, then the focus goes back to the row."
      layout="block"
    >
      <div className={styles.table}>
        {names.map(({ name, status }) => (
          <div key={name} className={styles.tableRow}>
            <span>{name}</span>
            <span className={styles.status}>{status}</span>
            <Menu>
              <MenuTrigger asChild>
                <IconButton label={`Actions for ${name}`}>
                  <Ellipsis size={16} />
                </IconButton>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem icon={<Pencil />}>Edit</MenuItem>
                <MenuItem icon={<Copy />} shortcut="⌘D">
                  Duplicate
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  icon={<Trash2 />}
                  tone="danger"
                  onSelect={() => {
                    setRemoving(name);
                    setOpen(true);
                  }}
                >
                  Delete
                </MenuItem>
              </MenuContent>
            </Menu>
          </div>
        ))}
      </div>
      {names.length < campaigns.length && (
        <div className={styles.end}>
          <Button variant="ghost" onClick={() => setNames(campaigns)}>
            Bring them back
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${removing}?`}
        description="The campaign and its results are gone for good."
        confirmLabel="Delete campaign"
        onConfirm={() => setNames((now) => now.filter(({ name }) => name !== removing))}
      />
    </Specimen>
  );
}

export default function Overlays() {
  return (
    <TooltipProvider>
      <Tooltips />
      <Menus />
      <Popovers />
      <Dialogs />
      <Confirms />
      <FormDialogs />
      <Drawers />
      <Palette />
      <Layers />
      <InUse />
    </TooltipProvider>
  );
}
