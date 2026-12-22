'use client';

import { Code } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { requestCode, type ApiCall } from '../../lib/request-code';
import { useApiAddress } from '../api-request';
import { CodeSamples } from '../code-samples';
import { Button } from '../ds/button';
import styles from './people.module.css';

export function FormCode({ call, note }: { call: (form: FormData) => ApiCall; note?: string }) {
  const [form, setForm] = useState<FormData>();
  const box = useRef<HTMLDivElement>(null);
  const address = useApiAddress();
  const open = form !== undefined;
  const read = () => {
    const element = box.current?.closest('form');
    if (element) setForm(new FormData(element));
  };
  useEffect(() => {
    const element = box.current?.closest('form');
    if (!open || !element) return;
    const update = () => setForm(new FormData(element));
    element.addEventListener('input', update);
    return () => element.removeEventListener('input', update);
  }, [open]);
  return (
    <div ref={box} className={styles.formCode}>
      <Button
        size="sm"
        variant="ghost"
        type="button"
        aria-expanded={open}
        leading={<Code size={16} aria-hidden="true" />}
        onClick={() => (open ? setForm(undefined) : read())}
      >
        {open ? 'Hide the API request' : 'Show the API request'}
      </Button>
      {form && (
        <>
          <CodeSamples samples={requestCode(call(form), address)} />
          {note && <p className={styles.quiet}>{note}</p>}
        </>
      )}
    </div>
  );
}
