'use client';

import { ArrowDown, ChevronRight, ChevronsUpDown } from 'lucide-react';
import Link from 'next/link';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { BulkBar } from './bulk-bar';
import { Button } from './button';
import { Checkbox } from './checkbox';
import styles from './data-table.module.css';
import { useDelayed } from './delayed';
import './input-modality';
import { formatNumber } from './motion';
import { Skeleton } from './skeleton';
import {
  isSelected,
  nextSort,
  noSelection,
  pageState,
  selectedCount,
  togglePage,
  toggleRow,
  type SortDirection,
  type TableSelection,
  type TableSort,
} from './table-logic';

export type { TableSelection, TableSort } from './table-logic';

export type TableColumn<Row> = {
  id: string;
  header: string;
  cell: (row: Row) => ReactNode;
  width?: number;
  kind?: 'text' | 'number' | 'pill' | 'actions';
  sortable?: boolean;
  firstSort?: SortDirection;
};
export type TableDensity = 'comfortable' | 'compact';

export type DataTableProps<Row> = {
  label: string;
  columns: TableColumn<Row>[];
  rows: Row[];
  rowId: (row: Row) => string;
  rowName?: (row: Row) => string;
  rowHref?: (row: Row) => string;
  onRowOpen?: (row: Row) => void;
  total?: number;
  noun?: string;
  lines?: 1 | 2;
  density?: TableDensity;
  loading?: boolean;
  refreshing?: boolean;
  skeletonRows?: number;
  empty?: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;
  sort?: TableSort | null;
  onSortChange?: (sort: TableSort) => void;
  selection?: TableSelection;
  onSelectionChange?: (selection: TableSelection) => void;
  bulkActions?: ReactNode;
  arrived?: ReadonlySet<string>;
  className?: string;
};

const usualWidth = { text: 160, number: 104, pill: 132, actions: 80 };
const barWidths = ['76%', '58%', '88%', '64%', '80%', '52%', '70%', '60%'];
const controls =
  'a, button, input, select, textarea, label, [role="checkbox"], [role="menuitem"], [role="dialog"], [role="menu"]';

function SortHeader({
  column,
  sort,
  onSort,
}: {
  column: { header: string; kind?: string };
  sort?: SortDirection;
  onSort: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="table-sort"
      data-sort={sort}
      className={styles.sort}
      onClick={onSort}
    >
      <span className={styles.sortLabel}>{column.header}</span>
      <span className={styles.arrows} aria-hidden="true">
        <ArrowDown size={14} className={styles.arrow} />
        <ChevronsUpDown size={14} className={styles.hint} />
      </span>
    </button>
  );
}

function useSideScroll(present: boolean) {
  const frame = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const element = scroller.current;
    if (!present || !element) return;
    const read = () => {
      const room = element.scrollWidth - element.clientWidth;
      frame.current?.toggleAttribute('data-before', element.scrollLeft > 0);
      frame.current?.toggleAttribute('data-after', room - element.scrollLeft > 1);
      setScrolls(room > 1);
    };
    const sizes = new ResizeObserver(read);
    sizes.observe(element);
    sizes.observe(element.firstElementChild!);
    element.addEventListener('scroll', read, { passive: true });
    return () => {
      sizes.disconnect();
      element.removeEventListener('scroll', read);
    };
  }, [present]);
  return { frame, scroller, scrolls };
}

export function DataTable<Row>({
  label,
  columns,
  rows,
  rowId,
  rowName = rowId,
  rowHref,
  onRowOpen,
  total = rows.length,
  noun = 'rows',
  lines = 1,
  density = 'comfortable',
  loading = false,
  refreshing = false,
  skeletonRows = 8,
  empty,
  toolbar,
  footer,
  sort,
  onSortChange,
  selection,
  onSelectionChange,
  bulkActions,
  arrived,
  className = '',
}: DataTableProps<Row>) {
  const root = useRef<HTMLDivElement>(null);
  const skeleton = useDelayed(loading);
  const travelling = useDelayed(refreshing);
  const [news, setNews] = useState('');
  const waiting = loading || skeleton;
  const ids = rows.map(rowId);
  const chosen = selection ?? noSelection;
  const count = waiting ? 0 : selectedCount(chosen, total);
  const page = pageState(chosen, ids);
  const selects = selection !== undefined;
  const opens = Boolean(rowHref ?? onRowOpen);
  const chevron = opens && !columns.some(({ kind }) => kind === 'actions');
  const isEmpty = !waiting && !rows.length;
  const { frame, scroller, scrolls } = useSideScroll(!isEmpty);
  const others = columns
    .slice(1)
    .reduce((sum, { width, kind = 'text' }) => sum + (width ?? usualWidth[kind]), chevron ? 40 : 0);

  const select = (next: TableSelection) => {
    onSelectionChange?.(next);
    const amount = selectedCount(next, total);
    setNews(amount ? `${formatNumber(amount)} selected` : 'Nothing selected');
  };
  const clear = () => {
    select(noSelection);
    root.current?.querySelector<HTMLElement>('[data-select-page]')?.focus();
  };
  const sortBy = ({ id, header, kind, firstSort }: TableColumn<Row>) => {
    const next = nextSort(sort, id, firstSort ?? (kind === 'number' ? 'descending' : 'ascending'));
    onSortChange?.(next);
    setNews(`Sorted by ${header}, ${next.direction}`);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !count) return;
    if (!root.current?.contains(event.target as Node)) return;
    event.preventDefault();
    clear();
  };
  const openRow = (event: MouseEvent<HTMLTableRowElement>) => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || target.closest(controls)) return;
    if (target.closest('[data-select-cell]') || getSelection()?.toString()) return;
    const { metaKey, ctrlKey, shiftKey } = event;
    event.currentTarget.querySelector('[data-row-open]')?.dispatchEvent(
      new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        metaKey,
        ctrlKey,
        shiftKey,
      }),
    );
  };
  const opener = (row: Row, content: ReactNode) => {
    if (rowHref) {
      return (
        <Link href={rowHref(row)} data-row-open="" className={styles.open}>
          {content}
        </Link>
      );
    }
    if (!onRowOpen) return content;
    return (
      <button
        type="button"
        data-row-open=""
        className={styles.open}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          onRowOpen(row);
        }}
      >
        {content}
      </button>
    );
  };

  return (
    <div
      ref={root}
      data-slot="data-table"
      data-lines={lines}
      data-density={density}
      data-selects={selects || undefined}
      className={`${styles.root} ${className}`}
      onKeyDown={onKeyDown}
    >
      <div className={styles.tray}>
        {toolbar && (
          <div data-slot="table-toolbar-slot" className={styles.toolbar}>
            {toolbar}
          </div>
        )}
        <div className={styles.card} aria-busy={waiting || refreshing || undefined}>
          {isEmpty ? (
            <div data-slot="table-empty" className={styles.empty}>
              {empty}
            </div>
          ) : (
            <>
              {selects && (
                <div
                  data-slot="table-page-line"
                  data-state={!waiting && page === true && total > rows.length ? 'open' : 'closed'}
                  inert={waiting || page !== true || total <= rows.length}
                  className={styles.pageLine}
                >
                  <div>
                    <p>
                      {chosen.all
                        ? `All ${formatNumber(total)} ${noun} are selected.`
                        : `All ${formatNumber(rows.length)} on this page are selected.`}
                      <Button
                        variant="ghost"
                        size="xs"
                        className={styles.pageAction}
                        onClick={() =>
                          chosen.all ? clear() : select({ ids: new Set(ids), all: true })
                        }
                      >
                        {chosen.all ? 'Clear the selection' : `Select all ${formatNumber(total)}`}
                      </Button>
                    </p>
                  </div>
                </div>
              )}
              <div ref={frame} className={styles.frame}>
                <div
                  ref={scroller}
                  className={styles.scroller}
                  {...(scrolls && {
                    tabIndex: 0,
                    role: 'region',
                    'aria-label': `${label}, scrolls`,
                  })}
                >
                  <table
                    aria-label={label}
                    className={styles.table}
                    style={{ '--others': `${others}px` } as CSSProperties}
                  >
                    <colgroup>
                      {selects && <col className={styles.checkColumn} />}
                      {columns.map(({ id, width, kind = 'text' }, index) => (
                        <col
                          key={id}
                          style={index ? { width: width ?? usualWidth[kind] } : undefined}
                        />
                      ))}
                      {chevron && <col className={styles.chevronColumn} />}
                    </colgroup>
                    <thead>
                      <tr>
                        {selects && (
                          <th scope="col" className={`${styles.cell} ${styles.check}`}>
                            <Checkbox
                              data-select-page=""
                              aria-label="Select every row on this page"
                              checked={waiting ? false : page}
                              disabled={waiting}
                              onCheckedChange={() => select(togglePage(chosen, ids))}
                            />
                          </th>
                        )}
                        {columns.map((column, index) => {
                          const direction = sort?.column === column.id ? sort.direction : undefined;
                          return (
                            <th
                              key={column.id}
                              scope="col"
                              data-kind={column.kind ?? 'text'}
                              data-first={!index || undefined}
                              aria-sort={column.sortable ? (direction ?? 'none') : undefined}
                              className={styles.cell}
                            >
                              {column.sortable ? (
                                <SortHeader
                                  column={column}
                                  sort={direction}
                                  onSort={() => sortBy(column)}
                                />
                              ) : (
                                <span
                                  className={
                                    column.kind === 'actions' ? 'visually-hidden' : styles.heading
                                  }
                                >
                                  {column.header}
                                </span>
                              )}
                            </th>
                          );
                        })}
                        {chevron && <td className={styles.cell} />}
                      </tr>
                    </thead>
                    {waiting ? (
                      <tbody
                        aria-hidden="true"
                        data-slot="table-skeleton"
                        data-shown={skeleton || undefined}
                      >
                        {Array.from({ length: skeletonRows }, (_, index) => (
                          <tr
                            key={index}
                            className={styles.row}
                            style={
                              {
                                '--fade': 1 - (index / skeletonRows) * 0.8,
                              } as CSSProperties
                            }
                          >
                            {selects && (
                              <td className={`${styles.cell} ${styles.check}`}>
                                <Skeleton width={16} height={16} className={styles.box} />
                              </td>
                            )}
                            {columns.map(({ id, kind = 'text' }, place) => (
                              <td
                                key={id}
                                data-kind={kind}
                                data-first={!place || undefined}
                                className={styles.cell}
                              >
                                <span className={styles.shape}>
                                  {kind === 'pill' ? (
                                    <Skeleton shape="pill" width={76} height={22} />
                                  ) : (
                                    kind !== 'actions' && (
                                      <Skeleton
                                        shape="text"
                                        width={barWidths[(index + place * 3) % barWidths.length]}
                                      />
                                    )
                                  )}
                                  {!place && lines === 2 && (
                                    <Skeleton
                                      shape="text"
                                      width={barWidths[(index + 5) % barWidths.length]}
                                      height={8}
                                    />
                                  )}
                                </span>
                              </td>
                            ))}
                            {chevron && <td className={styles.cell} />}
                          </tr>
                        ))}
                      </tbody>
                    ) : (
                      <tbody>
                        {rows.map((row, index) => {
                          const id = ids[index]!;
                          const ticked = selects && isSelected(chosen, id);
                          return (
                            <tr
                              key={id}
                              data-slot="table-row"
                              data-selected={ticked || undefined}
                              data-opens={opens || undefined}
                              data-live={arrived?.has(id) ? 'arrived' : undefined}
                              className={styles.row}
                              onClick={opens ? openRow : undefined}
                            >
                              {selects && (
                                <td
                                  data-select-cell=""
                                  className={`${styles.cell} ${styles.check}`}
                                >
                                  <Checkbox
                                    aria-label={`Select ${rowName(row)}`}
                                    checked={ticked}
                                    onCheckedChange={() => select(toggleRow(chosen, id, ids))}
                                  />
                                </td>
                              )}
                              {columns.map((column, place) => {
                                const Cell = place ? 'td' : 'th';
                                return (
                                  <Cell
                                    key={column.id}
                                    scope={place ? undefined : 'row'}
                                    data-kind={column.kind ?? 'text'}
                                    data-first={!place || undefined}
                                    className={styles.cell}
                                  >
                                    {place ? column.cell(row) : opener(row, column.cell(row))}
                                  </Cell>
                                );
                              })}
                              {chevron && (
                                <td className={`${styles.cell} ${styles.chevron}`}>
                                  <ChevronRight size={16} aria-hidden="true" />
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    )}
                  </table>
                </div>
                {travelling && !waiting && (
                  <span data-slot="table-refresh" className={styles.refresh} aria-hidden="true" />
                )}
              </div>
            </>
          )}
        </div>
        {footer && (
          <div data-slot="table-footer" className={styles.footer}>
            {footer}
          </div>
        )}
      </div>
      {selects && bulkActions && (
        <div className={styles.dock}>
          <BulkBar count={count} onClear={clear}>
            {bulkActions}
          </BulkBar>
        </div>
      )}
      <span role="status" className="visually-hidden">
        {skeleton ? `Loading ${label}` : news}
      </span>
    </div>
  );
}

export function TableTitle({
  title,
  detail,
  leading,
  badge,
}: {
  title: ReactNode;
  detail?: ReactNode;
  leading?: ReactNode;
  badge?: ReactNode;
}) {
  return (
    <span data-slot="table-title" className={styles.title}>
      {leading}
      <span className={styles.words}>
        <span className={styles.name}>
          <span className={styles.cut}>{title}</span>
          {badge}
        </span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
    </span>
  );
}

export function TableNumber({
  value,
  decimals = 0,
  unit = '',
}: {
  value: number | null;
  decimals?: number;
  unit?: string;
}) {
  if (value === null) {
    return (
      <span className={styles.quiet}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">None yet</span>
      </span>
    );
  }
  return (
    <span className={value ? undefined : styles.quiet}>
      {formatNumber(value, decimals)}
      {unit}
    </span>
  );
}

export function RowActions({ quick, children }: { quick?: ReactNode; children: ReactNode }) {
  return (
    <span data-slot="row-actions" className={styles.actions}>
      {quick && <span className={styles.quick}>{quick}</span>}
      {children}
    </span>
  );
}
