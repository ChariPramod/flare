'use client';
import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  X,
  LoaderCircle,
  ArrowUpDown,
  CircleAlert,
  Inbox,
  Search,
  SearchX,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Check,
  Copy,
} from 'lucide-react';
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  useReactTable,
} from '@tanstack/react-table';
import type { ColumnDef } from '@tanstack/react-table';
import { Children, cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react';
import styles from './ui-table.module.css';

const tablePageSizes = [10, 25, 50, 100];
export function Button({
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`button ${className}`} {...props}>
      {children}
    </button>
  );
}
export function Badge({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <span className={`badge ${tone || String(children).toLowerCase()}`}>{children}</span>;
}
export function ErrorBox({ error }: { error: unknown }) {
  return error ? (
    <div className={`error-box ${styles.error}`} role="alert">
      <CircleAlert size={18} aria-hidden="true" />
      <span>{error instanceof Error ? error.message : String(error)}</span>
    </div>
  ) : null;
}
export function Loading() {
  return (
    <div className="empty" role="status" aria-live="polite">
      <LoaderCircle className="spin" size={20} aria-hidden="true" />
      <div className="skeleton-lines" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <p>Loading…</p>
    </div>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-mark">
        <Inbox size={20} aria-hidden="true" />
      </span>
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}
export function EngineMissing() {
  return (
    <section className="panel">
      <Empty title="The Rust email engine is not running">
        This page reads from Flare’s Rust email engine, which this deployment does not run. Start
        it, then reload the page. Everything else in the dashboard keeps working without it.
      </Empty>
    </section>
  );
}
export function WithCode({ text }: { text: string }) {
  return text.split('`').map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));
}
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'ready' | 'copied' | 'failed'>('ready');
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        onClick={() => {
          void navigator.clipboard.writeText(value).then(
            () => {
              setState('copied');
              setTimeout(() => setState('ready'), 2000);
            },
            () => setState('failed'),
          );
        }}
      >
        {state === 'copied' ? <Check size={16} /> : <Copy size={16} />}
      </button>
      {state === 'failed' && (
        <small className="danger" role="alert">
          Copying is blocked here. Select the text and copy it.
        </small>
      )}
    </>
  );
}
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="actions">{actions}</div>
    </div>
  );
}
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide = false,
  onCloseAutoFocus,
  pending = false,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  pending?: boolean;
}) {
  const descriptionId = useId();
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!pending) onOpenChange(value);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className={`dialog ${styles.dialogLayout} ${wide ? 'wide' : ''}`}
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={(event) => {
            if (pending) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (pending) event.preventDefault();
          }}
          aria-busy={pending || undefined}
          aria-describedby={description ? descriptionId : undefined}
        >
          <div className={`dialog-header ${styles.dialogHeader}`}>
            <div>
              <Dialog.Title>{title}</Dialog.Title>
              {description && (
                <Dialog.Description id={descriptionId}>{description}</Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <button className="icon-button" aria-label="Close" disabled={pending}>
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>
          <div className={styles.dialogBody}>{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Field({
  label,
  children,
  hint,
  error,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  error?: string;
}) {
  const generatedId = useId();
  const controls = Children.toArray(children);
  const control = controls.find(
    (child) =>
      isValidElement(child) && ['input', 'select', 'textarea'].includes(String(child.type)),
  );
  const existing = isValidElement<{ id?: string }>(control) ? control.props.id : undefined;
  const id = existing ?? generatedId;
  let linked = false;
  const content = Children.map(children, (child) => {
    if (
      linked ||
      !isValidElement<{ id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }>(
        child,
      ) ||
      !['input', 'select', 'textarea'].includes(String(child.type))
    )
      return child;
    linked = true;
    const describedBy = [
      child.props['aria-describedby'],
      hint ? `${id}-hint` : '',
      error ? `${id}-error` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return cloneElement(child, {
      id,
      'aria-describedby': describedBy || undefined,
      'aria-invalid': error ? true : child.props['aria-invalid'],
    });
  });
  if (!control)
    return (
      <div
        className="field"
        role="group"
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
      >
        <span id={`${id}-label`} className="field-label">
          {label}
        </span>
        {children}
        {hint && <small id={`${id}-hint`}>{hint}</small>}
        {error && (
          <small className="danger" role="alert">
            {error}
          </small>
        )}
      </div>
    );
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {content}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
      {error && (
        <small className="danger" id={`${id}-error`} role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
export function DataTable<T>({
  data,
  columns,
  searchPlaceholder = 'Search…',
  paginate = true,
  urlStateKey = '',
  label,
  loading,
  refreshing = false,
  error,
  onRetry,
  onRefresh,
  searchMode = 'local',
  searchValue = '',
  onSearchChange,
}: {
  data: T[];
  columns: ColumnDef<T>[];
  searchPlaceholder?: string;
  paginate?: boolean;
  /** Independent search/page state for screens with more than one table. */
  urlStateKey?: string;
  label?: string;
  /** Keep persisted page state while an asynchronous data set is loading. */
  loading?: boolean;
  refreshing?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onRefresh?: () => void;
  searchMode?: 'local' | 'external' | 'none';
  searchValue?: string;
  onSearchChange?: (value: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 });
  const hasLoadedData = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const filterKey = urlStateKey ? `${urlStateKey}_q` : 'q';
  const pageKey = urlStateKey ? `${urlStateKey}_page` : 'page';
  const pageSizeKey = urlStateKey ? `${urlStateKey}_page_size` : 'page_size';
  useEffect(() => {
    if (!paginate) return;
    const read = () => {
      const params = new URLSearchParams(location.search);
      if (searchMode === 'local') setFilter(params.get(filterKey) ?? '');
      const page = Number(params.get(pageKey) ?? 1);
      const pageSize = Number(params.get(pageSizeKey) ?? 25);
      setPagination({
        pageIndex: Number.isSafeInteger(page) && page > 0 ? page - 1 : 0,
        pageSize: tablePageSizes.includes(pageSize) ? pageSize : 25,
      });
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [paginate, filterKey, pageKey, pageSizeKey, searchMode]);
  const syncUrl = (q: string, page: number, push = false, pageSize = pagination.pageSize) => {
    if (!paginate) return;
    const url = new URL(location.href);
    if (searchMode === 'local') {
      if (q) url.searchParams.set(filterKey, q);
      else url.searchParams.delete(filterKey);
    }
    if (page > 0) url.searchParams.set(pageKey, String(page + 1));
    else url.searchParams.delete(pageKey);
    if (pageSize !== 25) url.searchParams.set(pageSizeKey, String(pageSize));
    else url.searchParams.delete(pageSizeKey);
    if (push) history.pushState(null, '', url);
    else history.replaceState(null, '', url);
  };
  const table = useReactTable({
    data,
    columns,
    state: { globalFilter: filter, pagination },
    onPaginationChange: setPagination,
    onGlobalFilterChange: setFilter,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    manualFiltering: searchMode !== 'local',
    getPaginationRowModel: paginate ? getPaginationRowModel() : undefined,
    autoResetPageIndex: false,
  });
  const filteredCount = table.getFilteredRowModel().rows.length;
  const firstResult = filteredCount
    ? paginate
      ? pagination.pageIndex * pagination.pageSize + 1
      : 1
    : 0;
  const lastResult = paginate
    ? Math.min((pagination.pageIndex + 1) * pagination.pageSize, filteredCount)
    : filteredCount;
  const clearSearch = () => {
    if (searchMode === 'external') onSearchChange?.('');
    setFilter('');
    setPagination((current) => ({ ...current, pageIndex: 0 }));
    syncUrl('', 0);
    searchInput.current?.focus();
  };
  useEffect(() => {
    if (!paginate || loading || error) return;
    if (loading === false || data.length > 0) hasLoadedData.current = true;
    // A disappearing last page should reveal the remaining rows. Do not clamp
    // initial URL restoration against an empty, not-yet-loaded data set.
    const lastPage = Math.max(0, Math.ceil(filteredCount / pagination.pageSize) - 1);
    if (hasLoadedData.current && pagination.pageIndex > lastPage) {
      setPagination((current) => ({ ...current, pageIndex: lastPage }));
      const url = new URL(location.href);
      if (lastPage > 0) url.searchParams.set(pageKey, String(lastPage + 1));
      else url.searchParams.delete(pageKey);
      history.replaceState(null, '', url);
    }
  }, [
    paginate,
    loading,
    data.length,
    filteredCount,
    pagination.pageIndex,
    pagination.pageSize,
    pageKey,
    error,
  ]);
  const loadedRows = table.getCoreRowModel().rows;
  const numericColumns = new Set(
    table
      .getAllLeafColumns()
      .filter(({ id, accessorFn }) => {
        if (!accessorFn || id === 'status') return false;
        const sample = loadedRows.find((row) => row.getValue(id) != null);
        return typeof sample?.getValue(id) === 'number';
      })
      .map(({ id }) => id),
  );
  const numeric = (id: string) => (numericColumns.has(id) ? styles.numeric : undefined);
  const visibleFilter =
    searchMode === 'external' ? searchValue : searchMode === 'local' ? filter : '';
  return (
    <div className="table-panel" aria-busy={loading || refreshing || undefined}>
      <div className={`table-toolbar ${styles.toolbar}`}>
        {searchMode !== 'none' && (
          <div className={`search-field ${styles.search}`}>
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchInput}
              aria-label={searchPlaceholder}
              placeholder={searchPlaceholder}
              value={visibleFilter}
              disabled={loading && searchMode !== 'external'}
              onChange={(e) => {
                if (searchMode === 'external') {
                  onSearchChange?.(e.target.value);
                  setPagination((current) => ({ ...current, pageIndex: 0 }));
                  return;
                }
                setFilter(e.target.value);
                setPagination({ ...pagination, pageIndex: 0 });
                syncUrl(e.target.value, 0);
              }}
            />
            {visibleFilter && (
              <button
                type="button"
                className={styles.clear}
                onClick={clearSearch}
                aria-label="Clear search"
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <span
          className={`muted small ${styles.results}`}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {loading
            ? 'Loading results…'
            : error
              ? data.length
                ? 'Refresh failed · showing previously loaded results'
                : 'Results unavailable'
              : refreshing
                ? 'Refreshing results…'
                : filter
                  ? `${filteredCount} ${filteredCount === 1 ? 'match' : 'matches'} from ${data.length} loaded results`
                  : `${data.length} loaded ${data.length === 1 ? 'result' : 'results'}`}
          {!paginate && !loading && ' on this page'}
        </span>
        {onRefresh && (
          <Button
            type="button"
            className="compact"
            disabled={loading || refreshing}
            onClick={onRefresh}
            aria-label={`Refresh ${label ?? 'table'}`}
          >
            <RefreshCw size={16} aria-hidden="true" />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
        )}
      </div>
      {error ? (
        <div className={styles.errorState}>
          <ErrorBox error={error} />
          {onRetry && (
            <Button
              type="button"
              className="compact"
              onClick={onRetry}
              disabled={loading || refreshing}
            >
              Retry
            </Button>
          )}
        </div>
      ) : null}
      <div className="table-scroll">
        <table aria-label={label}>
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => (
                  <th
                    key={header.id}
                    scope="col"
                    className={numeric(header.column.id)}
                    aria-sort={
                      !header.column.getCanSort()
                        ? undefined
                        : header.column.getIsSorted() === 'asc'
                          ? 'ascending'
                          : header.column.getIsSorted() === 'desc'
                            ? 'descending'
                            : 'none'
                    }
                  >
                    {header.column.getCanSort() ? (
                      <button type="button" onClick={header.column.getToggleSortingHandler()}>
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        <ArrowUpDown size={14} aria-hidden="true" />
                      </button>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className={numeric(cell.column.id)}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loading && <Loading />}
      {!loading &&
        !error &&
        !table.getRowModel().rows.length &&
        (visibleFilter && (searchMode === 'external' || data.length > 0) ? (
          <div className={`empty ${styles.noResults}`}>
            <span className="empty-mark">
              <SearchX size={20} aria-hidden="true" />
            </span>
            <h3>No matching results</h3>
            <p>
              {searchMode === 'external'
                ? 'Try a different search, or clear it to see all results.'
                : 'Try a different search, or clear it to see all loaded items.'}
            </p>
            <Button type="button" className="compact" onClick={clearSearch}>
              Clear search and show all
            </Button>
          </div>
        ) : (
          <Empty title="Nothing here yet">Items will appear here once they have been added.</Empty>
        ))}
      {paginate && (
        <div className={`table-pagination ${styles.pagination}`}>
          <span className={`small muted ${styles.range}`} aria-live="polite" aria-atomic="true">
            {loading
              ? 'Loading page…'
              : `${firstResult}–${lastResult} of ${filteredCount} ${filter ? 'matching' : 'loaded'} results`}
          </span>
          <label className={styles.pageSize}>
            <span>Rows per page</span>
            <select
              value={pagination.pageSize}
              disabled={loading}
              onChange={(event) => {
                const pageSize = Number(event.target.value);
                setPagination({ pageIndex: 0, pageSize });
                syncUrl(filter, 0, true, pageSize);
              }}
            >
              {tablePageSizes.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
          <span className={`small muted ${styles.pageNumber}`}>
            {loading
              ? '…'
              : `Page ${pagination.pageIndex + 1} of ${Math.max(1, table.getPageCount())}`}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label="Previous"
            disabled={loading || !table.getCanPreviousPage()}
            onClick={() => {
              table.previousPage();
              syncUrl(filter, pagination.pageIndex - 1, true);
            }}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Next"
            disabled={loading || !table.getCanNextPage()}
            onClick={() => {
              table.nextPage();
              syncUrl(filter, pagination.pageIndex + 1, true);
            }}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

export function ConfirmButton({
  title,
  description,
  onConfirm,
  children,
  className = '',
  ...props
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  title: string;
  description: string;
  onConfirm: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  return (
    <>
      <Button
        {...props}
        className={className.replace(/\bdanger\b/, 'danger-soft')}
        type="button"
        onClick={() => setOpen(true)}
      >
        {children}
      </Button>
      <Modal
        open={open}
        onOpenChange={(value) => !busy && setOpen(value)}
        title={title}
        description={description}
        pending={busy}
      >
        <ErrorBox error={error} />
        <div className="dialog-actions">
          <Button type="button" disabled={busy} onClick={() => setOpen(false)}>
            Keep it
          </Button>
          <Button
            className="danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onConfirm()
                .then(() => setOpen(false), setError)
                .finally(() => setBusy(false));
            }}
          >
            {busy ? 'Working…' : 'Confirm'}
          </Button>
        </div>
      </Modal>
    </>
  );
}
