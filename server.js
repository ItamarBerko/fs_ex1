const net = require('net');
const fs = require('fs');
const path = require('path');

// ─── REQUEST PARSER ──────────────────────────────────────────────────────────

function parseRequest(raw) {
  // Step 1: Separate headers from body at the blank line
  const separatorIndex = raw.indexOf('\r\n\r\n');
  if (separatorIndex === -1) return null; // incomplete request

  const headerSection = raw.slice(0, separatorIndex);
  const body = raw.slice(separatorIndex + 4); // skip past the \r\n\r\n

  // Step 2: Split the header section into individual lines
  const lines = headerSection.split('\r\n');

  // Step 3: Parse the request line (always the first line)
  const [method, rawPath, httpVersion] = lines[0].split(' ');

  // Step 4: Split path from query string
  const [pathname, queryString] = rawPath.split('?');
  const query = parseQuery(queryString || '');

  // Step 5: Parse header lines into an object (key lowercased for consistency)
  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    const colonIndex = lines[i].indexOf(': ');
    if (colonIndex === -1) continue;
    const key = lines[i].slice(0, colonIndex).toLowerCase();
    const value = lines[i].slice(colonIndex + 2);
    headers[key] = value;
  }

  // Step 6: Parse body as JSON if Content-Type says so
  let parsedBody = body;
  if (headers['content-type'] && headers['content-type'].includes('application/json')) {
    try {
      parsedBody = JSON.parse(body);
    } catch {
      parsedBody = body; // leave as string if invalid JSON
    }
  }

  return { method, path: pathname, query, headers, body: parsedBody };
}

function parseQuery(queryString) {
  if (!queryString) return {};
  const result = {};
  for (const pair of queryString.split('&')) {
    const [key, value] = pair.split('=');
    if (key) result[decodeURIComponent(key)] = decodeURIComponent(value || '');
  }
  return result;
}

// ─── RESPONSE BUILDER ────────────────────────────────────────────────────────

function createResponse(socket) {
  let statusCode = 200;
  let statusMessage = 'OK';
  const headers = {};

  const res = {
    status(code) {
      const messages = { 200: 'OK', 201: 'Created', 400: 'Bad Request', 404: 'Not Found', 500: 'Internal Server Error' };
      statusCode = code;
      statusMessage = messages[code] || 'Unknown';
      return res; // return this for chaining
    },

    set(key, value) {
      headers[key] = value;
      return res;
    },

    send(body) {
      const bodyStr = typeof body === 'string' ? body : String(body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'text/plain';
      headers['Content-Length'] = Buffer.byteLength(bodyStr);

      let response = `HTTP/1.1 ${statusCode} ${statusMessage}\r\n`;
      for (const [key, value] of Object.entries(headers)) {
        response += `${key}: ${value}\r\n`;
      }
      response += `\r\n${bodyStr}`;

      socket.write(response);
      socket.end();
    },

    json(data) {
      const bodyStr = JSON.stringify(data);
      res.set('Content-Type', 'application/json');
      res.send(bodyStr);
    },
  };

  return res;
}

// ─── ROUTER ──────────────────────────────────────────────────────────────────

const routes = [];
const staticMounts = []; // { urlPrefix, dir }

function addRoute(method, routePath, handler) {
  routes.push({ method, routePath, handler });
}

function matchRoute(method, requestPath) {
  for (const route of routes) {
    if (route.method !== method && route.method !== 'ALL') continue;

    const params = {};
    const routeParts = route.routePath.split('/');
    const requestParts = requestPath.split('/');

    if (routeParts.length !== requestParts.length) continue;

    let matched = true;
    for (let i = 0; i < routeParts.length; i++) {
      if (routeParts[i].startsWith(':')) {
        // Dynamic segment — capture the value
        params[routeParts[i].slice(1)] = requestParts[i];
      } else if (routeParts[i] !== requestParts[i]) {
        matched = false;
        break;
      }
    }

    if (matched) return { handler: route.handler, params };
  }
  return null;
}

// ─── STATIC FILE SERVING ─────────────────────────────────────────────────────

const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};

function serveStatic(staticDir) {
  return (req, res) => {
    // Resolve to an absolute path and ensure it's inside staticDir
    const requestedPath = path.resolve(staticDir, '.' + req.path);

    // Directory traversal prevention: if the resolved path doesn't start
    // with staticDir, someone tried something like /../../../etc/passwd
    if (!requestedPath.startsWith(path.resolve(staticDir))) {
      return res.status(400).send('Bad Request');
    }

    fs.readFile(requestedPath, (err, data) => {
      if (err) return res.status(404).send('Not Found');

      const ext = path.extname(requestedPath);
      const mime = MIME_TYPES[ext] || 'application/octet-stream';

      res.set('Content-Type', mime).send(data.toString());
    });
  };
}

// ─── SERVER ──────────────────────────────────────────────────────────────────

const server = net.createServer((socket) => {
  let buffer = '';

  socket.on('data', (chunk) => {
    buffer += chunk.toString();

    // Only process once we have the full headers (at minimum)
    if (!buffer.includes('\r\n\r\n')) return;

    const req = parseRequest(buffer);
    if (!req) {
      socket.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 11\r\n\r\nBad Request');
      socket.end();
      return;
    }

    const res = createResponse(socket);

    runMiddlewares(req, res, () => {
    // Check static mounts first (prefix match, any number of path segments)
    const staticMount = staticMounts.find(m => req.path.startsWith(m.urlPrefix));
    if (staticMount && req.method === 'GET') {
      // Strip the URL prefix to get the file path within the directory
      req.path = req.path.slice(staticMount.urlPrefix.length) || '/index.html';
      return serveStatic(staticMount.dir)(req, res);
    }

    const match = matchRoute(req.method, req.path);
    if (match) {
      req.params = match.params;
      try {
        match.handler(req, res);
      } catch (err) {
        res.status(500).send('Internal Server Error');
      }
    } else {
      res.status(404).send('Not Found');
    }
    }); // end runMiddlewares
  });

  socket.on('error', () => socket.destroy());
});

// ─── MIDDLEWARE (creative feature) ───────────────────────────────────────────

// A simple middleware system: functions that run before every route handler.
// Each middleware receives (req, res, next) and calls next() to continue.
const middlewares = [];

function runMiddlewares(req, res, done) {
  let i = 0;
  function next() {
    if (i < middlewares.length) middlewares[i++](req, res, next);
    else done();
  }
  next();
}

// ─── PUBLIC API ──────────────────────────────────────────────────────────────

const app = {
  get: (p, h) => addRoute('GET', p, h),
  post: (p, h) => addRoute('POST', p, h),
  put: (p, h) => addRoute('PUT', p, h),
  delete: (p, h) => addRoute('DELETE', p, h),
  static: (urlPrefix, dir) => staticMounts.push({ urlPrefix, dir }),
  use: (fn) => middlewares.push(fn),  // register middleware
  listen: (port, cb) => server.listen(port, cb),
};

// ─── DEMO ROUTES ─────────────────────────────────────────────────────────────

// Logger middleware — prints every request to the console
app.use((req, res, next) => {
  const time = new Date().toISOString();
  console.log(`[${time}] ${req.method} ${req.path}`);
  next(); // pass control to the next middleware / route handler
});

// Serve everything in ./public under the /static URL prefix
app.static('/static', path.join(__dirname, 'public'));

app.get('/hello', (req, res) => {
  res.json({ message: 'Hello, world!' });
});

app.get('/users/:id', (req, res) => {
  res.json({ userId: req.params.id, query: req.query });
});

app.post('/users', (req, res) => {
  if (!req.body || !req.body.name) {
    return res.status(400).json({ error: 'name is required' });
  }
  res.status(201).json({ created: req.body });
});

app.listen(3000, () => {
  console.log('Server running on http://localhost:3000');
});
