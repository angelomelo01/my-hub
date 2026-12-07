# Set up My Hub

## First run

Use Linux with Git, Node.js 24 and npm, Python 3.11 or later, and OpenSSL.
If your Linux distribution splits out time-zone data, install its `tzdata`
package. On GitHub, use **Use this template** to create a repository of your
own, then clone it. Replace `OWNER` below with your GitHub username or
organization.

```sh
git clone https://github.com/OWNER/my-hub.git
cd my-hub
npm ci --prefix runtime
umask 077
cp .env.example .env
```

Run `openssl rand -hex 24` and put the result after `MY_HUB_PASSWORD=` in
`.env`. To connect an agent later, generate a separate value with
`openssl rand -hex 32` and set `MY_HUB_AGENT_KEY` now or before connecting
the agent. Keep the file private.

From the repository root, start the two application processes together.

```sh
set -a
. ./.env
set +a
npm start --prefix runtime
```

Open `http://127.0.0.1:8787` and sign in as `my-hub` with the password you
generated. Open **Account → Settings** to rename your hub, change the
sign-in password, or set per-app passwords. The sign-in password is
initialized on first launch and then managed in Settings. Stop the local
server with Ctrl+C.

| Setting | Purpose |
| --- | --- |
| `MY_HUB_PASSWORD` | Bootstrap password for an empty installation. |
| `MY_HUB_AGENT_KEY` | Optional shared key for trusted agents. Rotate it by replacing this value and restarting the service. |
| `MY_HUB_DATABASE` | Absolute SQLite path. Default is `~/.local/share/my-hub/notes.sqlite3`. Related stores are created beside it. |
| `MY_HUB_PORT` | Loopback port. Default is `8787`. |
| `MY_HUB_PUBLIC_ORIGIN` | The browser-facing origin, such as `https://hub.example.com`. Defaults to the loopback URL. Used for share links, hosted-page requests, and Web Push. |

For optional browser push alerts, use a virtual environment on the running
host and restart the hub with it active.

```sh
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements-push.txt
npm start --prefix runtime
```

Enable notifications from **Reminders** on supported browsers. Use an HTTPS
origin for remote access. Notebook previews and exports load browser libraries
from jsDelivr, so keep that CDN reachable from your browser.

## Deploy on Linux with Caddy

Keep My Hub bound to loopback and run it as an unprivileged user. Set
`MY_HUB_PUBLIC_ORIGIN` to your HTTPS domain and restart My Hub. Point your
domain’s DNS records to the Linux host and make ports 80 and 443 available to
Caddy. Install Caddy and use the following site block in its configuration.
Replace `hub.example.com` and match the loopback port to `MY_HUB_PORT`.
[Caddy reverse-proxy guide](https://caddyserver.com/docs/quick-starts/reverse-proxy)

```caddyfile
hub.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

With a packaged Caddy service, validate its configuration and reload it.

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Open your HTTPS origin, sign in, and confirm a file share uses that origin
if you plan to use public links. A different HTTPS reverse proxy can use the
same loopback upstream and preserve the original host and HTTPS forwarding
information.

For unattended operation, run the launcher under your process supervisor.
For systemd, the example assumes the checkout lives at `/srv/my-hub`,
`node` and `python3` are in the service PATH, and the dedicated
`my-hub` user owns the installation and private data directory. Use your
actual locations for the checkout, environment file, and Node binary.
Set `MY_HUB_DATABASE` explicitly to an absolute path in the user's private
data directory.

```ini
[Unit]
Description=My Hub

[Service]
User=my-hub
WorkingDirectory=/srv/my-hub
EnvironmentFile=/srv/my-hub/.env
ExecStart=/usr/bin/node /srv/my-hub/runtime/production.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Save this as `/etc/systemd/system/my-hub.service`, reload systemd, and
start it with `sudo systemctl enable --now my-hub`. If you enabled Web Push
with a virtual environment, include its `bin` directory first in the
service PATH and keep the system directories in the PATH.

## Data and backups

Stop My Hub before backing up the entire private data directory, including
SQLite stores, sidecars, and the optional VAPID key. Keep the private
environment file in the same protected backup process. To restore, copy the
files to a private directory while the service is stopped, check ownership,
and point `MY_HUB_DATABASE` at the restored notebook database. Keep backups
and runtime data outside your Git checkout.

Shortcut schedules use `America/New_York`. The Setup and API guides are
shipped with the repo and the API reference is also available in Settings.
