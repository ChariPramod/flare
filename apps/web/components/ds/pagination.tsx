'use client';

import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, type ComponentProps, type KeyboardEvent } from 'react';
import { Button, IconButton } from './button';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from './menu';
import { formatNumber } from './motion';
import styles from './pagination.module.css';
import { pageCountOf, pageForKey, pageItems, pageRange } from './table-logic';

export type PaginationProps = Omit<ComponentProps<'nav'>, 'children'> & {
  page: number;
  total: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  pageSizes?: number[];
  onPageSizeChange?: (pageSize: number) => void;
  selected?: number;
  jump?: boolean;
};

export function Pagination({
  page,
  total,
  pageSize,
  onPageChange,
  pageSizes = [25, 50, 100],
  onPageSizeChange,
  selected = 0,
  jump = true,
  className = '',
  ...rest
}: PaginationProps) {
  const pages = useRef<HTMLDivElement>(null);
  const followFocus = useRef(false);
  const count = pageCountOf(total, pageSize);
  const [first, last] = pageRange(page, pageSize, total);
  useEffect(() => {
    if (!followFocus.current) return;
    followFocus.current = false;
    const current = pages.current?.querySelector<HTMLElement>('[aria-current]');
    if (current?.offsetParent) current.focus();
  }, [page]);
  const go = (next: number) => {
    if (next !== page) onPageChange(next);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = pageForKey(event.key, page, count);
    if (next === undefined || !jump || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    followFocus.current = Boolean((event.target as Element).closest('[data-page]'));
    go(next);
  };
  const step = (label: string, target: number, Icon: typeof ChevronLeft) => {
    const off = target < 1 || target > count;
    return (
      <IconButton
        label={label}
        size="sm"
        aria-disabled={off || undefined}
        data-static={off || undefined}
        className={styles.step}
        onClick={() => !off && go(target)}
      >
        <Icon size={16} aria-hidden="true" />
      </IconButton>
    );
  };
  return (
    <nav
      aria-label="Pages"
      {...rest}
      data-slot="pagination"
      className={`${styles.root} ${className}`}
    >
      <p data-slot="pagination-range" className={styles.range} aria-live="polite">
        {selected ? (
          `${formatNumber(selected)} of ${formatNumber(total)} selected`
        ) : (
          <>
            {formatNumber(first)}–{formatNumber(last)} of {formatNumber(total)}
          </>
        )}
      </p>
      {onPageSizeChange && !selected && (
        <Menu>
          <MenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${pageSize} rows on a page`}
              trailing={<ChevronDown size={14} aria-hidden="true" />}
              className={styles.size}
            >
              <span className={styles.number}>{pageSize}</span> a page
            </Button>
          </MenuTrigger>
          <MenuContent align="end" className={styles.sizes}>
            <MenuRadioGroup
              value={String(pageSize)}
              onValueChange={(value) => onPageSizeChange(Number(value))}
            >
              {pageSizes.map((size) => (
                <MenuRadioItem key={size} value={String(size)}>
                  {size} a page
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      )}
      <div ref={pages} className={styles.pages} onKeyDown={onKeyDown}>
        {step('Previous page', page - 1, ChevronLeft)}
        {jump && (
          <span className={styles.numbers}>
            {pageItems(page, count).map((item) =>
              typeof item === 'number' ? (
                <Button
                  key={item}
                  variant="ghost"
                  size="sm"
                  data-page={item}
                  aria-label={`Page ${item}`}
                  aria-current={item === page ? 'page' : undefined}
                  className={styles.page}
                  onClick={() => go(item)}
                >
                  {formatNumber(item)}
                </Button>
              ) : (
                <span key={item} aria-hidden="true" className={styles.gap}>
                  …
                </span>
              ),
            )}
          </span>
        )}
        <span className={styles.short} data-only={!jump || undefined} aria-hidden="true">
          {formatNumber(page)} / {formatNumber(count)}
        </span>
        {step('Next page', page + 1, ChevronRight)}
      </div>
    </nav>
  );
}
