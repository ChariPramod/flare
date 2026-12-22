export function focusFirstField(event: Event) {
  const field = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
    'input:not([type="hidden"]), textarea',
  );
  if (!field) return;
  event.preventDefault();
  field.focus();
}
