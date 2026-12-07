# Architecture

My Hub is a single-owner workspace with two cooperating server processes.

## Request flow

The browser and API clients connect to Fastify on loopback port 8787 by default.
`runtime/production.mjs` starts the Python origin on a dynamically assigned loopback
port, opens the SQLite repositories, and starts the public gateway. It also handles
shutdown of the child process.

Fastify handles its supported API reads and App Data operations and forwards other
requests to Python. Python serves the UI, browser sessions, remaining API routes,
and background jobs. The gateway token connects the two processes for hosted-page
requests. HTTP paths remain independent of the files' locations on disk.

## Source layout

| Directory or file | Responsibility |
| --- | --- |
| `my_hub/server.py` | Python HTTP handler, browser sessions, page rendering, and startup. |
| `my_hub/*_store.py` | SQLite storage and feature handlers. |
| `my_hub/agent_api.py` | Shared API validation and response helpers. |
| `my_hub/shortcuts.py` | Saved HTTP calls and the isolated request worker. |
| `my_hub/shortcut_scheduler.py` | Scheduled shortcut execution. |
| `my_hub/reminder_push.py` | Optional push notification support. |
| `web/` | Built-in HTML pages and browser scripts and styles. |
| `web/templates/` | Access and hosted-page templates. |
| `web/pwa/` | Manifest, service worker, icons, and offline page. |
| `runtime/` | Node launcher, Fastify routes, proxy, and repositories. |
| `tests/` | Python tests; Node tests live beside gateway modules. |
| `api-docs.md` | Shared source for the API reference and in-app documentation. |
| `server.py` | Thin entry point for launching the Python origin. |

Python services form the `my_hub` package and use relative imports. The shortcut
worker is launched as `python -m my_hub.shortcuts` from the repository root, so
it resolves the same package regardless of the caller's working directory.
Templates are explicitly read as UTF-8 on all platforms.

## Runtime data

The default notebook database is `~/.local/share/my-hub/notes.sqlite3`. Related
stores and files live beside it. `MY_HUB_DATABASE` can select an absolute path.
Runtime data and `.env` are private installation state and are excluded from Git.
The application initializes an empty workspace; README demo content is local only.

## Configuration and deployment

`npm start --prefix runtime` loads the root `.env` if present. Existing environment
variables take precedence. The launcher uses `python3` on Linux and `python` on
Windows, with `MY_HUB_PYTHON` available for an explicit interpreter path.

See [setup](setup.md) for HTTPS deployment, optional packages, and backup steps.
See [the API reference](../api-docs.md) for authentication and route behavior.
