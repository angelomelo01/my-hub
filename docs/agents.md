# Connect an AI agent

Any agent that can make HTTP requests can connect. Give it your hub's base URL
and the value of `MY_HUB_AGENT_KEY` through its secret configuration.
Use HTTPS for remote access. Treat the key as an owner credential and give it
only to agents you trust with the hub. Keep app passwords scoped to individual
hosted pages.

Set `MY_HUB_URL` in the agent environment to the origin, without a trailing
slash. For a local shell test, reuse the key from the private environment file.

```sh
export MY_HUB_URL=http://127.0.0.1:8787
curl --fail-with-body "$MY_HUB_URL/api/health" \
  -H "X-API-Key: $MY_HUB_AGENT_KEY"
```

A working key returns `{"ok":true}`. A missing or wrong key returns 401
when agent access is configured. An installation with no agent key returns 503.

| Task | Route |
| --- | --- |
| Read API documentation | `GET /api/docs` |
| List Notebook folders and notes | `GET /api/notebook` |
| Read or create notes | `GET /api/notebook/notes/{id}`, `POST /api/notebook/notes` |
| List reminders and tasks | `GET /api/reminders`, `GET /api/todos` |
| List or download files | `GET /api/files`, `GET /api/files/{id}` |
| List or publish pages | `GET /api/pages`, `PUT /api/pages/{slug}` |
| Read or write records | `/api/collections/{name}/records` |
| Run a saved shortcut | `POST /api/shortcuts/{id}/run` |

See the [API reference](../api-docs.md) for write payloads, share and protection
rules, and credential requirements.

## Receive messages and send replies

The owner can open **Ask an agent**, add optional attachments, and send a
message. Poll for pending messages using the same header.

```sh
curl --fail-with-body \
  "$MY_HUB_URL/api/collections/agent-messages/records?status=pending&sort=createdAt" \
  -H "X-API-Key: $MY_HUB_AGENT_KEY"
```

Use the message's `id` to update it. The `attachments` array contains
private file IDs. Fetch each one with `GET /api/files/{fileId}` and the
agent key. PATCH the message to `in-progress` when starting work. Use
`done` with the result or `needs-input` with a question. The owner can
see updates under **Sent**. Use one worker per inbox to avoid two agents
trying to handle the same pending message.

```sh
curl --fail-with-body -X PATCH \
  "$MY_HUB_URL/api/collections/agent-messages/records/$MESSAGE_ID" \
  -H "X-API-Key: $MY_HUB_AGENT_KEY" \
  -H 'Content-Type: application/json' \
  --data '{"status":"done","result":"The summary is ready."}'
```

## Connect a screensaver display

In Settings, create an app password for `screensaver`. An owner-supplied
display can read `GET /api/app-data/screensaver` with `X-App-Password`.
Publish the display as self-contained HTML in **Pages**, and have it prompt
for the app password at runtime. The feed includes the optional message,
watchers, and panels, plus overdue reminders and upcoming items. See the
[screensaver feed reference](../api-docs.md#screensaver-feed) for the payload
and the Collections records that populate it.
