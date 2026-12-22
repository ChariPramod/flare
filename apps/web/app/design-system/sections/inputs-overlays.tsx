'use client';

import { useState } from 'react';
import { Button } from '../../../components/ds/button';
import { Combobox, MultiCombobox, type Option } from '../../../components/ds/combobox';
import { DatePicker, DateTimeField } from '../../../components/ds/date-picker';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTrigger,
} from '../../../components/ds/dialog';
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTrigger,
} from '../../../components/ds/drawer';
import { Select, SelectItem } from '../../../components/ds/select';
import { TagInput } from '../../../components/ds/tag-input';
import { Field } from '../../../components/ds/text-field';
import { Specimen } from '../specimen';
import styles from './inputs.module.css';

const zones: Option[] = [
  'Abidjan',
  'Accra',
  'Berlin',
  'Dakar',
  'Kolkata',
  'Lagos',
  'Lisbon',
  'London',
  'Nairobi',
  'New York',
  'Paris',
  'São Paulo',
  'Sydney',
  'Tokyo',
].map((label) => ({ value: label, label }));
const lists: Option[] = ['Newsletter', 'Customers', 'Beta testers'].map((label) => ({
  value: label,
  label,
}));

function Fields({ today }: { today: string }) {
  const [zone, setZone] = useState<string | null>('Abidjan');
  const [to, setTo] = useState(['Newsletter']);
  const [people, setPeople] = useState([
    'leo@northwind.example',
    'ines@northwind.example',
    'tom@northwind.example',
    'maya@northwind.example',
  ]);
  const [until, setUntil] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>('2026-12-24');
  const [time, setTime] = useState<string | null>('14:30');
  return (
    <div className={styles.fields}>
      <Field label="From">
        <Select defaultValue="hello">
          <SelectItem value="hello">hello@mail.northwind.example</SelectItem>
          <SelectItem value="news">news@mail.northwind.example</SelectItem>
        </Select>
      </Field>
      <Field label="Send to">
        <MultiCombobox
          label="Send to"
          noun={['list', 'lists']}
          options={lists}
          values={to}
          onValuesChange={setTo}
        />
      </Field>
      <Field label="Copy to">
        <TagInput label="Copy to" overflow="count" values={people} onValuesChange={setPeople} />
      </Field>
      <Field label="Time zone">
        <Combobox label="Time zone" options={zones} value={zone} onValueChange={setZone} />
      </Field>
      <Field label="Schedule for">
        <DateTimeField
          label="Schedule for"
          day={day}
          time={time}
          onDayChange={setDay}
          onTimeChange={setTime}
          min={today}
          today={today}
        />
      </Field>
      <Field label="Stop on" optional>
        <DatePicker
          label="Stop on"
          value={until}
          onValueChange={setUntil}
          min={today}
          today={today}
        />
      </Field>
    </div>
  );
}

export function InsideSpecimen({ today }: { today: string }) {
  return (
    <Specimen
      title="Inside a dialog and a drawer"
      description="Every list opens above the panel. Escape closes the list first, then the panel, and focus goes back to the field."
      motion="lists as everywhere else · dialog 200ms · drawer 300ms ease-drawer"
    >
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline">Fields in a dialog</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader title="Schedule a campaign" description="Welcome to Northwind" />
          <DialogBody>
            <Fields today={today} />
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button variant="primary">Schedule</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Drawer>
        <DrawerTrigger asChild>
          <Button variant="outline">Fields in a drawer</Button>
        </DrawerTrigger>
        <DrawerContent>
          <DrawerHeader title="Campaign settings" description="Welcome to Northwind" />
          <DrawerBody>
            <Fields today={today} />
          </DrawerBody>
          <DrawerFooter>
            <DialogClose asChild>
              <Button variant="primary">Done</Button>
            </DialogClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </Specimen>
  );
}
