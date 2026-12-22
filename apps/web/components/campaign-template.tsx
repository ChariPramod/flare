'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, useApi, type Session } from '../lib/api';
import { FormDialog } from './audience-parts';
import type { Campaign, Content } from './campaign-model';
import { useReload } from './content-parts';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { identifierFrom, identifierProblem } from './template-create';

export function templateContent(campaign: Pick<Campaign, 'variants' | 'winner'>, saved: Content) {
  const version = campaign.variants?.[campaign.winner ?? 0];
  const own = version?.html ? version : undefined;
  return {
    content: {
      subject: version?.subject ?? saved.subject,
      html: own?.html ?? saved.html,
      text: (own ? own.text : saved.text_body) ?? undefined,
      variables: saved.variables ?? {},
    },
    design: own ? undefined : (saved.design ?? undefined),
  };
}

export function SaveAsTemplate({
  campaign,
  open,
  onClose,
}: {
  campaign: Campaign;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const reload = useReload('templates');
  const { data: session } = useApi<Session>('session');
  const [name, setName] = useState(campaign.name.slice(0, 120));
  const [typed, setTyped] = useState<string>();
  const [checked, setChecked] = useState(false);
  const identifier = typed ?? identifierFrom(name);
  const nameProblem = name.trim() ? undefined : 'Give the template a name.';
  const problem = identifierProblem(identifier);
  const save = () => {
    setChecked(true);
    if (nameProblem || problem) return undefined;
    return api<Content>(
      `templates/${campaign.template_id}?version=${campaign.template_version}`,
    ).then(async (saved) => {
      const { content, design } = templateContent(campaign, saved);
      const { id } = session?.principal.production
        ? await api<{ id: string }>('platform/templates', 'POST', {
            name: name.trim(),
            alias: identifier,
            subject: content.subject,
            html: content.html,
            text: content.text,
          })
        : await api<{ id: string }>('templates', 'POST', {
            name: name.trim(),
            identifier,
            content,
            design,
          });
      await reload();
      toast.success(`“${name.trim()}” is a template now`, {
        action: { label: 'Open it', onClick: () => router.push(`/templates/${id}`) },
      });
    });
  };
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Save this email as a template"
      description="A copy of the email, to use again in campaigns, automations and code. This campaign does not change."
      submitLabel="Save template"
      submit={save}
    >
      <Field label="Template name" error={checked ? nameProblem : undefined}>
        <Input
          name="name"
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field
        label="Template identifier"
        help="Developers use it to find this template."
        error={checked && !nameProblem ? problem : undefined}
      >
        <Input
          mono
          name="identifier"
          maxLength={100}
          spellCheck={false}
          autoCapitalize="none"
          value={identifier}
          onChange={(event) => setTyped(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
