'use client';

import { Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '../../../components/ds/button';
import { DateTimeField } from '../../../components/ds/date-picker';
import { FormErrorSummary } from '../../../components/ds/form-error-summary';
import { Select, SelectItem } from '../../../components/ds/select';
import { StatusDot } from '../../../components/ds/status-dot';
import { Switch } from '../../../components/ds/switch';
import { TagInput } from '../../../components/ds/tag-input';
import { emailProblem } from '../../../components/ds/tags';
import { Field, Input } from '../../../components/ds/text-field';
import styles from './inputs.module.css';

export function TestEmailForm({ today }: { today: string }) {
  const [recipients, setRecipients] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [sender, setSender] = useState('');
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>('09:00');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');

  const wrong = recipients.filter((recipient) => emailProblem(recipient)).length;
  const problems: Record<string, string | false> = {
    sender: !sender && 'Choose a sender',
    recipients: !recipients.length
      ? 'Add at least one recipient'
      : wrong > 0 &&
        (wrong === 1 ? 'One address is not valid' : `${wrong} addresses are not valid`),
    subject: !subject.trim()
      ? 'Write a subject'
      : subject.length > 60 && 'Shorten the subject to 60 characters',
    day: !day ? 'Pick a day' : !time && 'Pick a time',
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

  const reset = () => {
    setRecipients([]);
    setSubject('');
    setSender('');
    setDay(null);
    setTime('09:00');
    setAttempt(0);
    setSent('');
  };

  return (
    <form noValidate aria-label="Send a test email" className={styles.form} onSubmit={submit}>
      <div className={styles.formHead}>
        <h3 className={styles.formTitle}>Send a test email</h3>
        <p className={styles.note}>See it in a real inbox before your readers do.</p>
      </div>
      <FormErrorSummary errors={attempt ? errors : []} attempt={attempt} />
      <div className={styles.fields}>
        <Field
          id="test-sender"
          label="From"
          help="Replies go to the same address."
          error={shown('sender')}
        >
          <Select value={sender} onValueChange={setSender} placeholder="Choose a sender">
            <SelectItem value="hello" icon={<StatusDot tone="sage" />}>
              hello@mail.northwind.example
            </SelectItem>
            <SelectItem value="news" icon={<StatusDot tone="sage" />}>
              news@mail.northwind.example
            </SelectItem>
          </Select>
        </Field>
        <Field
          id="test-recipients"
          label="To"
          help="Press Enter or a comma after each address."
          error={shown('recipients')}
        >
          <TagInput values={recipients} onValuesChange={setRecipients} max={5} label="To" />
        </Field>
        <Field
          id="test-subject"
          label="Subject"
          help="We put [Test] in front of it."
          error={shown('subject')}
          count={{ value: subject.length, max: 60 }}
        >
          <Input
            value={subject}
            placeholder="What is it about?"
            onChange={(event) => setSubject(event.target.value)}
          />
        </Field>
        <Field id="test-day" label="Send on" help="Your time zone, UTC+0." error={shown('day')}>
          <DateTimeField
            day={day}
            time={time}
            onDayChange={setDay}
            onTimeChange={setTime}
            min={today}
            today={today}
            label="Send on"
          />
        </Field>
        <div className={styles.sample}>
          <Switch
            defaultChecked
            label="Fill in sample details"
            description="Uses a made-up reader for names and links."
          />
        </div>
      </div>
      <div className={styles.actions}>
        <span role="status" className={styles.sent}>
          {sent}
        </span>
        <Button variant="ghost" onClick={reset}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={sending}
          leading={<Send size={16} aria-hidden="true" />}
        >
          Send test
        </Button>
      </div>
    </form>
  );
}
