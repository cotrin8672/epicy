<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/web

Web search and safe page reading for Pi: `web_search` (Exa), `web_fetch` and `web_find`, with
reference ids and a session cache so the model reads only the part it needs.

```sh
pi install npm:@epicy/web
```

- `web_search({ queries, domains?, recency?, limit?, responseLength? })` asks Exa (anonymous by
  default, optional API key) and returns titles, URLs, snippets, dates and `<tag>:searchN` refs.
  Queries run two at a time; a failed query is reported next to the others' results, identical
  queries are sent once, and after a rate limit (429) searches wait 60 s instead of retrying.
- `web_fetch({ url? | ref?, offset?, limit? })` fetches one public HTTPS page, extracts the article
  (Readability, falling back to the whole page; code blocks and tables kept) and returns a slice
  with a `<tag>:viewN` ref and `<tag>:viewN.linkM` link refs. The tag changes with every session
  and `/web clear`, so an old id reports "unknown reference" instead of pointing at another page. Cached per session; repeated fetches are free.
- `web_find({ ref, pattern, context? })` searches a cached page or result without another request.
- With `@epicy/guard` installed, every redirect hop is checked by Guard like the first URL, and
  a `ref` is judged by the URL behind it. Every redirect hop is also validated and pinned to the already-checked IP (DNS rebinding), literal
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

Status shows provider, the credential searches actually use (in this order: `EXA_API_KEY`, the key
in Pi's `auth.json`, OAuth via Pi MCP, anonymous; "unknown" when `auth.json` cannot be read),
configured state, search/fetch availability, cache entries and a running rate-limit cooldown.
`/web logout` removes the stored key and the MCP server it registered, then reports what is still
in effect: a set `EXA_API_KEY`, an Exa server from your own `mcp.json` or a failed removal is a
warning, never "logged out". OAuth tokens stay in Pi's MCP store; remove them with `/mcp`.
`/web login` stores an Exa API key in Pi's `auth.json` (never `web.json`), or registers Exa as
an MCP server and points to `/mcp` for OAuth. When Pi's MCP support is loaded, the Exa tool is
preferred through `ctx.executeTool()`; otherwise the same MCP endpoint is called directly with the
same public-address checks.

## Limits

Other search providers are not implemented yet (the search adapter is a small `SearchProvider`
interface). PDF extraction is not supported.

MIT
