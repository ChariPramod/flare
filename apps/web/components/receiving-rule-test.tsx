'use client';
import { CircleCheck, CircleX } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAction, useApi } from '../lib/api';
import {
  conditionText,
  rawMessage,
  recipientText,
  type ReceivingRule,
  type RuleCondition,
} from '../lib/receiving';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DialogBody, DialogClose, DialogFooter, DialogHeader } from './ds/dialog';
import { Select, SelectItem } from './ds/select';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { rulesPath, type Listed } from './receiving-rule-data';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

type Received = { id: string; subject: string; rcpt_to: string; status: string };

export function TestRule({ rule }: { rule: ReceivingRule }) {
  const recent = useApi<Listed<Received>>('inbound?page=1');
  const emails = recent.data?.data.filter(({ status }) => status === 'parsed').slice(0, 20) ?? [];
  const [chosen, setChosen] = useState('new');
  const [from, setFrom] = useState('customer@example.com');
  const [to, setTo] = useState(rule.recipient.replace(/\*/g, 'test'));
  const [problems, setProblems] = useState({ from: '', to: '' });
  const test = useAction<{ matched: boolean; conditions: RuleCondition[] }>(
    `${rulesPath}/${rule.id}/test`,
    'POST',
    false,
    { successMessage: false },
  );
  const written = chosen === 'new';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (test.isPending) return;
    if (!written) return test.mutate({ email_id: chosen });
    const sentence = (problem: string | null) => (problem ? `${problem}.` : '');
    const found = {
      from: sentence(emailProblem(from.trim())),
      to: sentence(emailProblem(to.trim())),
    };
    setProblems(found);
    if (found.from || found.to) return;
    test.mutate({ raw: rawMessage(from, to), from: from.trim(), to: to.trim() });
  };
  const edit = (change: (value: string) => void) => (value: string) => {
    change(value);
    test.reset();
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Test rule"
        description={`Find out if the rule for ${recipientText(rule)} runs. Nothing is sent.`}
      />
      <DialogBody>
        <div className={styles.fields}>
          {emails.length > 0 && (
            <Field label="Email">
              <Select value={chosen} onValueChange={edit(setChosen)}>
                <SelectItem value="new">One I describe</SelectItem>
                {emails.map(({ id, subject, rcpt_to }) => (
                  <SelectItem key={id} value={id} hint={rcpt_to}>
                    {subject || '(No subject)'}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          {written && (
            <>
              <Field label="From" error={problems.from}>
                <Input
                  type="email"
                  autoComplete="off"
                  value={from}
                  onChange={(event) => edit(setFrom)(event.target.value)}
                />
              </Field>
              <Field label="To" error={problems.to}>
                <Input
                  type="email"
                  autoComplete="off"
                  value={to}
                  onChange={(event) => edit(setTo)(event.target.value)}
                />
              </Field>
            </>
          )}
          {test.data && (
            <div className={styles.fields}>
              <Banner
                tone={test.data.matched ? 'sage' : 'amber'}
                title={test.data.matched ? 'The rule runs' : 'The rule does not run'}
              />
              <ul aria-label="Conditions" className={styles.checks}>
                {test.data.conditions.map((condition) => (
                  <li key={condition.condition} data-tone={condition.matched ? 'sage' : 'red'}>
                    {condition.matched ? (
                      <CircleCheck size={16} aria-hidden="true" />
                    ) : (
                      <CircleX size={16} aria-hidden="true" />
                    )}
                    {conditionText(condition)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ProblemBanner title="The rule was not tested" error={test.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Close</Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={test.isPending}>
          Test
        </Button>
      </DialogFooter>
    </form>
  );
}
