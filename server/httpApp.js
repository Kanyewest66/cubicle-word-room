import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GameError } from './engine.js';
import { RoomStore } from './roomStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function createAppServer(store = new RoomStore()) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      // Health check for cloud platforms
      if (req.method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, { ok: true, rooms: store.rooms.size });
      }

      if (pathname.startsWith('/api/')) {
        return await handleApi(req, res, url, store);
      }

      return serveStatic(req, res, pathname);
    } catch (err) {
      if (err instanceof GameError) {
        return sendJson(res, err.status || 400, {
          error: err.message,
          code: err.code,
        });
      }
      console.error('[server error]', err);
      return sendJson(res, 500, { error: '服务器开小差了，请稍后重试', code: 'INTERNAL_ERROR' });
    }
  });

  server.roomStore = store;
  return server;
}

async function handleApi(req, res, url, store) {
  const { pathname } = url;
  const method = req.method || 'GET';

  // POST /api/rooms -> create room
  if (method === 'POST' && pathname === '/api/rooms') {
    const body = await readJsonBody(req);
    const result = store.createRoom(body.nickname);
    return sendJson(res, 201, result);
  }

  // Match /api/rooms/:code/...
  const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})(?:\/([a-z-]+))?$/);
  if (!roomMatch) {
    return sendJson(res, 404, { error: '接口不存在', code: 'NOT_FOUND' });
  }

  const code = roomMatch[1].toUpperCase();
  const action = roomMatch[2] || '';

  // GET /api/rooms/:code -> peek room info before joining
  if (method === 'GET' && !action) {
    return sendJson(res, 200, store.peekRoom(code));
  }

  // POST /api/rooms/:code/join
  if (method === 'POST' && action === 'join') {
    const body = await readJsonBody(req);
    const result = store.joinRoom(code, body.nickname);
    return sendJson(res, 200, result);
  }

  // Authenticated endpoints below
  const token = extractToken(req, url);

  // GET /api/rooms/:code/state (polling fallback & initial sync)
  if (method === 'GET' && action === 'state') {
    const state = store.getState(code, token);
    return sendJson(res, 200, state);
  }

  // GET /api/rooms/:code/events (SSE real-time stream)
  if (method === 'GET' && action === 'events') {
    // Validate first before flushing SSE headers
    store.getState(code, token);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const sendEvent = (event, payload) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const closeStream = () => {
      if (!res.writableEnded) res.end();
    };

    const unsubscribe = store.subscribe(code, token, sendEvent, closeStream);

    const heartbeat = setInterval(() => {
      if (res.writableEnded) return;
      res.write(`event: ping\ndata: ${Date.now()}\n\n`);
    }, 15_000);
    if (heartbeat.unref) heartbeat.unref();

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return;
  }

  // POST /api/rooms/:code/word
  if (method === 'POST' && action === 'word') {
    const body = await readJsonBody(req);
    const result = store.submitWord(code, token, body.word);
    return sendJson(res, 200, result);
  }

  // POST /api/rooms/:code/reason
  if (method === 'POST' && action === 'reason') {
    const body = await readJsonBody(req);
    const result = store.saveReason(code, token, body.roundIndex, body.reason);
    return sendJson(res, 200, result);
  }

  // POST /api/rooms/:code/next
  if (method === 'POST' && action === 'next') {
    const body = await readJsonBody(req);
    const result = store.readyNext(code, token, body.reason);
    return sendJson(res, 200, result);
  }

  // POST /api/rooms/:code/again
  if (method === 'POST' && action === 'again') {
    const result = store.playAgain(code, token);
    return sendJson(res, 200, result);
  }

  return sendJson(res, 404, { error: '接口不存在', code: 'NOT_FOUND' });
}

function extractToken(req, url) {
  const headerToken = req.headers['x-player-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const queryToken = url.searchParams.get('token');
  return queryToken ? queryToken.trim() : '';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 32 * 1024) {
        reject(new GameError('请求体过大', 'PAYLOAD_TOO_LARGE', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(JSON.parse(raw));
      } catch {
        reject(new GameError('请求数据格式错误', 'BAD_JSON', 400));
      }
    });
    req.on('error', () => reject(new GameError('读取请求失败', 'READ_ERROR', 400)));
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  let target = pathname === '/' ? '/index.html' : pathname;
  try {
    target = decodeURIComponent(target);
  } catch {
    return sendJson(res, 400, { error: 'Bad URL' });
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${target}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback to index.html for invite links
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(filePath).pipe(res);
}
