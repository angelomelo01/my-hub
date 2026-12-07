# My Hub

My Hub is a self-hosted personal workspace for notes, reminders, tasks, files,
and pages. One owner signs in with a password. AI agents can use the HTTP API
with an owner-provided key.

- Write, protect, and export Notebook entries. Track reminders and To Do items.
- Store private files and create optional public share links.
- Publish self-contained HTML through Pages. Give a page private state with App
  Data and organize records in Collections.
- Save links and HTTP shortcuts, schedule shortcut runs, and check their history.
- Send work to an agent with optional file attachments and read replies in Sent.

The app uses Node.js, Fastify, Python, and SQLite. The web interface needs no
build step. Each installation starts with its own empty workspace.

1. Follow the [setup guide](SETUP.md) to install, sign in, and deploy if desired.
2. Follow the [agent guide](AGENTS-GUIDE.md) to connect a client.
3. See the [API reference](api-docs.md) for endpoint details.

Released under the [MIT License](LICENSE).
