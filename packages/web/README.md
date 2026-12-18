<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/web

Web search and safe page reading for Pi: `web_search` (Exa), `web_fetch` and `web_find`, with
reference ids and a session cache so the model reads only the part it needs.

```sh
pi install npm:@epicy/web
```

- `web_search({ queries, domains?, recency?, limit?, responseLength? })` asks Exa (anonymous by
  default, optional API key) and returns titles, URLs, snippets, dates and `searchN` refs.
- `web_fetch({ url? | ref?, offset?, limit? })` fetches one public HTTPS page, extracts the article
  (Readability, falling back to the whole page; code blocks and tables kept) and returns a slice
  with a `viewN` ref and `viewN.linkM` link refs. Cached per session; repeated fetches are free.
- `web_find({ ref, pattern, context? })` searches a cached page or result without another request.
- Every redirect hop is validated and pinned to the already-checked IP (DNS rebinding), literal
  private/loopback/link-local/cloud-metadata hosts are refused, and cookies or credentials are
  never forwarded. Pages are framed as untrusted data in the tool result.
- Limits: 2 MiB fetched, 10 s timeout, 5 redirects, 10 min search cache TTL, response length
  `short` / `medium` / `long` (1k / 3k / 6k tokens). `/web clear` drops caches and refs.
- On as soon as it is installed; `"enabled": false` in `~/.pi/agent/epicy/web.json` (or `/web disable`) turns it off. Never replaces an existing
  `web_search`, `web_fetch` or `web_find` tool.

`~/.pi/agent/epicy/web.json`:

```json
{ "enabled": true, "provider": "exa", "maxResults": 5 }
```

## Commands

`/web` or `/web status`, `/web enable`, `/web disable`, `/web login`, `/web logout`,
`/web provider`, `/web clear`.

Status shows provider, authentication (anonymous / API key / OAuth via Pi MCP), configured state,
search/fetch availability, cache entries and `Rate limit: Unknown` when it cannot be read.
`/web login` stores an Exa API key in Pi's `auth.json` (never `web.json`), or registers Exa as
an MCP server and points to `/mcp` for OAuth. When Pi's MCP support is loaded, the Exa tool is
preferred through `ctx.executeTool()`; otherwise the same MCP endpoint is called directly with the
same public-address checks.

## Limits

Other search providers are not implemented yet (the search adapter is a small `SearchProvider`
interface). PDF extraction is not supported.

MIT
