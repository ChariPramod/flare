'use client';

import { useState, type ChangeEvent } from 'react';
import { Dropzone } from '../ds/dropzone';
import { Switch } from '../ds/switch';
import { Field, Input, PasswordInput } from '../ds/text-field';
import type { Credential } from './providers';

export function CredentialField({
  credential: { label, kind, optional, help, placeholder },
  value,
  problem,
  onChange,
}: {
  credential: Credential;
  value: string;
  problem?: string;
  onChange: (value: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const shared = {
    value,
    placeholder,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
  };
  if (kind === 'switch')
    return (
      <Switch
        label={label}
        description={help}
        checked={value === 'true'}
        onCheckedChange={(on) => onChange(on ? 'true' : '')}
      />
    );
  return (
    <Field label={label} optional={optional} help={help} error={problem}>
      {kind === 'secret' ? (
        <PasswordInput autoComplete="new-password" {...shared} />
      ) : kind === 'file' ? (
        <Dropzone
          file={file}
          title="Drop the key file here"
          extensions={['.p8', '.pem']}
          maxBytes={20_000}
          onFileChange={(next) => {
            setFile(next);
            if (next) void next.text().then(onChange, () => onChange(''));
            else onChange('');
          }}
        />
      ) : (
        <Input autoComplete="off" spellCheck={false} {...shared} />
      )}
    </Field>
  );
}
