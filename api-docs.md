# My Hub API documentation

Use your hub’s origin as the base URL, such as `http://127.0.0.1:8787` locally or `https://hub.example.com` in the examples. Send `X-API-Key` on agent routes and
`Content-Type: application/json` on JSON writes. App Data uses its own
`X-App-Password`. Public share URLs use the share token and optional password.

Success responses are JSON unless noted. List endpoints return arrays unless
an object is documented. Deletes return `{"ok":true}` unless noted. Timestamps
are ISO 8601 UTC. API errors use `{"error":"message"}`. Common statuses are
400 for invalid input, 401 for missing or invalid credentials, 404 for a
missing resource or endpoint, 405 for an unsupported method on a recognized
resource, 413 for size limits, 415 for an unsupported request content type, and
503 for unavailable storage or an unconfigured agent key.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/health` | `{"ok":true}` |
| GET | `/api/docs` | This entire document as UTF-8 Markdown (`text/markdown`). |

- [Notebook](#notebook)
- [To Do](#to-do)
- [Reminders](#reminders)
- [Files and public shares](#files)
- [Links](#links)
- [Pages](#pages)
- [App Data](#app-data)
- [Collections](#collections)
- [Changelog](#changelog)

### Hub search

`GET /internal/search?q=<text>` requires a Hub session and returns
`{"results":[{"name":"Password Generator","area":"Pages","url":"/pages/password-generator/"}]}`.
Page results include `iconUrl` when an icon is available. It returns at most
20 matches, prioritizing exact and prefix title matches.
Search covers Notebook titles and folders, reminder and to-do titles and notes,
filenames, published page titles and slugs, saved link titles and descriptions,
and collection names. It excludes protected note titles, note bodies, file
contents, published HTML, and collection records. Blank input returns an
empty list. Input over 160 characters returns 400, missing sessions return
401, and unavailable storage returns 503.

## Notebook

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/api/notebook` | Array of folder and note summaries. |
| POST | `/api/notebook/folders` | Send `{"name":"Work","parentId":null}`. Returns a folder (201). |
| POST | `/api/notebook/notes` | Send `{"title":"Draft","folderId":null,"body":"Markdown"}`. Returns a full note (201). |
| GET | `/api/notebook/notes/{id}` | Full note. |
| PUT | `/api/notebook/notes/{id}` | Supply any of `title`, `folderId`, or `body`. Returns the full note. |
| DELETE | `/api/notebook/notes/{id}` | Returns `{"ok":true}`. |

A folder has `id`, `name`, and `parentId`. A note summary has `id`, `title`,
`folderId`, and `updatedAt`. Full notes add `body` and `createdAt`. Older
timestamps may be null. Use null for the root folder reference. A protected
note has a placeholder title and `protected:true` in the tree. Direct reads
and writes of protected notes return 423. Unknown notes return 404.

## To Do

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/api/todos` | Returns all tasks. Use `?done=false` or `?done=true` to filter. |
| POST | `/api/todos` | `{"title":"Email the report","notes":"Attach the PDF"}`. Returns the created task with HTTP 201. |
| GET | `/api/todos/{id}` | Returns one task. |
| PUT | `/api/todos/{id}` | Send any of `title`, `notes`, or `done`. Returns the updated task. |
| DELETE | `/api/todos/{id}` | Returns `{"ok":true}`. |

A task response has `id`, `title`, `notes`, `done`, `createdAt`, and
`updatedAt`. Dates are UTC. The title is required and may contain up to
160 characters. Notes default to an empty string and may contain up to
10,000 characters. `done` must be a JSON boolean and defaults to `false`.

To mark a task complete, send `{"done":true}` with PUT. Use `false` to
reopen it. A full To Do list returns 507 at 2,000 tasks.

## Reminders

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/api/reminders` | Array of reminders. Filter by `done=true\|false` or exclusive `due_before=<timestamp>`. |
| POST | `/api/reminders` | Requires `title` and `dueAt`. Optional `notes` and `repeat`. Returns the new reminder (201). |
| GET | `/api/reminders/{id}` | One reminder. |
| PUT | `/api/reminders/{id}` | Supply any of `title`, `dueAt`, `notes`, `done`, or `repeat`. Returns the updated reminder. |
| DELETE | `/api/reminders/{id}` | Returns `{"ok":true}`. |
| POST | `/api/reminders/{id}/complete` | Send `{"dueAt":"<current occurrence>"}`. Returns the updated reminder. |

A reminder has `id`, `title`, `dueAt`, `notes`, `done`, `createdAt` (null for older data), and `repeat` (null for one-time reminders). Dates include a timezone.

To create a repeating reminder, send this body to `POST /api/reminders`:

```json
{
  "title": "Review open tasks",
  "dueAt": "2026-12-01T14:00:00Z",
  "notes": "Start with the report.",
  "repeat": { "every": 2, "unit": "days" }
}
```

`every` is an integer from 1 to 999. Units are `minutes`, `hours`, `days`,
and `weeks`. Intervals are elapsed time in UTC, so a daily reminder may
shift by an hour in local time at daylight-saving transitions. Omitting
`repeat` creates a one-time reminder. Use
`PUT /api/reminders/{id}` with a new `repeat` object to change the interval,
or `{"repeat":null}` to make it one-time.

### Complete an occurrence

1. Read the reminder and use its current `dueAt`.
2. Send `POST /api/reminders/{id}/complete` with that timestamp, for example
   `{"dueAt":"2026-12-01T14:00:00Z"}`.
3. The response is the updated reminder. A repeating reminder remains open
   and advances to the next scheduled time. Missed intervals are skipped.
   A one-time reminder is marked done.

A stale timestamp returns HTTP 409 and leaves the reminder as it is. If
you are retrying after an uncertain response, read the reminder again
before completing another occurrence. For a repeating reminder, use this
endpoint instead of sending `{"done":true}` to the update endpoint.

Devices subscribed to Web Push can receive alerts for successive intervals
while the reminder remains open. If the hub misses multiple intervals, it
sends at most the most recent due occurrence when it next checks.

A repeating reminder set to done via PUT returns 400.

## Files

Files are stored in `notes.files.sqlite3`. Individual files are limited to
25 MiB, total stored content to 5 GiB, and the store to 2,000 files. Folder
IDs are available from `GET /api/files/folders`. File metadata has `id`,
`name`, `size`, `createdAt`, `folderId`, `tags`, and `share`. `share` is null
or `{ "url": "https://hub.example.com/s/<token>", "passwordProtected": true }`.

### Private file and folder endpoints

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/api/files` | List accessible file metadata, including current share metadata; omit files under protected folders. |
| POST | `/api/files` | Upload; returns metadata with HTTP 201 |
| GET | `/api/files/{id}` | Download original bytes as a private attachment |
| PUT | `/api/files/{id}` | Change any of `name`, `folderId`, and `tags`. Returns file metadata. |
| DELETE | `/api/files/{id}` | Delete the file and its share record. Returns `{"ok":true}`. |
| GET | `/api/files/folders` | List visible folders with `id`, `name`, `parentId`, `protected`, and `locked`; hide descendants of locked folders. |
| POST | `/api/files/folders` | Create a folder from `name` and optional `parentId`. Returns the folder (201). |
| PUT | `/api/files/folders/{id}` | Rename or move a folder with `name` or `parentId`. Returns the folder. |
| DELETE | `/api/files/folders/{id}` | Delete an empty folder. Returns `{"ok":true}` or 409 if nonempty. |

Upload JSON uses standard Base64:

```json
{"name":"hello.txt","contentBase64":"aGVsbG8K","folderId":null,"tags":["reference"]}
```

Omit `folderId` or use `null` for root, and omit tags for an untagged file.
Raw bytes can also be uploaded using `Content-Type: application/octet-stream`,
`X-File-Name: <percent-encoded UTF-8 filename>`, and optional `X-Folder-Id`.

### Password-protected folders

Folder protection is server-enforced access control, using a versioned salted
scrypt verifier; passwords are never stored in plaintext. It does not encrypt
file bytes at rest and does not change protected Notebook notes. There is no
password-recovery endpoint. Previously downloaded or copied content cannot be
recalled.

Every folder response (including create and update) has `protected` (whether
this folder has its own password) and `locked` (whether this request lacks
access through this folder or an ancestor). A protected folder itself remains
visible when its parent is accessible, but its children and file metadata are
omitted while locked. Root and other accessible folders work normally.

The browser uses the existing session-authenticated `/internal/files` routes.
Its list includes files only from folders it can currently access. The following
password operations are **Hub-session-only**; the matching `/api/files/...`
paths reject an authenticated agent request with 423, even if it also sends an
unlocked browser cookie. No API key can unlock or change folder protection.

| Method | Path | Body or result |
| --- | --- | --- |
| PUT | `/internal/files/folders/{id}/protection` | Set a password with `{"password":"..."}`; to change it, also send `currentPassword`. Returns folder metadata (200), locked in all sessions. |
| DELETE | `/internal/files/folders/{id}/protection` | Remove the password with `{"currentPassword":"..."}`. Returns folder metadata (200). |
| POST | `/internal/files/folders/{id}/unlock` | Send `{"password":"..."}`. Returns folder metadata (200), unlocked for this Hub session only. |
| POST | `/internal/files/folders/{id}/lock` | No body. Re-lock this folder and clear this session's unlocks for its entire subtree. Returns folder metadata (200). |

Passwords must contain 1–1024 UTF-8 bytes. JSON operations require
`Content-Type: application/json`, `Content-Length`, and at most 8192 bytes;
unknown/missing fields or invalid passwords return 400, missing length 411,
oversized bodies 413, and unsupported content types 415. Incorrect passwords
return 403; after five incorrect attempts on a folder within 15 minutes,
password checks return 429 until that window expires. Missing folders return
404, unsupported methods 405, and unlocking/removing protection on a folder
without a password returns 409. A locked ancestor returns 423. An absent or
expired Hub session returns 401; cross-site mutations return 403. Storage or
invalid stored verifier failures return 503.

- **Descendants:** protection is inherited recursively. Unlock ancestors first;
  a child with its own password must then be unlocked separately. Changing or
  removing a password invalidates subtree unlocks in every session. Removing
  parent protection does not remove passwords on children.
- **Lifetime:** unlocks live only in server memory for the current Hub sign-in
  session (up to its 12-hour expiry). Sign-out, a new sign-in, portal-password
  rotation, or a server restart clears them. “Lock folder” clears only the
  current session's subtree grants; changing its password clears every session.
- **Moves and writes:** uploads, edits, deletion, and moves require source and
  destination access. Moving a folder also requires access to all its
  descendants. Moving a file out removes inherited protection; moving it into
  a protected subtree revokes its public link. A moved folder retains its own
  password, and moving a subtree into protection revokes its public links.
- **Public shares:** setting protection permanently revokes existing links for
  files throughout the subtree. Share creation and password updates return 423
  while any ancestor is protected, even when the Hub session has unlocked it.
  Old tokens return 404; unlocking or removing protection never restores them.
  Public share handlers also reject files in protected subtrees independently
  of session cookies or a public-share password.
- **Search and previews:** locked files are absent from Hub search and file
  listings. Direct downloads, HEAD requests, inline image URLs, previews,
  metadata edits, and deletes return 423. Home's automatic file attachments
  omit protected files, even in an unlocked session. Notebook image uploads
  respect the Images folder's lock; Page Collections gateway uploads cannot
  write into protected folders because they have no Hub unlock session.
- **Agent API:** protected-folder metadata remains discoverable as `protected:true`
  and `locked:true` when its parent is visible. Protected contents and nested
  folder names are omitted from lists; direct access and writes return 423.
  Fastify forwards file routes to the same Python access checks as the Hub.

### Notebook image references and Markdown copies

Notebook paste uploads image bytes to the signed-in browser endpoint
`POST /internal/files` using the binary upload format and `X-Notebook-Image: 1`.
This header files the upload in the root-level **Images** folder, creating it
on the first successful paste. Omit `X-Folder-Id` when using this header.
Unsupported image bytes return 415. Normal uploads keep their usual destination.
The note body stays Markdown and references `/internal/files/{id}/image`.
That route accepts `GET` and `HEAD` with a Hub session and serves recognized
raster image bytes inline. It returns 401 without a session, 404 for an unknown
ID, 405 for other methods, and 415 for an unsupported file type. The agent key
does not authorize the internal route. An agent can download an attachment with
`GET /api/files/{id}` using its ID.

**Save as file** uploads the editor's current Markdown as a separate file.
The Notebook copy remains as it was. In the Hub, Files previews can load the
same private image references. Downloaded Markdown contains references to the
stored images. It does not embed their bytes.

### Notebook export

**Export → Save PDF to Files** sends the generated PDF to the same signed-in
`POST /internal/files` binary upload endpoint. It creates a separate file and
uses the existing Files limits. The Notebook export workspace is served at
`GET /markdown-export.html?notebook=1` with a Hub session and permits framing
only by the Hub origin. The editor sends the current note to that workspace
in memory.

### Public share links

A file stays private until a share link is created. The public URL is
`https://hub.example.com/s/<random-token>` and does not require portal
sign-in or an API key. Links use the configured `MY_HUB_PUBLIC_ORIGIN` (the local loopback origin by default). At most one active token exists per file. Creating a
new link replaces the prior token; revoking a link leaves the file intact.

| Method | Path | Body or result |
| --- | --- | --- |
| POST | `/api/files/{id}/share` | Optional `{ "password": "..." }`; creates/replaces the token and returns `url` and `passwordProtected` |
| PUT | `/api/files/{id}/share` | Optional `{ "password": "..." }`; sets or clears the password without changing the URL |
| DELETE | `/api/files/{id}/share` | Revoke the active link; returns `{ "ok": true }` |

`PUT` is also available to the portal and lets the agent rotate or clear the password
without changing the link. An empty or omitted password clears protection. A
POST creates a new random token of at least 32 random bytes and replaces the
old token. Revoke and create again when the URL itself must change.

Password-protected links show a password form. The server stores a salted
scrypt verifier and, after a successful check, sets a link-scoped, HttpOnly,
SameSite cookie for eight hours. Failed guesses are rate limited. HTML files
are served inline with `Content-Security-Policy: sandbox`, preventing their
scripts from accessing the portal origin or signed-in session. Other file types
are served inline with their MIME type inferred from the filename and
`X-Content-Type-Options: nosniff`.

File names are limited to 255 UTF-8 bytes. Use at most 12 tags of 1–40 characters. Uploads over 25 MiB return 413. Store capacity errors return 507. Missing files, folders or share links return 404.

## Links

Links opens saved HTTPS links in new tabs. Add links to shared static
pages with a usable URL. In-chat widgets and apps with no shared URL cannot
be launched from this tool.

Use the existing `X-API-Key` with `https://hub.example.com`. Send
`Content-Type: application/json` for requests with a body.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/links` | List saved links |
| POST | `/api/links` | Create a link, HTTP 201 |
| GET | `/api/links/{id}` | Read one link |
| PUT | `/api/links/{id}` | Change any of `title`, `url`, `description`, or `tags` |
| DELETE | `/api/links/{id}` | Delete and return `{"ok":true}` |

Example create body:

```json
{"title":"Workout plan","url":"https://example.com/workout","description":"Weekly plan","tags":["health"]}
```

Responses include `id`, `title`, `url`, `description`, `tags`, `createdAt`,
and `updatedAt`. The title is required and limited to 160 characters.
The URL must be HTTPS. Description defaults to an empty string and is
limited to 500 characters. Tags default to an empty array. Timestamps are
UTC and errors return an `error` field.

## Pages

Send `X-API-Key: <existing key>` on API requests. Do not put the key in the
page HTML. Hosted pages open at
`https://hub.example.com/pages/{slug}/` and require the owner's
sign-in.

Slugs are lowercase letters, digits, and hyphens, start and end with a letter
or digit, and are at most 48 characters. Use the same slug for the app-data
`appId` if the page needs persistent state.

### Endpoints

Request bodies and API responses are JSON. The published icon URL returns image bytes. Errors use `{ "error": "message" }`.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/pages` | List pages as `{ slug, title, size, updatedAt, iconUrl, group }` metadata |
| GET | `/api/pages/{slug}` | Page metadata plus `html`. |
| PUT | `/api/pages/{slug}` | Create or replace using `{ "title": "...", "html": "...", "group": "Optional group" }`. Omit `group` to preserve it on replacement. Returns metadata (200). |
| PUT | `/api/pages/{slug}/group` | Set or clear the group using `{"group":"Research"}` or `{"group":null}`. Returns `{"group":"Research"}` (200), or `{"group":null}` when cleared. |
| DELETE | `/api/pages/{slug}` | Delete and return `{ "ok": true }` |
| POST | `/api/pages/{slug}/icon` | Upload or replace an icon using `{"contentBase64":"..."}`. Returns `{"iconUrl":"/pages/{slug}/icon"}`. |
| DELETE | `/api/pages/{slug}/icon` | Remove the icon. Returns `{"ok":true}`. |
| GET | `/pages/{slug}/icon` | PNG or JPEG image bytes. Requires Hub sign-in. Returns 404 when no icon exists. |


HTML is stored as UTF-8 and limited to 1 MiB. `size` is its UTF-8 byte count;
`updatedAt` is an ISO 8601 UTC timestamp. The page HTML can be uploaded in the
portal's **Pages** tool or published through this API.

Publish with `PUT /api/pages/{slug}`, then upload a square PNG (preferred)
or JPEG with standard Base64 and a 512 KiB decoded limit. Non-square or
malformed requests return 400, oversized icons return 413, and unsupported
media types return 415. Upload or removal returns 404 if the page does not
exist. `iconUrl` is null for pages without icons. Replacing the page's HTML
retains the icon, and deleting a page deletes its icon.

`group` is a shared organization label, or null for an ungrouped page. Names
are trimmed, limited to 80 characters, and may not contain control characters.
An empty string also clears the group. Existing names match case-insensitively
and keep their stored capitalization. A new page without `group` is ungrouped;
replacing HTML without `group` preserves its current group. Changing only the
group does not change HTML, URL, icon, favorites, size, or `updatedAt`.
The group endpoint accepts only PUT with exactly one `group` field and an
`application/json` body of up to 4096 bytes: invalid JSON/fields/names return
400, missing pages or invalid slugs 404, other methods 405, empty/oversized
request bodies 413, and other content types 415. Storage failures return 503.

Example publish request:

```sh
curl -X PUT 'https://hub.example.com/api/pages/workout-tracker' \
  -H 'X-API-Key: YOUR_EXISTING_API_KEY' \
  -H 'Content-Type: application/json' \
  --data-binary @page-payload.json
```

The JSON file contains `title` and `html` strings. After publishing, an agent can
add a portal launcher entry with `POST /api/links`, using the page URL and any tags you choose.

### Page execution and persistence

A hosted page runs in an isolated browser sandbox so its scripts cannot use the
portal's signed-in session. The page should be self-contained with inline CSS
and JavaScript and no external assets. It can use the per-app App Data and
Page Collections routes under `https://hub.example.com/api/app-data/{slug}`. Prompt for the per-app
password, keep it in tab memory, send `X-App-Password` on every call, and clear
it if a request returns 401.

Missing pages return 404. Titles are 1–160 characters. Invalid JSON or fields return 400, and an oversized page returns 413.

## App Data

Hosted pages can save private app state in My Hub so it is
available to the same app on any device. Each app uses its own password. This
API does not accept the portal password or the agent `X-API-Key`.

### Set an app password

Sign in to My Hub, open **Settings**, and use **App passwords**. Enter the app's lowercase slug (for example `workout-tracker`) and
a long random password. Save it, then share the password with the app operator through a
secure channel. Settings stores only a salted scrypt hash in the private auth
database. Re-entering an app ID rotates its password.

The app ID may contain lowercase letters, digits, and hyphens, must start and
end with a letter or digit, and can be up to 48 characters.

### Endpoints

Base URL: `https://hub.example.com`

All requests use `X-App-Password: <that app's password>`. JSON writes also use
`Content-Type: application/json`. State is any JSON value up to 1 MiB after JSON
serialization.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/api/app-data/{appId}` | `{ "appId", "data", "updatedAt" }`; 404 if no state exists yet |
| PUT | `/api/app-data/{appId}` | Body `{ "data": <any JSON> }`; saves and returns the same response shape |
| DELETE | `/api/app-data/{appId}` | Deletes state and returns `{ "ok": true }`, including when no state exists. |
| OPTIONS | `/api/app-data/{appId}` | CORS preflight (204, no password). |

Timestamps are ISO 8601 UTC. Errors return JSON with an `error` field. Missing
or incorrect app passwords return 401; five failed attempts from one client for
one app are rate limited for 15 minutes (429 with `Retry-After`). Invalid IDs or fields return 400, oversized state returns 413, and the wrong content type returns 415. CORS allows any origin for these
routes only, with `GET`, `PUT`, `DELETE`, and `OPTIONS`, and the
`X-App-Password` and `Content-Type` headers.

### Browser usage

Prompt for the password before making any request. Keep it only in tab memory,
never in local storage, URLs, or app state. Send it on every request. If a
request returns 401, clear the in-memory password and show the prompt again.

```js
const base = 'https://hub.example.com/api/app-data/workout-tracker';

async function loadAppData(password) {
  const response = await fetch(base, { headers: { 'X-App-Password': password } });
  if (response.status === 401) throw new Error('password-required');
  if (response.status === 404) return null;
  if (!response.ok) throw new Error((await response.json()).error);
  return response.json();
}

async function saveAppData(password, data) {
  const response = await fetch(base, {
    method: 'PUT',
    headers: { 'X-App-Password': password, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data }),
  });
  if (response.status === 401) throw new Error('password-required');
  if (!response.ok) throw new Error((await response.json()).error);
  return response.json();
}
```

### Screensaver feed

The Hub writes App Data for `screensaver` on startup, every 60 seconds, and
after committed collection, reminder, or To Do changes. The hosted page reads
`GET /api/app-data/screensaver` with its own `X-App-Password`. An agent can manage
the `watchers`, `panels`, and `messages` collections with `X-API-Key`.

- A watcher record has `name`, `collection`, `field`, `value`, and
  positive numeric `intervalHours`. `lastSeenAt` is the newest matching
  record's `createdAt`, or null if none matches.
- A panel record has `title`, `collection`, optional `field` and `value`,
  and optional comma-separated `show`. The newest matching record supplies
  the fields in the specified order. Omit `show` for all application fields.
  An unmatched panel has empty `fields`.
- A message record has `text`. The newest message wins. An empty messages
  collection yields null.

The App Data response's `data` has this shape:

```json
{
  "message": null,
  "watchers": [{"name":"BFM","lastSeenAt":null,"intervalHours":24}],
  "panels": [{"title":"Last work punch","fields":{"type":"punch-in"}}],
  "overdueReminders": [{"title":"Example","dueAt":"2026-11-27T15:00:00.000Z"}],
  "upNext": {"reminders":[{"title":"Tomorrow","dueAt":"2026-11-28T15:00:00.000Z"}],"todos":[{"title":"Buy milk","dueAt":null}]},
  "generatedAt": "2026-11-27T18:40:00.000Z"
}
```

The hosted Screensaver page shows Up next when either array contains items.
Reminders are open, due at or after refresh time, soonest first. To-dos are open,
newest created first, with null due dates in the current To Do store. Each array holds up to five.

Overdue reminders are open, due before the refresh time, ordered oldest
first, and limited to 10. Feed refreshes replace the `screensaver` App Data
value. App Data password setup and verification are the same as for other apps.

## Collections

Collections use the agent `X-API-Key`. Hosted pages use App Data for their own
state. Collection records are schemaless JSON objects with server-managed
`id`, `createdAt`, and `updatedAt` fields. A collection response has
`name`, `recordCount`, `createdAt`, `updatedAt`, and `iconUrl` (null without an icon).

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/api/collections` | Array of collections. |
| POST | `/api/collections` | Send `{"name":"movies"}`. Returns the new collection (201). |
| DELETE | `/api/collections/{name}` | Deletes the collection, its records, and its icon. |
| POST | `/api/collections/{name}/icon` | Upload or replace a square PNG or JPEG using `{"contentBase64":"..."}`. Returns `{"iconUrl":"/collections/{name}/icon"}` (200). |
| DELETE | `/api/collections/{name}/icon` | Remove the icon. Returns `{"ok":true}` (200), including when the existing collection has no icon. |
| GET | `/collections/{name}/icon` | Image bytes with the PNG or JPEG content type. Requires Hub sign-in. Returns 401 without a session and 404 without an icon. |
| GET | `/api/collections/{name}/records` | Returns `{"records":[...],"total":N}`. Total is after filtering and before paging. |
| POST | `/api/collections/{name}/records` | Send a record object such as `{"title":"Dune","rating":5}`. Returns the stored record (201). Creates the collection if needed. |
| GET | `/api/collections/{name}/records/{id}` | Returns the record. |
| PUT | `/api/collections/{name}/records/{id}` | Send a record object that replaces all client fields. Returns the stored record. |
| PATCH | `/api/collections/{name}/records/{id}` | Send an object of fields to merge at the top level. Returns the stored record. |
| DELETE | `/api/collections/{name}/records/{id}` | Deletes one record. |

Icon writes require the agent key and an existing collection (404 if missing).
Send standard Base64 in a JSON body. The decoded limit is 512 KiB. Malformed
payloads and non-square images return 400, oversized uploads return 413, and
unsupported media types return 415. If image validation is unavailable, upload
returns 503.

For list filters, pass top-level field values as query parameters. All
conditions must match. Boolean and numeric literals match the corresponding
JSON types, and other values match strings. Use `sort=field` (ascending) or
`sort=-field` (descending). The default is `createdAt` ascending. Missing
and null values sort together, followed by booleans and numbers, strings,
then arrays and objects. Paging takes `limit` (1–500, default 100) and
`offset` (zero or more, default 0). For example,
`/api/collections/movies/records?type=movie&sort=-rating&limit=10`.

Collection names contain 1–48 lowercase letters, digits, or hyphens.
Reserved fields in a submitted record, invalid JSON, and invalid list
parameters return 400. A duplicate collection returns 409. Missing collections
or records return 404, except that creating a record creates its collection.
The maximum is 256 KiB of JSON per record and 10,000 records per collection.
Exceeding either limit returns 413, including when a merged record is too large.

### Page Collections gateway

Use this gateway for page records such as ratings, scan metadata, and lists.
App Data remains available for small private state and server-generated
caches. Existing App Data values are not migrated automatically.

Base path: `/api/app-data/{appId}/collections/{name}/records`. Send the
app's own `X-App-Password` with each request. The gateway shares App Data
password verification and failed-attempt limits (401 for missing or invalid
credentials, 429 with `Retry-After` during a lockout). Prompt for the password
when needed and keep it in tab memory. Never embed a password or an agent key
in a hosted page. CORS allows any origin and the `X-App-Password` and
`Content-Type` headers. `OPTIONS` returns 204 without a password.

The gateway maps `{name}` to the normal collection `app-{appId}-{name}`.
Use lowercase letters, digits and hyphens, and keep the full mapped name
within 48 characters. For example, `concept-explorer` and `ratings` map to
`app-concept-explorer-ratings`. The most specific registered app prefix
takes precedence when a name has no owner. Once an app claims a collection,
only that app may reach it through the gateway until the collection is
deleted by an agent. Missing or inaccessible collections and records return
404. The mapped collections are visible to agents and to the Hub's Collections
viewer.

| Method | Relative path | Result |
| --- | --- | --- |
| GET | Base path | `{"records":[...],"total":N}`, with the same filters, sort, limit and offset as Collections. |
| POST | Base path | Creates a record and, if needed, the collection. Returns the stored record (201). |
| GET | `/{id}` | Returns one record. |
| PUT | `/{id}` | Replaces all client fields and returns the stored record. |
| PATCH | `/{id}` | Merges top-level fields and returns the stored record. |
| DELETE | `/{id}` | Returns `{"ok":true}`. |

Bodies are JSON objects. `id`, `createdAt`, and `updatedAt` are server
managed. The 256 KiB limit applies to the stored record.

For an attachment, submit standard Base64 in `fileBase64` and a valid Files
name in `fileName`. An optional string `fileFolder` selects an existing
folder by exact name. If names are duplicated, a root-level folder wins
when present, then the lowest folder ID. If no folder matches, the file goes
to the root. The server removes `fileBase64` and stores `fileId`,
`fileName`, and `fileSize` (bytes). The request accepts one file up to 25 MiB
plus JSON overhead. Invalid Base64 or a missing filename returns 400, an
oversized file or stored record returns 413, and a full Files store returns
507. A failed write rolls back the record and the new file together.
Deleting or replacing a record leaves its previously uploaded files in Files.

### Collections viewer

The signed-in Hub viewer uses the same Collections store and query rules via
read-only browser routes. These routes require a Hub session. An API key alone
returns 401 and write methods return 405 for signed-in callers.

- `GET /internal/collections` returns the same collection list as the agent route.
- `GET /internal/collections/{name}/records` takes the same query parameters and
  returns `{ "records": [...], "total": N, "fields": [...] }`. The field list
  contains the metadata fields and every top-level record field in the
  collection, including fields outside the current result page or filter.
- `GET /internal/collections/{name}/records/{id}` returns one record.
- `HEAD` accepts the same paths and returns headers without a body.

## Hub Notes

Agents can write to `home-updates` with the normal Collections API. The signed-in
home screen displays the five newest records below Recently used, sorted by
`at` (ISO 8601 with a time zone, falling back to record creation time).
An empty collection hides the section. The screensaver never reads it.

- `text` is plain text. Line breaks are preserved.
- Optional `html` replaces text in a bounded sandboxed frame. Inline CSS,
  including keyframe animations, works there.
- Optional `fileId` references a private Files item. Images, audio, and video
  appear alongside the note using the authenticated Files download.
- `kind` is optional. Existing records continue to display in timestamp order.

## Feedback

The Feedback button submits `POST /api/collections/feedback/records` from
the signed-in Hub’s built-in pages. Hosted custom
pages under `/pages/*` and their shells and iframes do not include Hub feedback
or injected Hub chrome. This specific POST accepts a normal hub session or the
agent key. Cross-site session submissions return 403. The normal collection create response is
the stored record (201). The UI sends `text`, `page` (pathname), `pageTitle`,
`for` (`agent`), and `status` (`open`). An agent can read open records
and PATCH their status to `done`, optionally adding a `resolution`.

## Agent Messages

**Ask an agent** sends messages from the signed-in Hub's built-in pages to the
`agent-messages` collection, which the server creates on startup. It is available on Hub pages that show
Feedback.

| Method | Endpoint | Request and response |
| --- | --- | --- |
| PUT | `/internal/agent-messages/{draftId}/attachments/{fileId}` | Stage one raw file as `application/octet-stream`. Send `Content-Length` and `X-File-Name` with the percent-encoded UTF-8 filename. Returns `{"id":"{fileId}"}` (200). |
| DELETE | `/internal/agent-messages/{draftId}/attachments/{fileId}` | Discard a staged file from this draft. Returns `{"ok":true}` (200), including when it was absent or already promoted. |
| PUT | `/internal/agent-messages/{draftId}` | Send a JSON message with the fields below. Returns the stored collection record (201), or the current record (200) on an identical retry. |
| GET | `/internal/collections/agent-messages/records?sort=-createdAt` | Existing signed-in collection list used by Sent. Returns `{ "records": [...], "total": N, "fields": [...] }`. Supports the standard `limit` and `offset` parameters. |

Use distinct lowercase UUIDs for the draft and each attachment. Reuse the
same IDs when retrying a send. The draft ID becomes the record ID. Each
attachment ID becomes a private Files ID when the message is sent. Stage each
file with the same draft ID, then send its ID in the `attachments` array.
Staged files expire after 24 hours without a retry and are visible in Files
only after the Send transaction succeeds. Unselected staged files are discarded
on a successful send. The private files are stored at the Files root and use
the existing limits of 25 MiB per file, 5 GiB total, and 2,000 stored files.

```json
{"text":"Review this CSV and summarize the missing values.","page":"/files.html","pageTitle":"Files","attachments":[]}
```

Send exactly these four fields. `text` is trimmed, must be nonempty, and can
contain up to 30,000 characters. `page` is a pathname up to 2,048 characters,
and `pageTitle` is a string up to 1,000 characters. Use an empty `attachments`
array for a message without files. New records have `status: "pending"`,
`result: ""`, and the usual `id`, `createdAt`, and `updatedAt` metadata.

The send and attachment routes require a Hub session. Errors use
`{"error":"message"}`. They return 400 for invalid inputs, 401 without a
session, 403 for cross-site requests, 404 for a missing route or collection,
405 for an unsupported method, 408 for an upload timeout, 409 for an ID
conflict or missing or expired staged attachment, 411 for a raw upload without
`Content-Length`, 413 for an oversized file or JSON body or a full collection,
415 for an unsupported content type, 503 for unavailable storage, or 507 for
exhausted Files quota or disk space.

An agent can poll for work using its API key with
`GET /api/collections/agent-messages/records?status=pending&sort=createdAt`
and read attachment bytes through `GET /api/files/{fileId}`. Update a message
with `PATCH /api/collections/agent-messages/records/{id}`. Supported workflow
statuses are `pending`, `in-progress`, `done`, and `needs-input`. Set
`in-progress` when beginning work, then `done` with a result note or
`needs-input` with the question in `result`.

## Shortcuts

Manage records through the normal Collections CRUD routes for `shortcuts`.
POST to `/api/collections/shortcuts/records` to create a shortcut.

```json
{"name":"Log event","method":"POST","url":"https://example.com/events","headers":{"Content-Type":"application/json"},"body":"{\"at\":\"{{now}}\"}","confirm":true}
```

Use a short name, a full HTTP(S) URL, a method of GET, POST, PUT, PATCH or
DELETE, a JSON object of string header values, a text body, and a boolean
`confirm`. Empty headers and bodies use `{}` and `""`. The confirm flag
prompts on a button tap. API callers issue an explicit run directly.

`POST /api/shortcuts/{id}/run` takes no payload and accepts the hub session
or the agent key. The server sends one request and returns HTTP 200 with
`{"status":201,"body":"Created","truncated":false}`. Upstream HTTP errors
use the same result shape. The body is decoded as UTF-8 and capped at 64 KiB.
Requests use a browser-like User-Agent unless a saved header overrides it.
Redirects are returned as received. At run time `{{now}}` in the URL,
header values, and body expands to Eastern time, for example
`Nov 28, 2026 at 1:20 PM`. URL substitutions are percent-encoded.
An invalid saved request returns 400, a missing record 404, a network
failure 502, and a 15-second timeout 504. Unavailable shortcut or log storage
returns 503. If the log is full and no finished row can be removed, the run
returns 413. Errors have an `error` string.
Open `/shortcuts/run/{id}` from a card menu to add the shortcut to the iPhone
Home Screen. Opening this signed-in page sends one run request. A shortcut
with `confirm: true` waits for the Run button. Entry from another site also
requires a tap. Sign-in returns to the same shortcut URL. The page displays
the status, a short body preview, and a Run again button. Missing shortcuts
return 404. The home-screen icon opens this page in the foreground and uses
the shortcut's custom icon when set.

The session-only UI uses GET or POST on `/internal/shortcuts`, PUT or DELETE
on `/internal/shortcuts/{id}`, and POST on
`/internal/shortcuts/{id}/run` for session-authenticated runs.
The list returns an array. Create (201) and edit (200) return the record ID
and editable fields except headers. List, create, and edit responses include
`iconUrl` (null when unset). Omit headers during edit to preserve
them. The signed-in Collections viewer also omits shortcut headers. Delete returns `{"ok":true}`.

### Shortcut icons

| Method | Endpoint | Request and response |
| --- | --- | --- |
| POST | `/api/shortcuts/{id}/icon` | Upload or replace a square PNG or JPEG with `{"contentBase64":"..."}`. Returns `{"iconUrl":"/shortcuts/{id}/icon"}` (200). |
| DELETE | `/api/shortcuts/{id}/icon` | Remove the icon. Returns `{"ok":true}` (200), including when the existing shortcut has no icon. |
| GET, HEAD | `/shortcuts/{id}/icon` | Serve the icon with its PNG or JPEG content type. Requires a Hub session. Returns 401 without a session, 404 when the icon is missing, or 503 if storage is unavailable. |

Icon changes accept a Hub session or an agent key. The UI uses the same POST
and DELETE payloads and responses at `/internal/shortcuts/{id}/icon`, which
requires a Hub session. Requests without valid credentials return 401, and
both sets of mutation routes reject authenticated cross-site requests with
403. Mutation errors use `{"error":"message"}`. Malformed payloads, invalid Base64, or
non-square images return 400, a missing shortcut returns 404, an unsupported
method returns 405, icons over 512 KiB return 413, and an unsupported media
type or unrecognized image returns 415. Unavailable validation or storage
returns 503, as does attempting to use an unconfigured agent API. Editing a
shortcut keeps its icon, and deleting it removes its icon.

### Optional schedules

A shortcut record may include `"schedule":{"cron":"0 9 * * 1-5","enabled":true}`.
Use `enabled:false` to pause it and retain the expression. Omit `schedule` on
creation or use `null` to keep it manual-only. Clearing the schedule in the
Hub sends `null`. A Collections PATCH that omits `schedule` preserves it.
The Hub list and save responses include `schedule` (null for manual-only).
A supplied schedule must be null or an object containing exactly `cron` and
boolean `enabled`. Invalid expressions or shapes return 400 when saved.

Cron uses five numeric fields separated by spaces (minute 0–59, hour 0–23,
day of month 1–31, month 1–12, weekday 0–7 with Sunday 0 or 7). It supports
wildcards, comma lists, inclusive ranges, and steps, up to 160 characters.
If neither day field starts with a wildcard, either day field can match.
Otherwise both day fields must match. Schedules use `America/New_York`.
Spring-forward minutes that do not exist are skipped, and repeated minutes
during fall-back run only on their first occurrence.

The Hub checks the current minute while running. It skips missed minutes
after downtime, including the startup minute. Edits take effect starting
with the next minute. Scheduled runs do not prompt for confirmation.
Up to four scheduled requests run concurrently. A scheduled run is skipped
if the same shortcut still has a scheduled run pending or if its turn starts
after the scheduled minute. Failures are logged and do not stop other runs.
Every trigger uses the same request template, User-Agent, 15-second timeout,
and 64 KiB response cap.

### Shortcut run history

Use the **shortcut-runs** collection in the Hub viewer, or read
`GET /api/collections/shortcut-runs/records?sort=-runAt` with the agent key.
The collection is created on the first run. Each run of an existing shortcut
gets one record in addition to normal Collection fields (`id`, `createdAt`,
`updatedAt`).

| Field | Meaning |
| --- | --- |
| `shortcutId` | ID of the shortcut that ran. |
| `shortcutName` | Shortcut name at run time, up to 160 characters. |
| `trigger` | `manual` for browser and session runs, `scheduled` for the timer, or `api` for run endpoint calls with an API key. |
| `runAt` | Run start as an ISO 8601 UTC timestamp. |
| `status` | Upstream HTTP status, or null if unavailable. |
| `responseBody` | The same UTF-8 text returned as `body` by the run endpoint, captured from the first 64 KiB of upstream bytes. Null if no response was captured, or `""` for an empty response. Older records may omit the field. |
| `truncated` | Whether more than 64 KiB of upstream bytes were available. Applies to the stored response and is false if no response was captured. |
| `outcome` | `completed`, `http-error` (HTTP 400 or higher), `failed`, or `running`. |
| `error` | A short failure message or null. |

The Hub creates the log row before sending the request and updates it when
the run finishes. If the Hub stops mid-run or the final write fails, the row
can remain `running`. If the initial write fails, the request is not sent.
At the 10,000-record limit, the Hub removes the oldest finished entries to
make room. Open a record in the Hub Collections viewer to read its response
body. Log entries exclude request headers. Run records allow up to 512 KiB
of stored JSON to accommodate escaped response text. Collection API request
bodies still have the usual 256 KiB limit.

## Pages favorites

The signed-in Pages grid uses `GET /internal/pages`. Each entry also has
`favoriteOrder`, a number for a favorite or null otherwise. The strip sorts
ascending. PUT or DELETE `/internal/pages/{slug}/favorite` with no body
to add or remove a favorite for the hub account. Both return `{"ok":true}`.
A seventh favorite returns 409, and a missing page returns 404. The card
menu also supports session-authenticated POST and DELETE on
`/internal/pages/{slug}/icon` with the same payloads and responses as the
documented Pages icon API. Session-authenticated PUT
`/internal/pages/{slug}/group` uses the same payload, response, limits, and
errors as the Pages group API. The signed-in list and single-page metadata
include `group`; publishing/replacing through `/internal/pages/{slug}` also
accepts the optional `group` field.

The Pages list displays ungrouped cards first, followed by collapsed groups
with page counts. Open a group to see its normal page cards and menus. Use
**Move to group** in a page’s menu to assign a group or leave the name blank
to ungroup it. Favorites remain directly accessible.

## Hub name

`POST /internal/settings/name` accepts a URL-encoded form with `name` and the
session's `csrf` field from Settings. The name is trimmed and may contain up to
80 characters without control characters. An empty name restores My Hub.
Saving returns 303 to `/settings.html?name=1`. Signed-out requests redirect to
sign-in (303). Invalid form values return 400, cross-site or invalid CSRF
requests return 403, oversized or lengthless forms return 413, the wrong
content type returns 415, and unavailable settings storage returns 503.
`GET /app.webmanifest` returns the current display name in `name` and `short_name`.

## Changelog

Dates marked approximate are backfilled from build history.

- 2026-12-06 - Configured generic agent authentication with `MY_HUB_AGENT_KEY`; kept the `X-API-Key` header and agent API paths.
- 2026-12-06 - Renamed Agent Messages routes and collection and standardized the Feedback UI's `for` value to `agent`.
- 2026-12-06 - Added owner display-name settings and dynamic `GET /app.webmanifest` names.
- 2026-12-06 - Made file share URLs and hosted-page connection policy use the configured origin.
- 2026-12-06 - Removed the legacy standalone note endpoint and limited Markdown Export to Notebook.

- 2026-12-01 - Added Agent Messages send and attachment endpoints under `/internal/agent-messages/{draftId}`.
- 2026-12-01 - Added shortcut icons and `iconUrl` in Hub shortcut responses, with `POST` and `DELETE /api/shortcuts/{id}/icon`.
- 2026-11-29 - Collections viewer shows compact record summaries with full details and lists collections newest-updated first.
- 2026-11-29 - Shortcut run records store `responseBody`, using the run endpoint’s existing 64 KiB capture.
- 2026-11-29 - Shortcuts support optional Eastern cron schedules and log runs in the `shortcut-runs` collection.

- 2026-11-29 - Files folders support session-scoped password locks, inherited access checks, and Hub-only protection/unlock/lock endpoints.

- 2026-11-29 - Added this API changelog; future API changes include an entry.
- 2026-11-29 - Pages can be grouped; `PUT /api/pages/{slug}/group` and optional `group` metadata.
- 2026-11-28 - Hosted custom pages and their shells no longer inherit Hub feedback or chrome.
- 2026-11-28 (approx.) - Collection icons; `POST` and `DELETE /api/collections/{name}/icon`.
- 2026-11-28 (approx.) - Page Collections gateway for hosted pages; `/api/app-data/{appId}/collections/{name}/records`.
- 2026-11-28 (approx.) - Saved API shortcuts; `POST /api/shortcuts/{id}/run`.
- 2026-11-28 (approx.) - Hub feedback with page context; `POST /api/collections/feedback/records`.
- 2026-11-28 (approx.) - Hub Notes display recent updates from the `home-updates` collection.
