const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.redirect('/r/' + crypto.randomBytes(3).toString('hex')));
app.get('/r/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'game.html')));

// Board: 24 points, index 0..23. White is positive and moves toward index 0.
// Black is negative and moves toward index 23.
function newGame() {
  const pts = Array(24).fill(0);
  pts[23] = 2; pts[12] = 5; pts[7] = 3; pts[5] = 5;
  pts[0] = -2; pts[11] = -5; pts[16] = -3; pts[18] = -5;
  return { pts, bar: { w: 0, b: 0 }, off: { w: 0, b: 0 }, turn: 'w',
           dice: [], rolled: false, blocked: false, winner: null };
}

// Moves that use exactly one die
function legalMoves(g, p) {
  if (!g.rolled || g.winner) return [];
  const sign = p === 'w' ? 1 : -1;
  const dir = p === 'w' ? -1 : 1;
  const moves = [];
  const open = i => g.pts[i] * sign > -2;
  const home = i => (p === 'w' ? i <= 5 : i >= 18);
  const allHome = g.bar[p] === 0 && g.pts.every((c, i) => c * sign <= 0 || home(i));
  for (const d of new Set(g.dice.filter(x => !x.used).map(x => x.v))) {
    if (g.bar[p] > 0) {
      const to = p === 'w' ? 24 - d : d - 1;
      if (open(to)) moves.push({ from: 'bar', to, die: d });
      continue;
    }
    for (let i = 0; i < 24; i++) {
      if (g.pts[i] * sign <= 0) continue;
      const to = i + dir * d;
      if (to >= 0 && to < 24) {
        if (open(to)) moves.push({ from: i, to, die: d });
      } else if (allHome) {
        const dist = p === 'w' ? i + 1 : 24 - i;
        const farther = g.pts.some((c, j) => c * sign > 0 && (p === 'w' ? j > i : j < i));
        if (d === dist || (d > dist && !farther)) moves.push({ from: i, to: 'off', die: d });
      }
    }
  }
  return moves;
}

function step(g, p, m) {
  const sign = p === 'w' ? 1 : -1;
  const other = p === 'w' ? 'b' : 'w';
  let hit = false;
  if (m.from === 'bar') g.bar[p]--; else g.pts[m.from] -= sign;
  if (m.to === 'off') {
    g.off[p]++;
  } else {
    if (g.pts[m.to] * sign === -1) { g.pts[m.to] = 0; g.bar[other]++; hit = true; }
    g.pts[m.to] += sign;
  }
  g.dice.find(x => !x.used && x.v === m.die).used = true;
  if (g.off[p] === 15) g.winner = p;
  return hit;
}

// Every place one checker can reach, using one or more dice in a row.
// Prefers the fewest dice, then the fewest hits.
function allPaths(g, p) {
  const best = new Map();
  function walk(state, start, cur, steps, hits) {
    for (const m of legalMoves(state, p).filter(x => x.from === cur)) {
      const next = structuredClone(state);
      const h = hits + (step(next, p, m) ? 1 : 0);
      const list = [...steps, m];
      const key = start + '>' + m.to;
      const old = best.get(key);
      if (!old || list.length < old.steps.length || (list.length === old.steps.length && h < old.hits)) {
        best.set(key, { from: start, to: m.to, steps: list, hits: h });
      }
      if (m.to !== 'off') walk(next, start, m.to, list, h);
    }
  }
  for (const from of new Set(legalMoves(g, p).map(m => m.from))) walk(g, from, from, [], 0);
  return [...best.values()];
}

function endTurn(g) {
  g.turn = g.turn === 'w' ? 'b' : 'w';
  g.rolled = false;
  g.blocked = false; // the old dice stay visible until the next roll
}

const rooms = {};

function broadcast(id) {
  const r = rooms[id];
  for (const s of r.socks) {
    const you = s.data.color;
    const mine = r.started && you === r.game.turn;
    s.emit('state', {
      game: r.game,
      you,
      full: !!(r.players.w && r.players.b),
      canUndo: mine && !r.game.winner && !!r.history?.length,
      canEnd: mine && r.game.rolled && !r.game.blocked && !r.game.winner && legalMoves(r.game, you).length === 0,
      legal: mine ? allPaths(r.game, you).map(m => ({ from: m.from, to: m.to })) : []
    });
  }
}

// If no move is possible, show the dice for a moment, then pass the turn
function checkTurn(id) {
  const g = rooms[id].game;
  if (g.winner || legalMoves(g, g.turn).length > 0) return;
  g.blocked = true;
  setTimeout(() => { endTurn(g); broadcast(id); }, 2500);
}

io.on('connection', socket => {
  socket.on('join', ({ room, token }) => {
    const r = rooms[room] || (rooms[room] = {
      game: newGame(), players: { w: null, b: null }, socks: new Set(), started: false
    });
    let color = ['b', 'w'].find(c => r.players[c] === token);
    if (!color) {
      color = ['b', 'w'].find(c => !r.players[c]); // first to join is black
      if (color) r.players[color] = token;
    }
    socket.join(room);
    socket.data = { room, color: color || null }; // null means spectator
    r.socks.add(socket);
    if (r.players.w && r.players.b) r.started = true;
    broadcast(room);
  });

  socket.on('roll', () => {
    const { room, color } = socket.data || {};
    const r = rooms[room];
    if (!r || !r.started || r.game.winner || r.game.rolled || color !== r.game.turn) return;
    const a = crypto.randomInt(1, 7);
    const b = crypto.randomInt(1, 7);
    r.game.dice = (a === b ? [a, a, a, a] : [a, b]).map(v => ({ v, used: false }));
    r.game.rolled = true;
    r.history = [];
    checkTurn(room);
    broadcast(room);
  });

  socket.on('move', msg => {
    const { room, color } = socket.data || {};
    const r = rooms[room];
    if (!r || !r.started || !msg || color !== r.game.turn) return;
    const path = allPaths(r.game, color).find(x => x.from === msg.from && x.to === msg.to);
    if (!path) return;
    r.history.push(structuredClone(r.game));
    for (const m of path.steps) step(r.game, color, m);
    broadcast(room);
  });

  socket.on('undo', () => {
    const { room, color } = socket.data || {};
    const r = rooms[room];
    if (!r || color !== r.game.turn || r.game.winner || !r.history?.length) return;
    r.game = r.history.pop();
    broadcast(room);
  });

  socket.on('end', () => {
    const { room, color } = socket.data || {};
    const r = rooms[room];
    if (!r || color !== r.game.turn || !r.game.rolled || r.game.blocked || r.game.winner) return;
    if (legalMoves(r.game, color).length > 0) return;
    endTurn(r.game);
    r.history = [];
    broadcast(room);
  });

  socket.on('disconnect', () => {
    const r = rooms[(socket.data || {}).room];
    if (r) r.socks.delete(socket);
  });
});

server.listen(process.env.PORT || 3000, () => console.log('Running on port 3000'));