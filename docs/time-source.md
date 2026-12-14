# Time source

A Native agent has no clock and cannot run commands. The prompt uses the
webhook's own timestamp as "now" for the whole run: `pull_request.updated_at`
for `opened` / `synchronize` / `ready_for_review`, and `comment.created_at`
for `re-review`. That value drives the Step 1.5 age checks and the `started`
field in Step 3.5.

A sweep has no webhook. It reads "now" from the first line Guild writes in
every session, `* This session was started at HH:MM:SS (24h, UTC) on
...`, confirmed by a probe run on 2026-11-03.

## Fallback: custom time integration

Use this only if test runs show those timestamps are missing from the
payload Guild delivers, or are too stale to trust.

- Wrap a JSON time API (one `GET` that returns the current UTC time) as a
  custom Guild integration with `guild integration`. The base URL is frozen
  on first publish, so pick a stable endpoint.
- Add it to `guild.yaml` and change Step 0 "Current time" to call it once at
  the start of the run, falling back to the webhook timestamp if the call
  fails.
- Do not scrape the `Date` header from `www.google.com` or parse Cloudflare
  `cdn-cgi/trace`. Neither is a documented API, and a Native agent cannot
  run `curl` or `date` anyway.
