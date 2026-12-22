export const readOnlyWords = (what: string, writable: boolean) =>
  writable
    ? `Edit ${what} in Development. Publish changes brings them to Production.`
    : `You can look at ${what} but not change them. Changing them needs the editor, admin or owner role.`;
