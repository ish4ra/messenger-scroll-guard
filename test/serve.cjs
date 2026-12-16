'use strict';
// Tiny static server for the test harness. Every path serves harness.html, so
// chat URLs such as /t/1 work, except /messenger-scroll-guard.user.js.
//
//   npm run serve   then open the printed URL
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const HARNESS = path.join(__dirname, 'harness.html');
const SCRIPT = path.join(ROOT, 'messenger-scroll-guard.user.js');

function startServer(port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const isScript = url.pathname === '/messenger-scroll-guard.user.js';
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    fs.readFile(isScript ? SCRIPT : HARNESS, (err, body) => {
      if (err) {
        res.writeHead(500).end(String(err));
        return;
      }
      res.writeHead(200, {
        'content-type': isScript ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(body);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (require.main === module) {
  startServer(Number(process.env.PORT) || 8377).then((server) => {
    const { port } = server.address();
    console.log(`Harness with the guard:    http://localhost:${port}/t/1?mode=scrollTop&inject=1`);
    console.log(`Harness without the guard: http://localhost:${port}/t/1?mode=scrollTop`);
    console.log('Modes: scrollTop smooth intoView focus rerender remount stick reload all  (+ &reverse=1, &nocomp=1)');
  });
}

module.exports = { startServer };
