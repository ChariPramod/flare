# Dashboard design system

The dashboard is built from one set of components in `apps/web/components/ds`. Run the dashboard and open `/design-system` to see each component in every state, in both themes, with its real motion. The gallery needs no sign-in and holds only sample data.

## Where things live

| Part                                                      | Where                                                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------------- |
| Colour, type, spacing, radius, shadow and motion tokens   | `apps/web/app/globals.css`                                              |
| Components, each with a CSS module beside it              | `apps/web/components/ds`                                                |
| Charts                                                    | `apps/web/components/ds/chart`                                          |
| Springs, sliding highlights and reduced-motion helpers    | `apps/web/components/ds/motion.tsx`                                     |
| The side panel, its sections and its live numbers         | `apps/web/components/side-panel`                                        |
| Gallery pages                                             | `apps/web/app/design-system/sections`                                   |
| Signed-in pages, which share one shell across navigations | `apps/web/app/(workspace)` and `apps/web/components/workspace-page.tsx` |

Radix provides focus handling and keyboard behaviour for dialogs, menus, selects, tabs and tooltips. The look and the motion are Flare's own.

## Rules for a page

- Start with `PageBody` and `PageHeader`. A page has one primary action; the others are secondary or in the menu.
- Use tokens, never a hex value or a pixel shadow. Both themes come from the same names, and dark is designed, not derived.
- Colour carries a meaning: sage is good, amber needs a look, red is a failure or a deletion, blue is in progress. A coloured mark always has a word next to it.
- Numbers, ids, dates in tables and code use the mono face with tabular figures.
- Every list has five states: loading, empty with the next step, nothing found with a way to clear the search, failed with a retry, and a failed refresh that keeps the old rows.
- Search, filters and the page live in the address, so a reload, Back and a shared link show the same list. Lists that can grow without limit search and page on the server: `CursorList` for cursor pages, `ServerTable` for numbered pages.
- Forms that take a password or a code use `method="post"`, so a submit before the scripts load cannot put them in the address.
- An error replaces the help text in the same place. A loading button keeps its width. Nothing on the page moves because a state changed.

## Motion

Motion shows where something came from or that something happened. Durations are 100 to 300 ms, exits are shorter than entrances, and nothing bounces. What is done from the keyboard, or many times a day, does not animate. Animate `transform` and `opacity`; the side panel's width and an accordion's height are the exceptions. `prefers-reduced-motion` keeps short fades and removes the rest.

## Changing a component

Change it in `components/ds`, look at it in the gallery in both themes, at phone width and with reduced motion, then run the browser tests. `tests/e2e/editorial-design.spec.ts` checks contrast, overflow and fonts on every page. Add a component only when two pages need it.
