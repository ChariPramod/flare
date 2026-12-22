import type { ComponentProps } from 'react';
import styles from './code-block.module.css';
import { CopyButton } from './copy-button';

export type CodeBlockProps = Omit<ComponentProps<'div'>, 'children'> & {
  code: string;
  language: string;
};

export function CodeBlock({ code, language, className = '', ...rest }: CodeBlockProps) {
  return (
    <div {...rest} data-slot="code-block" className={`${styles.block} ${className}`}>
      <div className={styles.head}>
        <span data-slot="code-block-language" className={styles.language}>
          {language}
        </span>
        <CopyButton value={code} label="Copy code" size="xs" />
      </div>
      <pre tabIndex={0} role="region" aria-label={`${language} code`} className={styles.pre}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
