// Regression tests for the problems an independent review found in 4.4.0 (each was reproduced before it was fixed):
//   1. a 960 game, then a standard game on an engine the page takes over: the engine stayed in Chess960 mode and died on the first
//      castling move of the standard game
//   2. sessions whose engine died were never removed and kept counting towards the limit; an engine that exits at once crashed the bridge
//   3. a result with no usable move marked the position answered, so the script never searched it again
//   4. a duplicated tab (it inherits sessionStorage) took over the engine of a tab that was still playing
//   5. session ids restarted at 1 with the bridge, so an old client's id reached somebody else's new session
//   6. a dead engine behind a live bridge was not noticed while idle
// Uses the native engine when there is one (the WASM build with EF_BRIDGE_WASM=1), two threads and a small hash.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load } = require('./harness.js');

const root = path.join(__dirname, '..');
const FILE = process.env.EF_TEST_SCRIPT || path.join(root, 'evilfish.user.js');         // EF_TEST_SCRIPT / EF_TEST_BRIDGE: run against another build (to see these tests fail on the old one)
const BRIDGE = process.env.EF_TEST_BRIDGE || path.join(root, 'tools', 'bridge', 'evilfish-bridge.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WASM = process.env.EF_BRIDGE_WASM ? ['--wasm'] : [];
let bad = 0;
const ok = (name, cond, extra = '') => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : ' ' + extra)); if (!cond) bad++; };
const port = () => 20000 + Math.floor(Math.random() * 30000);

const call = (P, method, p, body) => new Promise((resolve, reject) => {
  const req = http.request(`http://127.0.0.1:${P}` + p, { method, headers: { 'X-Evilfish': '1' } }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d })); });
  req.on('error', reject); if (body) req.write(body); req.end();
});
function bridge(P, extra = []) {
  const b = spawn(process.execPath, [BRIDGE, '--port', String(P), '--threads', '2', '--hash', '32'].concat(extra), { stdio: ['ignore', 'pipe', 'pipe'] });
  b.log = ''; b.stdout.on('data', d => b.log += d); b.stderr.on('data', d => b.log += d);
  b.exited = null; b.on('exit', (code, sig) => { b.exited = { code, sig }; });
  return b;
}
async function up(P) { for (let i = 0; i < 60; i++) { try { if ((await call(P, 'GET', '/hello')).status === 200) return true; } catch (e) {} await sleep(100); } return false; }

// A GM_xmlhttpRequest like Tampermonkey's (one request at a time, abortable) and a sessionStorage per "tab"
function gmFor(P) {
  const queue = []; let running = false;
  const pump = () => { if (running || !queue.length) return; const j = queue.shift(); running = true; const ctl = new AbortController(); j.ctl = ctl;
    fetch(j.o.url, { method: j.o.method, headers: j.o.headers, body: j.o.data, signal: ctl.signal }).then(async r => { j.o.onload({ status: r.status, responseText: await r.text() }); running = false; pump(); })
      .catch(() => { if (j.aborted) j.o.onabort && j.o.onabort(); else j.o.onerror(); running = false; pump(); }); };
  return { GM_getValue: k => (k === 'eni-bridge' ? `http://127.0.0.1:${P}` : undefined), GM_setValue() {},
    GM_xmlhttpRequest: o => { const j = { o, aborted: false }; queue.push(j); pump(); return { abort: () => { j.aborted = true; if (j.ctl) j.ctl.abort(); else o.onabort && o.onabort(); } }; } };
}
const storage = map => ({ getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) });
const page = (P, map) => load(FILE, Object.assign(gmFor(P), { sessionStorage: storage(map), BroadcastChannel }));

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const F960 = 'nbqrbnkr/pppppppp/8/8/8/8/PPPPPPPP/NBQRB1KR w HDhd - 0 1';
async function ready(E) { for (let i = 0; i < 150 && !E.ready; i++) await sleep(100); return E.ready; }
async function answer(p, E, st, ms = 300, lines = 1) {
  const j = p.T.makeJob(st, { ponder: true }); j.movetime = ms; j.multiPV = lines;
  E.ponderResults.clear(); p.T.requestSearch(j);
  for (let i = 0; i < 80 && !E.ponderResults.has(st.fen) && !E.dead; i++) await sleep(100);
  return E.ponderResults.get(st.fen);
}
const castled = (T) => { const moves = 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1g1'.split(' '); let fen = START; for (const m of moves) fen = T.stepFEN(fen, m); return { fen, startFEN: START, moves, atEnd: true, variant: 'chess' }; };

(async () => {
  // ── 1. a 960 game, then a standard game on an engine the page takes over ──
  {
    const P = port(), b = bridge(P, WASM); await up(P);
    const map1 = new Map();
    const p1 = page(P, map1); await p1.T.probeBridge();
    const E1 = await p1.T.startWorker('bridge', 'active'); await ready(E1);
    const l960 = await answer(p1, E1, { fen: F960, startFEN: F960, moves: [], atEnd: true, variant: 'chess960' });
    ok('1. a 960 job is answered and puts the engine in Chess960 mode', !!l960 && E1.chess960 === true);
    E1.worker.channel && E1.worker.channel.close();                              // the page is gone (reloaded), its session is left behind
    const p2 = page(P, new Map(map1)); await p2.T.probeBridge();               // the tab navigates to a standard game, same sessionStorage
    const E2 = await p2.T.startWorker('bridge', 'active'); await ready(E2);
    ok('1. the new page took over the running engine (no start-up)', /adopted a running engine/.test(b.log));
    const st = castled(p2.T);
    const lStd = await answer(p2, E2, st);
    ok('1. a standard game with a castling move in its history is answered on the taken-over engine', !!lStd && lStd.length === 1 && p2.T.plausibleMove(st.fen, lStd[0].move), `${JSON.stringify(lStd)} ${b.log.split('\n').slice(-3).join(' | ')}`);
    ok('1. the engine did not exit', !/engine exited/.test(b.log) && E2.chess960 === false);
    // the bridge alone resets the mode too, whatever the client does
    const raw = JSON.parse((await call(P, 'POST', '/session', '')).body).id;
    await call(P, 'POST', `/x?s=${raw}&since=0`, 'uci\nisready');
    await call(P, 'POST', `/x?s=${raw}&since=0`, 'setoption name UCI_Chess960 value true\nisready');
    await sleep(500);
    const again = JSON.parse((await call(P, 'POST', `/session?adopt=${raw}`, '')).body).id;
    let seq = 0, got = [];
    await call(P, 'POST', `/x?s=${again}&since=0`, `position fen ${START} moves e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1g1\ngo depth 4`);
    for (let i = 0; i < 60 && !got.some(l => l.startsWith('bestmove')); i++) { const r = JSON.parse((await call(P, 'POST', `/x?s=${again}&since=${seq}`, '')).body); seq = r.seq; got.push(...r.lines); }
    ok('1. the bridge resets Chess960 itself when it hands an engine over', got.some(l => l.startsWith('bestmove')), JSON.stringify(got.slice(-3)));
    b.kill('SIGTERM');
  }

  // ── 2. dead sessions and an engine that exits at once ──
  {
    const fake = path.join(os.tmpdir(), `ef-fake-engine-${process.pid}.sh`);
    fs.writeFileSync(fake, '#!/bin/sh\nread x\nexit 1\n', { mode: 0o755 });
    const P = port(), b = bridge(P, ['--engine', fake, '--sessions', '2', '--dead-ttl', '1500']); await up(P);
    const ids = [];
    for (let i = 0; i < 2; i++) { ids.push(JSON.parse((await call(P, 'POST', '/session', '')).body).id); await call(P, 'POST', `/x?s=${ids[i]}&since=0`, 'uci'); }
    await sleep(700);
    const ping = JSON.parse((await call(P, 'GET', `/ping?s=${ids[0]}`)).body);
    ok('2. a session whose engine died tells its client (dead: true)', ping.dead === true);
    ok('2. dead sessions do not count against the limit: a third session is allowed', (await call(P, 'POST', '/session', '')).status === 200);
    await sleep(2200);
    ok('2. a dead session is forgotten after its time to live', (await call(P, 'GET', `/ping?s=${ids[0]}`)).status === 404);
    b.kill('SIGTERM');
    const P2 = port(), c = bridge(P2, ['--engine', '/bin/true']); await up(P2);
    const r = await call(P2, 'POST', '/session', ''); await sleep(1200);
    ok('2. an engine that exits before reading anything does not crash the bridge (EPIPE)', r.status === 200 && c.exited === null && (await call(P2, 'GET', '/hello')).status === 200, JSON.stringify(c.exited) + c.log.slice(-200));
    c.kill('SIGTERM'); fs.unlinkSync(fake);
  }

  // ── 3. an unusable result must not freeze the position ──
  {
    const { T, ef } = load(FILE);
    const fenMid = 'r3k2r/ppp2ppp/2n5/3q4/8/2N2N2/PPP2PPP/R2QK2R w KQkq - 0 10';
    ef.pos = { fen: fenMid, startFEN: fenMid, moves: [], atEnd: true, over: false, mode: 'playing', playingAs: 'w', variant: 'chess', source: 'api', sig: 'x' };
    const sent = [];
    const mkE = () => ({ kind: 'lite', ready: true, state: 'idle', next: null, job: null, dead: false, pv: {}, last: {}, hist: [], worker: { postMessage: c => sent.push(c) },
      ponderResults: new Map(), ponderQueue: [], ponderIdx: 0, ponderPlan: [], ponderBase: '', multiPV: 3, newGame: false, strengthDirty: false, chess960: false });
    const E = mkE(); ef.eng = E;
    const job = T.makeJob(ef.pos);
    T.handleResult(E, job, 'bestmove e1h1 ponder e7e5');                         // a move the script cannot use, no other line
    ok('3. the first unusable result starts another search, from the FEN alone, and does not mark the position answered', ef.top3FEN !== fenMid && sent.some(c => c === `position fen ${fenMid}`) && E.state === 'searching', JSON.stringify(sent));
    E.state = 'idle'; E.job = null; sent.length = 0;
    T.handleResult(E, Object.assign({}, job, { retried: true }), 'bestmove e1h1');
    ok('3. the second one throws the engine away and starts a fresh one', E.dead === true && ef.eng === null && ef.top3FEN !== fenMid);
    const E3 = mkE(); ef.eng = E3; sent.length = 0;
    T.handleResult(E3, job, 'bestmove e1h1');
    ok('3. a third time it stops (status says so) instead of looping, and the position is marked answered', ef.top3FEN === fenMid && /no usable move/.test(ef.status));
    // a normal result is untouched
    const fen2 = 'r3k2r/ppp2ppp/2n5/3q4/8/2N2N2/PPP2PPP/R2QK2R w KQkq - 0 11';
    ef.pos = Object.assign({}, ef.pos, { fen: fen2, sig: 'y' });
    const E4 = mkE(); E4.last = { 1: { move: 'e1g1', pv: ['e1g1'], depth: 20, scoreRaw: 300, mateScore: null, wdl: null } }; ef.eng = E4;     // clearly better: no second look in LEVEL mode
    
    T.handleResult(E4, T.makeJob(ef.pos), 'bestmove e1g1 ponder e7e5');
    ok('3. a usable result is accepted as before', ef.top3.length === 1 && ef.top3[0].move === 'e1g1' && ef.top3FEN === fen2);
  }

  // ── 4. a duplicated tab must not take over a tab that is still playing ──
  {
    const P = port(), b = bridge(P, WASM); await up(P);
    const map1 = new Map();
    const p1 = page(P, map1); await p1.T.probeBridge();
    const E1 = await p1.T.startWorker('bridge', 'active'); await ready(E1);
    const id1 = map1.get('ef-bridge-sid');
    const p2 = page(P, new Map(map1));                                              // "Duplicate tab": sessionStorage is copied
    await p2.T.probeBridge();
    const E2 = await p2.T.startWorker('bridge', 'active'); await ready(E2);
    ok('4. the duplicate gets a session of its own', E2.worker.id !== id1 && E1.worker.id === id1);
    ok('4. the original tab still has its engine and can search', !!(await answer(p1, E1, { fen: START, startFEN: START, moves: [], atEnd: true, variant: 'chess' }, 300, 1)) && !E1.dead);
    ok('4. the bridge never handed the live session over', !/adopted/.test(b.log));
    b.kill('SIGTERM');
  }

  // ── 5. session ids do not repeat after a restart ──
  {
    const P = port();
    let b = bridge(P, WASM); await up(P);
    const first = JSON.parse((await call(P, 'POST', '/session', '')).body).id;
    b.kill('SIGTERM'); await sleep(600);
    b = bridge(P, WASM); await up(P);
    const second = JSON.parse((await call(P, 'POST', '/session', '')).body).id;
    ok('5. the ids are random: not 1 again, and an old id means nothing to the restarted bridge', first !== second && !/^\d{1,3}$/.test(first) && (await call(P, 'GET', `/ping?s=${first}`)).status === 404, `${first} ${second}`);
    b.kill('SIGTERM');
  }

  // ── 6. a dead engine behind a live bridge is noticed while the client is idle ──
  {
    const fake = path.join(os.tmpdir(), `ef-fake-engine6-${process.pid}.sh`);
    fs.writeFileSync(fake, '#!/bin/sh\nwhile read l; do\n case "$l" in\n  uci) echo uciok;;\n  isready) echo readyok; (sleep 1.2; kill $$) &;;\n esac\ndone\n', { mode: 0o755 });
    const P = port(), b = bridge(P, ['--engine', fake]); await up(P);
    const p = page(P, new Map()); await p.T.probeBridge(); p.T.bridgeState.pingMs = 300;
    const E = await p.T.startWorker('bridge', 'active'); await ready(E);
    const seen = []; E.worker.onerror = ev => seen.push(ev.message);
    const t0 = Date.now();
    for (let i = 0; i < 80 && !seen.length; i++) await sleep(100);
    ok('6. the client hears about the dead engine from a ping, within seconds', seen.length === 1 && /exited/.test(seen[0]) && Date.now() - t0 < 6000, `${JSON.stringify(seen)} after ${Date.now() - t0} ms`);
    b.kill('SIGTERM'); fs.unlinkSync(fake);
  }

  console.log(bad ? bad + ' FAILED' : 'all passed');
  process.exit(bad ? 1 : 0);
})();
