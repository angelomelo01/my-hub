# API documentation

Update `api-docs.md` in the same change whenever an API route, request field, or
response field is added, removed, or changed. Check the documented methods,
payloads, response shapes, and errors against the implementation. The Settings
documentation page and authenticated `GET /api/docs` both use this source.

Every API change must also add a dated, one-line entry to the Changelog section
of `api-docs.md` in that same change. Keep newest entries first, name the feature
or change briefly, and include the affected endpoint when useful. Use
`YYYY-MM-DD` (optionally with a time and timezone); mark uncertain backfilled
dates as approximate. Keep the changelog a timeline, not duplicate reference
documentation.
