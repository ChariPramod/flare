'use client';

import { Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '../../../components/ds/button';
import { DatePicker, TimeSelect } from '../../../components/ds/date-picker';
import { FormErrorSummary } from '../../../components/ds/form-error-summary';
import { Select, SelectItem } from '../../../components/ds/select';
import { TagInput } from '../../../components/ds/tag-input';
import { emailProblem } from '../../../components/ds/tags';
import { Field, Input } from '../../../components/ds/text-field';
import styles from './inputs.module.css';

export function TestEmailForm({ today }: { today: string }) {
  const [recipients, setRecipients] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [sender, setSender] = useState('');
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState('09:00');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');

  const wrong = recipients.filter((recipient) => emailProblem(recipient)).length;
  const problems: Record<string, string | false> = {
    recipients: !recipients.length
      ? 'Add at least one recipient'
      : wrong > 0 &&
        (wrong === 1 ? 'One address is not valid' : `${wrong} addresses are not valid`),
    subject: !subject.trim()
      ? 'Write a subject'
      : subject.length > 60 && 'Shorten the subject to 60 characters',
    sender: !sender && 'Choose a sender',
    day: !day && 'Pick a day',
  };
  const errors = Object.entries(problems).flatMap(([id, message]) =>
    message ? [{ id: `test-${id}`, message }] : [],
  );
  const shown = (name: string) => attempt > 0 && problems[name];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSent('');
    if (errors.length) return setAttempt(attempt + 1);
    setSending(true);
    setTimeout(() => {
      setSending(false);
      setAttempt(0);
      setSent(
        `Test set for ${recipients.length === 1 ? '1 person' : `${recipients.length} people`}`,
      );
    }, 1200);
  };

  return (
    <form noValidate className={styles.form} onSubmit={submit}>
      <FormErrorSummary errors={attempt ? errors : []} attempt={attempt} />
      <div className={styles.fields}>
        <Field
          id="test-recipients"
          label="Recipients"
          help="Press Enter or a comma after each address."
          error={shown('recipients')}
        >
          <TagInput values={recipients} onValuesChange={setRecipients} max={5} label="Recipients" />
        </Field>
        <Field
          id="test-subject"
          label="Subject"
          help="Recipients see [Test] in front of it."
          error={shown('subject')}
          count={{ value: subject.length, max: 60 }}
        >
          <Input
            value={subject}
            placeholder="October product update"
            onChange={(event) => setSubject(event.target.value)}
          />
        </Field>
        <Field
          id="test-sender"
          label="Sender"
          help="Only verified domains can send."
          error={shown('sender')}
        >
          <Select value={sender} onValueChange={setSender} placeholder="Choose a sender">
            <SelectItem value="hello">hello@mail.northwind.example</SelectItem>
            <SelectItem value="news">news@mail.northwind.example</SelectItem>
          </Select>
        </Field>
        <Field id="test-day" label="Send on" help="Your time, UTC+00:00." error={shown('day')}>
          <div className={styles.when}>
            <DatePicker
              value={day}
              onValueChange={setDay}
              min={today}
              today={today}
              label="Send on"
            />
            <TimeSelect id="test-time" invalid={false} value={time} onValueChange={setTime} />
          </div>
        </Field>
        <div className={styles.actions}>
          <span role="status" className={styles.sent}>
            {sent}
          </span>
          <Button
            type="submit"
            variant="primary"
            loading={sending}
            leading={<Send size={16} aria-hidden="true" />}
          >
            Send test
          </Button>
        </div>
      </div>
    </form>
  );
}
