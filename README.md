# PS1 — HTTP Server from Scratch

A fully functional HTTP/1.1 server built on Node's `net` module (raw TCP sockets) — no `http`, no Express, no dependencies.

## Running

```bash
node server.js
# Server running on http://localhost:3000
```

## API Design

### Route Registration

```js
app.get('/hello', (req, res) => res.json({ message: 'Hello!' }));
app.post('/users', (req, res) => res.status(201).json({ created: req.body }));
app.put('/users/:id', (req, res) => res.json({ id: req.params.id }));
app.delete('/users/:id', (req, res) => res.status(200).json({ deleted: req.params.id }));
```

### Request Object

| Property | Description |
|----------|-------------|
| `req.method` | HTTP method (GET, POST, …) |
| `req.path` | URL path without query string |
| `req.query` | Parsed query parameters as an object |
| `req.params` | Dynamic route segments (e.g. `:id`) |
| `req.headers` | All headers, lowercased keys |
| `req.body` | Parsed JSON body (if Content-Type: application/json) |

### Response Object — chainable API

```js
res.status(201).set('X-Request-Id', '42').json({ ok: true });
res.status(404).send('Not Found');
```

| Method | Description |
|--------|-------------|
| `res.status(code)` | Set the HTTP status code |
| `res.set(key, val)` | Set a response header |
| `res.json(data)` | Send JSON body (sets Content-Type automatically) |
| `res.send(str)` | Send a plain text/raw body |

### Static File Serving

```js
app.static('/static', path.join(__dirname, 'public'));
// GET /static/index.html  → serves public/index.html
// GET /static/style.css   → serves public/style.css with correct MIME type
```

Includes **directory traversal prevention**: paths like `/../../../etc/passwd` are resolved and rejected if they escape the static directory.

### Creative Feature — Middleware

```js
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next(); // pass control forward
});
```

`app.use()` registers middleware functions that run before every route handler, in registration order. This mirrors how Express middleware works, and enables cross-cutting concerns (logging, auth checks, CORS headers) without repeating logic in every route.

## Design Decisions

- **`indexOf` + `slice` over `split`** for header/body separation: a JSON body can itself contain `\r\n\r\n`, so splitting would corrupt it. `indexOf` finds only the first occurrence.
- **Lowercase header keys**: HTTP/1.1 headers are case-insensitive (RFC 7230), so we normalise to lowercase at parse time for consistent lookups.
- **`Buffer.byteLength` for Content-Length**: JavaScript's `.length` counts UTF-16 characters, not bytes. Multi-byte characters (Hebrew, emoji) would produce a wrong Content-Length with `.length`.
- **First-match-wins routing**: routes are matched in registration order — specific routes must be registered before dynamic ones (e.g. `GET /users/me` before `GET /users/:id`).
- **`socket.end()` not `socket.destroy()`**: `end()` sends a graceful TCP FIN, letting the client finish reading the buffer. `destroy()` tears down the socket immediately.
