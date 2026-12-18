# 0008: Bridge protocol 2: request ids, two-way pairing, strict site matching

**Status:** Accepted (2026-12-16). Amends [0007](0007-native-messaging-bridge.md).

## Decision

**Messages** (`src/core/bridge/protocol.ts`, shared by app and extension).
Every sealed request has a random id; the answer repeats the id and the
operation. Both sides copy known fields one by one and drop the connection on
anything malformed. There is no fallback to protocol 1: each side says which
one needs an update, and protocol 1 pairings must be renewed. A request with a
known id but unreadable fields is answered `bad-request`. The extension sends page
origins, never paths.

**Pairing** runs inside the sealed channel. The extension commits to a nonce,
the app answers with its own, the extension reveals. Both derive the 6-digit
code from both keys, both nonces and the extension origin. The user confirms in
the app and in the extension popup; the app then pins the extension's key in the
vault, and the extension pins the app's key in its IndexedDB. A code works once,
for 60 seconds, and the app allows five attempts a minute over all connections.
Pairings belong to a key, so browsers that share an extension ID stay separate. A different app key stops the extension until the user accepts it.

**Secrets on demand.** `list-for-site` returns titles and user names.
`reveal-for-fill` and `totp` return one login, after the user picked it.
`copy-secret` copies inside the app, through its protected clipboard.

**Site matching** (`src/core/site/match.ts`) is used for every security
decision; `grouping.ts` is for display only. A login is offered on its own host
(a leading `www.` aside). On another subdomain of the same site, or on another
port, it needs a confirming click that names the saved address. A login saved
for https is never offered on http. What counts as one site comes from the
Public Suffix List through `tldts` (MIT), including its private section, so two
customers of one hosting service stay separate. 0003 turned such a list down for
a display feature and left this case open. Under an unknown suffix only the host
itself matches. The list is as fresh as the installed `tldts` version.

**Seeing is required.** The in-page menu acts only if the browser's visibility
tracking (IntersectionObserver v2) reports it fully visible and still for half a
second before the click and right after it. Browsers without that tracking,
Firefox among them, fill from the toolbar popup and don't offer to save logins yet.

**Passkeys** are off. When on, answers never claim user verification, and the RP
ID must be the page's host or a parent domain of the same site.

## Consequences

- The snapshot push from the web build and `externally_connectable` are gone.
- A login saved for `login.example.com` is not offered on `example.com`.
- JavaScript in a page can't prove what a user perceived; the visibility check
  lowers the risk of tricked clicks and does not remove it.
