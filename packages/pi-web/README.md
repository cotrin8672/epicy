<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/pi-web

`web_fetch({ url })` for Pi: read one public web page safely. Web _search_ stays with whatever search
tool or MCP server you already use — this package does not duplicate it.

```sh
pi install npm:@epicy/pi-web
```

- HTTPS only; URLs with credentials are refused. At most 100 KB per page, 10 s per fetch.
- Every resolved address must be public: loopback, private, link-local (incl. cloud metadata),
  unique-local and IPv4-mapped forms of them are refused — on every redirect hop (max 5).
- HTML is converted to Markdown ([turndown](https://github.com/mixmark-io/turndown)); text and JSON
  are returned as they are; other content types are an error.
- The result is framed as untrusted data and carries `requestedUrl`, `finalUrl`, `fetchedAt`, `truncated`.
- Off by default, and only `~/.pi/agent/harness.json` can turn it on. Never replaces an existing `web_fetch` tool.

```json
{ "plugins": { "web": { "enabled": true } } }
```

`backend` and `maxResults` are reserved for a later search adapter and have no effect yet.

## Limits

The address check happens right before each request; a host that changes its DNS answer in between
(DNS rebinding) is not caught.

MIT
