# Contributing to My Hub

Use Node.js 24 and Python 3.11 or later. Follow [the setup guide](docs/setup.md)
to install dependencies and start a local workspace.

## Find the right place

- `my_hub/`: Python request handlers, storage, authentication, and background jobs.
- `web/`: browser pages and assets. Changes are served directly without a build.
- `runtime/`: Fastify gateway and its tests.
- `tests/`: Python tests.
- `docs/`: user guides, architecture notes, and README screenshots.

See [architecture](docs/architecture.md) for the request flow and storage boundaries.

## Run the checks

From the repository root:

```sh
python -m unittest discover -s tests
npm test --prefix runtime
```

On systems where the command is named `python3`, use that in place of `python`.
Some optional image tests need Pillow; install it in your development environment
to exercise those cases. Windows Python needs time-zone data; see the setup guide.

For changes to page serving or the launcher, also start the full app and verify
sign-in, an authenticated page, static assets, and the Settings API documentation.
Keep `.env`, credentials, databases, and real personal content out of commits.

## API changes

Update `api-docs.md` in the same change whenever a route, request field, or response
field changes. Check methods, payloads, response shapes, and errors against the
implementation, and add a dated one-line entry to its Changelog, newest first.
The Settings documentation page and authenticated `GET /api/docs` use that file.

## Screenshots

README images live in `docs/images/`. Capture the actual application with sample
content, inspect the result, and avoid including passwords, API keys, or personal
information. The current images show the home screen, Markdown preview, and a
small task list; demo records are not shipped in the app.
