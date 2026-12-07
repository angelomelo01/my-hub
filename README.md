<div align="center">

# My Hub

### A home for your ideas, your work, and your agents.

Notes, tasks, files, and little tools — together in a personal workspace you host yourself.

**Self-hosted · Agent-ready · No frontend build step · MIT licensed**

[Get started](docs/setup.md) · [Connect an agent](docs/agents.md) · [Explore the API](api-docs.md) · [Contribute](CONTRIBUTING.md)

</div>

![A Markdown note in My Hub, with navigation to the rest of the workspace](docs/images/notebook.jpg)

## Less scattered. More yours.

The idea lives in a note. The next step becomes a task. The research has a place to land.
My Hub brings those everyday pieces into one browser workspace, backed by your own server
and SQLite files.

Use it as a daily desk, a home for side projects, or a shared workspace between you and
an AI agent. One owner account keeps the experience personal; an optional API key lets
trusted agents work with the same notes, files, and records.

## From a quick thought to a finished project

| Make room for… | With… |
| --- | --- |
| Ideas worth keeping | **Notebook:** Markdown editing, preview, folders, protection, and export. |
| The next small step | **To Do & Reminders:** tasks with notes, completed work, and scheduled reminders. |
| Everything that supports the work | **Files & Links:** organize uploads, save useful URLs, and optionally share files. |
| Tools made for you | **Pages:** host self-contained HTML tools behind your hub sign-in. |
| Repeatable work | **Shortcuts:** save HTTP requests, run them on demand or on a schedule, and review history. |
| Structured information | **Collections & App Data:** store records and give hosted tools their own state. |
| A hand from an agent | **Ask an agent:** send work with attachments and read replies in Sent. |

![My Hub tasks with notes, open work, and a completed item](docs/images/tasks.jpg)

## Your workspace, with an API

An agent that can make HTTP requests can work with My Hub. Capture a note, upload a file,
update a task, publish an HTML page, or write records to a collection. You can also send
a request from the interface and let your connected worker pick it up.

```sh
curl --fail-with-body "$MY_HUB_URL/api/health" \
  -H "X-API-Key: $MY_HUB_AGENT_KEY"
```

Start with the [agent guide](docs/agents.md), then use the [API reference](api-docs.md)
for payloads, examples, and access rules. Agent workers run separately; configure your
own client to process requests.

## Make it yours

You need **Node.js 24**, **Python 3.11+**, and npm. Linux is the documented deployment
target; the setup guide also covers running locally on Windows.

```sh
npm ci --prefix runtime
cp .env.example .env
```

Set a strong `MY_HUB_PASSWORD` in `.env`, then start the hub:

```sh
npm start --prefix runtime
```

Open **[localhost:8787](http://127.0.0.1:8787)** and sign in as **`my-hub`** with your
chosen password. Give the workspace a name in **Account → Settings** and make your first note.

The [setup guide](docs/setup.md) covers password generation, Windows setup, optional
push notifications, HTTPS deployment, and backups. Each installation starts empty;
the screenshots show sample content created for this README.

<details>
<summary><strong>Take a look around the workspace</strong></summary>

![My Hub home screen with the eight built-in tools](docs/images/home.jpg)

</details>

## Small stack. Clear structure.

The browser UI is plain HTML, CSS, and JavaScript. A Fastify gateway fronts the Python
application, with SQLite for storage. There is no frontend compilation step.

```text
my_hub/          Python application, API handlers, and storage
web/             Browser pages, scripts, styles, templates, and PWA assets
runtime/         Fastify gateway, launcher, and Node tests
tests/           Python regression tests
docs/            Setup, agent and architecture guides, and screenshots
server.py        Python origin entry point
api-docs.md      API reference served by the app
```

Read [the architecture guide](docs/architecture.md) to find your way around, or
[the contribution guide](CONTRIBUTING.md) to run the checks and make a change.

Released under the [MIT License](LICENSE).
