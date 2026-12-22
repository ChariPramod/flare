# Dashboard

The dashboard is a Next.js application in `apps/web`. This page explains how it works. What each page does is in the [website guide](website-and-backend-guide.md) and the [campaign console](campaign-console.md).

## Sign-in and sessions

The browser talks only to the dashboard's own address. A route on the dashboard's server passes each request on to the API with the session. The session is in a cookie that scripts cannot read; it is `Secure` when `WEB_ORIGIN` starts with `https`. A request that changes something must come from exactly `WEB_ORIGIN`. Passwords, API keys and session tokens are never kept in local storage.

`FLARE_API_URL` tells the dashboard where the API is. The browser never sees it.

People sign in with a password, with two-factor codes when they turned them on, or with OpenID Connect when it is configured. There is no public registration: people are invited. The API checks the role of a person for every request, whatever the page shows. Signing out ends the session on the server.

## Production is read-only

Workflows, templates, layouts, translations and automations are edited in Development and [published](publication.md) to Production. In Production the pages show them without the edit controls. Sending, contacts and subscribers work in both.

## The workflow editor

A workflow is an ordered list of steps. Each step has its settings, its content and an optional condition. Save before you test: **Test workflow** runs the saved version and sends real messages if the environment is live. **Activity** then shows each step, its result, and the reason if it was skipped or failed.

The code editor is served from the dashboard itself, so no other site is contacted.

## The in-app inbox of a subscriber

The page of a subscriber shows the inbox that the person sees in your product. The dashboard asks the API for a token and then reads `/inbox/*` directly from the API's public address, like your product does. `PUBLIC_API_URL` must therefore be an address that browsers can reach.

## Tables and unfinished work

Long lists, such as emails, contacts and logs, are searched and paged on the server. Smaller ones are loaded once and searched in the browser. Search and page are part of the address, so a link opens the same view.

Unfinished edits stay in the open tab, also while you visit another page. Reloading the tab loses them; the browser warns first. When a page cannot load something it says so and offers **Retry**; a missing number is never shown as zero.

## Hosting

The dashboard runs from `Dockerfile.web` next to the server, or on [Vercel](../operations/staging/vercel.md). How to test it is in the [test guide](../development/testing.md#dashboard-and-repository), and its look in the [design system](../development/design-system.md).
