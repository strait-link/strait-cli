# 0004: `strait move firebase`

24 Dec 2026 · wave 1224, lane CLI-MOVE (engine side: `POST /v1/imports/push` and its mover token)

## Problem
Google ends Firebase Dynamic Links on 11 January 2027. Links made in the console can be listed; links an app or server
made are mostly known only to the customer's own database. Reading that database needs the customer's Google sign-in,
which must never reach Strait: it opens far more than their links.

## Who it serves
The developer of an app with hundreds to tens of thousands of `page.link` links in Firestore or an export.

## Options
- **Do nothing.** They write their own script (one did: list documents, resolve each link, write it back) or lose the links.
- **Ask for a service account in the dashboard.** Rejected: the credential would be on our servers.
- **Use `firebase-admin`.** Rejected: a large dependency tree for four REST calls. The CLI has no dependencies.
- **A command on their machine (chosen).** Plain REST with the sign-in already there; only link rows go to Strait.
- **`strait move <file>` for other tools' exports.** Left out: the dashboard reads those files as they are.
- **Writing the new links back into their database.** Left out on purpose. `--map` gives the exact old-to-new list with
  the place each link was found; the customer changes their own data.

## Security
- The Google token is attached to `*.googleapis.com` calls only (or the local emulator the environment names). It is
  not printed, logged or saved. page.link requests carry no sign-in. A test asserts each of these.
- Firestore has no read-only OAuth scope, so the README asks for a viewer role; the code only calls `runQuery`,
  `runAggregationQuery` and `listCollectionIds` (a test asserts it).
- The mover token comes from the environment or a prompt, never a flag (shell history), goes over https only, is never
  followed through a redirect, and is cut out of error text. It is checked before any reading starts.
- The state file holds links (which can hold customer details): mode 0600, in a folder with its own `.gitignore`.
- Zip reading is bounded (256 MB opened) and writes nothing; database and server text is printed without control characters.

## Architecture
`src/move.mjs` (command, state, sending), `src/move-google.mjs` (sign-in, Firestore, Firebase and Hosting),
`src/move-read.mjs` (finding links, files, resolving, CSV). State is one append-only file of JSON lines: a crash loses at
most the line being written.
- Resolving reads Google's `?d=1` page, as the engine does. It is undocumented, so when it can't be read the plain
  redirect is used and counted separately in the summary.
- 5 requests a second is Google's documented limit for one address; a 429 stops every request for its `Retry-After`.
- A destination column is trusted only under Firebase's own column names. In any other table the link is resolved.
- A look through every collection reads 200 documents of each. Collections with links are then read in full; the
  others are named in the output, because a link further down would be missed.
- Links Google answers 404 for are left out until 11 January 2027, and sent without a destination after it.

## Cost
Customer: Firestore reads, stopped at 50,000 a run unless they allow more. Strait: one small request per 500 links.

## Rollback
Not published: close the PR. Published: `npm deprecate` 0.5.0 and release without the command; nothing else uses it.
