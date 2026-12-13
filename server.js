'use strict';
// Kaali ki Rani — multiplayer server. No dependencies: `node server.js`.
// Players get live updates over Server-Sent Events and send moves with POST /api/action.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Room, GameError } = require('./game');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const rooms = new Map(); // code -> { room, clients: Set<{pid,res}> }

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O
function newCode() {
  let code;
  do { code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); } while (rooms.has(code));
  return code;
}

function createRoom() {
  const code = newCode();
  const entry = { clients: new Set(), botTimer: null };
  entry.room = new Room(code, () => broadcast(entry));
  rooms.set(code, entry);
  return entry;
}

function send(res, view) {
  res.write(`data: ${JSON.stringify(view)}\n\n`);
}

function broadcast(entry) {
  for (const c of entry.clients) send(c.res, entry.room.view(c.pid));
  scheduleBots(entry);
}

// Bots, and players who left mid-hand, move automatically after a short pause.
function scheduleBots(entry) {
  if (entry.botTimer) return;
  const room = entry.room;
  const who = room.needsAuto();
  if (!who) return;
  const trickJustEnded = room.phase === 'playing' && room.hand.trick.length === 0 && room.hand.lastTrick;
  const delay = trickJustEnded ? 1800 : 900 + Math.random() * 500;
  entry.botTimer = setTimeout(() => {
    entry.botTimer = null;
    if (room.needsAuto() !== who) return scheduleBots(entry);
    try { room.act(who, room.botMove(who)); } catch (e) { console.error('bot error', e); }
  }, delay);
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e5) { reject(new Error('too big')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
  });
}

function auth(code, token) {
  const entry = rooms.get(String(code || '').toUpperCase());
  if (!entry) return {};
  const player = entry.room.players.find((p) => p.token === token);
  return { entry, player };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'POST' && url.pathname === '/api/create') {
      const body = await readBody(req);
      const entry = createRoom();
      const p = entry.room.addPlayer(body.name);
      return json(res, 200, { code: entry.room.code, token: p.token });
    }

    if (req.method === 'POST' && url.pathname === '/api/join') {
      const body = await readBody(req);
      const code = String(body.code || '').toUpperCase().trim();
      const entry = rooms.get(code);
      if (!entry) return json(res, 404, { error: `No room called ${code || '(blank)'}. Check the code?` });
      if (entry.room.phase === 'gameOver') return json(res, 400, { error: 'That game just ended — ask the host to start a new one, then join.' });
      const p = entry.room.addPlayer(body.name);
      broadcast(entry);
      return json(res, 200, { code, token: p.token });
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      const { entry, player } = auth(url.searchParams.get('code'), url.searchParams.get('token'));
      if (!entry || !player || player.status === 'left') return json(res, 404, { error: 'gone' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      const client = { pid: player.id, res };
      entry.clients.add(client);
      player.conns++;
      broadcast(entry);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => {
        clearInterval(ping);
        entry.clients.delete(client);
        player.conns = Math.max(0, player.conns - 1);
        broadcast(entry);
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/action') {
      const body = await readBody(req);
      const { entry, player } = auth(body.code, body.token);
      if (!entry || !player) return json(res, 404, { error: 'Room or player not found.' });
      try {
        entry.room.act(player.id, body);
      } catch (e) {
        if (e instanceof GameError) return json(res, 400, { error: e.message });
        throw e;
      }
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/check') {
      const { entry, player } = auth(url.searchParams.get('code'), url.searchParams.get('token'));
      return json(res, entry && player && player.status !== 'left' ? 200 : 404, { ok: !!(entry && player) });
    }

    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true, rooms: rooms.size });
    if (req.method === 'GET') return serveStatic(req, res, url.pathname);
    res.writeHead(405); res.end();
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Server error.' });
  }
});

// Forget rooms nobody has touched for 12 hours.
setInterval(() => {
  const cutoff = Date.now() - 12 * 3600e3;
  for (const [code, entry] of rooms) if (entry.room.touched < cutoff && entry.clients.size === 0) rooms.delete(code);
}, 10 * 60e3).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  ♠ Kaali ki Rani is running\n`);
  console.log(`  This computer:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log(`  Same Wi-Fi:      http://${i.address}:${PORT}`);
  console.log('');
});
