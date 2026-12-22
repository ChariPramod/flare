'use client';
import { Download, ScrollText } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { saveFile } from '../../../lib/download';
import { Button } from '../../ds/button';
import { CopyButton } from '../../ds/copy-button';
import { SectionCard } from '../../ds/page-layout';
import { JsonEditor } from '../../json-editor';
import { StatusCode } from '../../operations/log-parts';
import styles from './console.module.css';
import type { Answer } from './send';

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : `${(bytes / 1024).toLocaleString('en', { maximumFractionDigits: 1 })} KB`;
const lines = (text: string) => text.split('\n').length;

export function AnswerCard({ answer }: { answer: Answer }) {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    place.current?.scrollIntoView({ block: 'nearest' });
  }, [answer]);
  const json = /json/.test(answer.type);
  return (
    <div ref={place}>
      <SectionCard
        role="region"
        aria-label="Answer"
        title="Answer"
        action={
          answer.logId && (
            <Button
              size="sm"
              variant="outline"
              href={`/logs/${answer.logId}`}
              leading={<ScrollText size={16} aria-hidden="true" />}
            >
              Open the log
            </Button>
          )
        }
      >
        <div className={styles.block}>
          <div className={styles.facts} role="status">
            <StatusCode status={answer.status} />
            <span>{answer.milliseconds} ms</span>
            <span>{size(answer.bytes)}</span>
          </div>
          <dl className={styles.headers}>
            {answer.headers.map(([name, value]) => (
              <div key={name} style={{ display: 'contents' }}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {answer.text ? (
            <>
              <div className={styles.heading}>
                <h4>Body</h4>
                <CopyButton value={answer.text} label="Copy the body" labelled size="sm" />
              </div>
              <JsonEditor
                readOnly
                language={json ? 'json' : /html/.test(answer.type) ? 'html' : 'plaintext'}
                height={Math.min(520, Math.max(120, lines(answer.text) * 19 + 24))}
                value={answer.text}
                onChange={() => undefined}
              />
            </>
          ) : answer.file ? (
            <Button
              variant="outline"
              leading={<Download size={16} aria-hidden="true" />}
              onClick={() => saveFile('answer', answer.file!)}
            >
              Download the file ({answer.type})
            </Button>
          ) : (
            <p className={styles.empty}>The answer has no body.</p>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
