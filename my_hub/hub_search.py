"""Search labels and short descriptions for the signed-in Hub launcher."""
import sqlite3
from contextlib import closing
from urllib.parse import parse_qs, quote

from . import collections_store
from . import file_store
from . import file_protection
from . import agent_api
from . import page_store

LIMIT = 20


def entries(database, pages_database, notebook, handler=None):
    def rows(path, sql):
        with closing(sqlite3.connect(path)) as db:
            yield from db.execute(sql)

    for item in notebook:
        if item["kind"] in ("note", "folder") and "protection" not in item:
            yield item["title"], "Notebook", "/notebook.html?note=" + quote(item["id"]), "", None
    for _, reminder, title_key in agent_api.reminder_records(notebook):
        reminder_id = reminder.get("id")
        url = "/reminders.html" + ("#reminder-" + quote(reminder_id) if reminder_id else "")
        yield reminder[title_key], "Reminders", url, reminder.get("notes", ""), None
    for item_id, title, notes in rows(database, "SELECT id, title, notes FROM todos"):
        yield title, "To Do", "/todos.html#task-" + quote(item_id), notes, None
    with closing(sqlite3.connect(file_store.database_for(database))) as files:
        files.execute("BEGIN")
        access = file_protection.Access(files, handler)
        for item_id, title, folder_id in files.execute("SELECT id, name, folder_id FROM files"):
            if not access.locked(folder_id):
                url = "/files.html" + ("?folder=" + quote(folder_id) if folder_id else "")
                yield title, "Files", url + "#file-" + quote(item_id), "", None
    for slug, title, has_icon in rows(pages_database, "SELECT slug, title, icon_type IS NOT NULL FROM pages"):
        yield title, "Pages", "/pages/" + quote(slug) + "/", slug, page_store.icon_url(slug, has_icon)
    for item_id, title, description in rows(database, "SELECT id, title, description FROM links"):
        yield title, "Links", "/links.html#link-" + quote(item_id), description, None
    for (name,) in rows(collections_store.database_for(database), "SELECT name FROM collections"):
        yield name, "Collections", "/collections.html?name=" + quote(name), "", None


def respond(handler, query, load_notebook):
    try:
        value = parse_qs(query, max_num_fields=8).get("q", [""])[0].strip()
        if len(value) > 160:
            raise ValueError
        search = value.casefold()
        terms = search.split()
        matches = []
        if terms:
            with closing(sqlite3.connect(handler.server.database)) as db:
                _, notebook = load_notebook(db)
            for title, area, url, details, icon in entries(
                    handler.server.database, handler.server.pages_database, notebook, handler):
                label = title.casefold()
                if all(term in label for term in terms):
                    rank = 0 if label == search else 1 if label.startswith(search) else 2
                else:
                    description = details.casefold()
                    if not all(term in label or term in description for term in terms):
                        continue
                    rank = 3
                matches.append((rank, label, area, url, title, icon))
        matches.sort()
        agent_api.json_response(handler, 200, {"results": [
            {"name": title, "area": area, "url": url, **({"iconUrl": icon} if icon else {})}
            for _, _, area, url, title, icon in matches[:LIMIT]
        ]})
    except ValueError:
        agent_api.json_response(handler, 400, {"error": "Search with up to 160 characters."})
    except sqlite3.Error:
        agent_api.json_response(handler, 503, {"error": "Hub search is temporarily unavailable."})
