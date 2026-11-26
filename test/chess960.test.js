// Chess960 support: the script's own board logic (castling rights as file letters, castling as king-takes-rook) checked against
// Stockfish as the oracle. Random 960 starting positions are played out with random legal moves (the legal moves come from
// `go perft 1`); after every move the script's stepFEN must agree with Stockfish's own FEN (`d`) on placement, side, castling
// rights and both clocks, every legal move must pass plausibleMove, and the history check and FEN validator must accept it.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { load } = require('./harness.js');
const { T } = load(path.join(__dirname, '..', 'evilfish.user.js'));

let bad = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => console.log('ok   ' + name), e => { bad++; console.log('FAIL ' + name + ': ' + (e.message || e)); });
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };

// the 960 starting position with the given index source: bishops on opposite colours, then queen, knights, and R K R
function startFEN960(r) {
  const files = 'abcdefgh', back = Array(8).fill(null);
  back[[1, 3, 5, 7][Math.floor(r() * 4)]] = 'B';
  back[[0, 2, 4, 6][Math.floor(r() * 4)]] = 'B';
  const free = () => back.map((p, i) => (p ? -1 : i)).filter(i => i >= 0);
  let f = free(); back[f.splice(Math.floor(r() * f.length), 1)[0]] = 'Q';
  f = free(); back[f.splice(Math.floor(r() * f.length), 1)[0]] = 'N';
  f = free(); back[f.splice(Math.floor(r() * f.length), 1)[0]] = 'N';
  f = free(); back[f[0]] = 'R'; back[f[1]] = 'K'; back[f[2]] = 'R';
  const rank1 = back.join('');
  const rookFiles = back.map((p, i) => (p === 'R' ? files[i] : null)).filter(Boolean).reverse();     // king side first
  const rights = rookFiles.map(x => x.toUpperCase()).join('') + rookFiles.join('');
  return `${rank1.toLowerCase()}/pppppppp/8/8/8/8/PPPPPPPP/${rank1} w ${rights} - 0 1`;
}

class Engine {
  constructor() {
    this.p = spawn(process.execPath, ['--no-warnings', path.join(__dirname, '..', 'node_modules', 'stockfish', 'bin', 'stockfish-19-single.js')], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.buf = ''; this.waiters = [];
    this.p.stdout.on('data', d => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); for (const w of this.waiters.slice()) w(l); } });
  }
  send(c) { this.p.stdin.write(c + '\n'); }
  collect(test) { return new Promise(r => { const out = []; const w = l => { out.push(l); if (test(l)) { this.waiters.splice(this.waiters.indexOf(w), 1); r(out); } }; this.waiters.push(w); }); }
  async init() { this.send('uci'); await this.collect(l => l === 'uciok'); this.send('setoption name UCI_Chess960 value true'); this.send('isready'); await this.collect(l => l === 'readyok'); }
  async legal(start, moves) {                          // the legal moves of the position after `moves`, castling as king-takes-rook
    this.send(`position fen ${start}` + (moves.length ? ' moves ' + moves.join(' ') : '')); this.send('go perft 1');
    return (await this.collect(l => l.startsWith('Nodes searched'))).filter(l => /^[a-h][1-8][a-h][1-8][qrbn]?: \d+$/.test(l)).map(l => l.split(':')[0]);
  }
  async fen(start, moves) {
    this.send(`position fen ${start}` + (moves.length ? ' moves ' + moves.join(' ') : '')); this.send('d');
    return (await this.collect(l => l.startsWith('Checkers'))).find(l => l.startsWith('Fen: ')).slice(5);
  }
  quit() { try { this.send('quit'); this.p.kill(); } catch (e) {} }
}

(async () => {
  // ── conventions ──
  await t('sortRights: standard order, then 960 letters (white first, king side first)', () => {
    assert.strictEqual(T.sortRights('qkQK'), 'KQkq');
    assert.strictEqual(T.sortRights('dHhD'), 'HDhd');
    assert.strictEqual(T.sortRights('-'), '-');
    assert.strictEqual(T.sortRights(''), '-');
  });
  await t('legalCastlingRights keeps a file-letter right only while its rook stands there', () => {
    assert.strictEqual(T.legalCastlingRights('nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRBNKR', 'HDhd'), 'HDhd');
    assert.strictEqual(T.legalCastlingRights('nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQ1BNKR', 'HDhd'), 'Hhd', 'the d1 rook is gone');
    assert.strictEqual(T.legalCastlingRights('nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRBNK1', 'HDhd'), 'Dhd', 'the h1 rook is gone');
    assert.strictEqual(T.legalCastlingRights('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR', 'KQkq'), 'KQkq', 'standard unchanged');
  });
  await t('a standard game never accepts king-takes-rook; its castling is e1g1', () => {
    const fen = 'rnbqk2r/pppp1ppp/5n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    assert.ok(T.plausibleMove(fen, 'e1g1'));
    assert.ok(!T.plausibleMove(fen, 'e1h1'), 'e1h1 is not a move in standard chess');
    const b = T.boardFromPlacement(fen.split(' ')[0]); T.applyMove(b, 'e1g1');
    assert.strictEqual(b.g1, 'K'); assert.strictEqual(b.f1, 'R'); assert.ok(!b.h1 && !b.e1);
  });
  await t('960 castling with the king staying on its square (g1, rook h1) and with the rook staying (d1)', () => {
    const fen = 'nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRB1KR w HDhd - 0 1';
    assert.ok(T.plausibleMove(fen, 'g1h1'));
    assert.strictEqual(T.stepFEN(fen, 'g1h1'), 'nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRBRK1 b hd - 1 1');
    const q = 'nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/N2RBBKR w HDhd - 0 1';
    assert.ok(T.plausibleMove(q, 'g1d1'), 'queen side: the king goes to c1, the rook stays on d1');
    const b = T.boardFromPlacement(q.split(' ')[0]); T.applyMove(b, 'g1d1');
    assert.strictEqual(b.c1, 'K'); assert.strictEqual(b.d1, 'R'); assert.ok(!b.g1);
  });
  await t('castling is not a capture for pacing, and counts as castling for human-like play', () => {
    const b = T.boardFromPlacement('nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRB1KR');
    assert.ok(T.isCastleMove(b, 'g1h1')); assert.ok(!T.isCastleMove(b, 'g1f1'));
    assert.strictEqual(T.moveKind({ fen: 'nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRB1KR w HDhd - 0 1', moves: [] }, { move: 'g1h1' }), 'quiet');
  });
  await t('has960Rights: file letters mark a 960 position, KQkq and - do not', () => {
    assert.ok(T.has960Rights('nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRBNKR w HDhd - 0 1'));
    assert.ok(!T.has960Rights('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'));
    assert.ok(!T.has960Rights('8/8/8/8/8/8/8/K6k w - - 0 1'));
  });

  // ── Stockfish as the oracle ──
  const E = new Engine(); await E.init();
  const r = rng(960);
  let plies = 0, castles = 0, castlesPlayed = 0, games = 0, rightsLost = 0;
  const problems = [];
  const GAMES = 60, MAXPLY = 70;
  for (let g = 0; g < GAMES; g++) {
    const start = startFEN960(r);
    let mine = start; const moves = [];
    for (let ply = 0; ply < MAXPLY; ply++) {
      const legal = await E.legal(start, moves);
      if (!legal.length) break;
      for (const m of legal) {
        if (!T.plausibleMove(mine, m)) problems.push(`not plausible: ${m} in ${mine}`);
        if (T.isCastle960(T.boardFromPlacement(mine.split(' ')[0]), m)) castles++;
      }
      const m = legal[Math.floor(r() * legal.length)];
      if (T.isCastle960(T.boardFromPlacement(mine.split(' ')[0]), m)) castlesPlayed++;
      moves.push(m);
      mine = T.stepFEN(mine, m);
      const theirs = await E.fen(start, moves);
      const head = f => { const p = f.split(' '); return [p[0], p[1], T.sortRights(p[2]), p[4], p[5]].join(' '); };
      if (head(mine) !== head(theirs)) { problems.push(`after ${moves.join(' ')} from ${start}\n   mine   ${mine}\n   theirs ${theirs}`); break; }
      if (!T.isValidFEN(theirs)) problems.push(`isValidFEN rejects Stockfish's own FEN: ${theirs}`);
      if (theirs.split(' ')[2].length < start.split(' ')[2].length) rightsLost++;
      plies++;
      if (problems.length > 6) break;
    }
    if (!T.historyConsistent(start, moves, await E.fen(start, moves))) problems.push(`historyConsistent false for ${start} + ${moves.join(' ')}`);
    games++;
    if (problems.length > 6) break;
  }
  E.quit();
  await t(`${games} random 960 games, ${plies} plies: stepFEN agrees with Stockfish on placement, side, castling rights and clocks`, () => assert.deepStrictEqual(problems.slice(0, 4), []));
  // legal castling options are checked against plausibleMove at every position; castling moves that were PLAYED are checked by stepFEN
  await t(`castling was actually exercised (${castles} legal castling options seen, ${castlesPlayed} played; rights lost in ${rightsLost} plies)`, () => { assert.ok(castles >= 25, 'castling options: ' + castles); assert.ok(castlesPlayed >= 10, 'castling moves played: ' + castlesPlayed); assert.ok(rightsLost >= 40); });

  console.log(bad ? bad + ' FAILED' : 'all passed');
  process.exit(bad ? 1 : 0);
})();
