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
  return { pts, bar: { w: 0, b: 0 }, off: { w: 0, b: 0 }, turn: 'w', dice: [], winner: null };
}

function legalMoves(g, p) {
  const sign = p === 'w' ? 1 : -1;
  const dir = p === 'w' ? -1 : 1;
  const moves = [];
  const open = i => g.pts[i] * sign > -2;
  const home = i => (p === 'w' ? i <= 5 : i >= 18);
  const allHome = g.bar[p] === 0 && g.pts.every((c, i) => c * sign <= 0 || home(i));
  for (const d of new Set(g.dice)) {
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
        if (d === dist) {
          moves.push({ from: i, to: 'off', die: d });
        } else if (d > dist) {
          const farther = g.pts.some((c, j) => c * sign > 0 && (p === 'w' ? j > i : j < i));
          if (!farther) moves.push({ from: i, to: 'off', die: d });
        }
      }
    }
  }
  return moves;
}

function roll(g) {
  const a = 1 + Math.floor(Math.random() * 6);
  const b = 1 + Math.floor(Math.random() * 6);
  g.dice = a === b ? [a, a, a, a] : [a, b];
}

function startTurn(g) {
  roll(g);
  if (legalMoves(g, g.turn).length === 0) endTurn(g); // no move possible: pass
}

function endTurn(g) {
  g.turn = g.turn === 'w' ? 'b' : 'w';
  startTurn(g);
}

function applyMove(g, p, m) {
  const sign = p === 'w' ? 1 : -1;
  const other = p === 'w' ? 'b' : 'w';
  if (m.from === 'bar') g.bar[p]--; else g.pts[m.from] -= sign;
  if (m.to === 'off') {
    g.off[p]++;
  } else {
    if (g.pts[m.to] * sign === -1) { g.pts[m.to] = 0; g.bar[other]++; } // hit
    g.pts[m.to] += sign;
  }
  g.dice.splice(g.dice.indexOf(m.die), 1);
  if (g.off[p] === 15) { g.winner = p; g.dice = []; return; }
  if (g.dice.length === 0 || legalMoves(g, p).length === 0) endTurn(g);
}

const rooms = {};

function broadcast(id) {
  const r = rooms[id];
  for (const s of r.socks) {
    const you = s.data.color;
    const mine = r.started && !r.game.winner && you === r.game.turn;
    s.emit('state', {
      game: r.game,
      you,
      full: !!(r.players.w && r.players.b),
      legal: mine ? legalMoves(r.game, you) : []
    });
  }
}

io.on('connection', socket => {
  socket.on('join', ({ room, token }) => {
    const r = rooms[room] || (rooms[room] = {
      game: newGame(), players: { w: null, b: null }, socks: new Set(), started: false
    });
    let color = ['w', 'b'].find(c => r.players[c] === token);
    if (!color) {
      color = ['w', 'b'].find(c => !r.players[c]);
      if (color) r.players[color] = token;
    }
    socket.join(room);
    socket.data = { room, color: color || null }; // null means spectator
    r.socks.add(socket);
    if (!r.started && r.players.w && r.players.b) {
      r.started = true;
      startTurn(r.game);
    }
    broadcast(room);
  });

  socket.on('move', m => {
    const { room, color } = socket.data || {};
    const r = rooms[room];
    if (!r || !r.started || r.game.winner || color !== r.game.turn) return;
    const ok = legalMoves(r.game, color)
      .find(x => x.from === m.from && x.to === m.to && x.die === m.die);
    if (!ok) return;
    applyMove(r.game, color, ok);
    broadcast(room);
  });

  socket.on('disconnect', () => {
    const r = rooms[(socket.data || {}).room];
    if (r) r.socks.delete(socket);
  });
});

server.listen(process.env.PORT || 3000, () => console.log('Running on port 3000'));