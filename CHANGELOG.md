# Changelog

## 4.4.1 (bridge 1.2.1)

An independent review of 4.4.0 (a separate model reading the whole code, then fuzzing and reproducing) found the problems below;
each was reproduced here before it was fixed, and `test/robustness.test.js` fails on the 4.4.0 code (13 of 19 checks) and passes now.

- **Chess960 mode survived an engine takeover and killed the engine.** A page that reloaded (or navigated) from a 960 game to a standard
  game took over the old engine, which was still in Chess960 mode: it then wrote castling as `e1h1`, which the script rejects, and once
  a castling move was in the game's history Stockfish exited on the illegal `e1g1` (it exits, it does not skip). Now every engine record
  starts with the Chess960 flag unknown, so its first job sets it explicitly, and the bridge also resets `UCI_Chess960` when it hands an
  engine over.
- **An unusable result froze the position.** If the engine's move was filtered out and nothing else was left, the position was marked
  answered and never searched again (the game would be lost on the clock). The first time the script now searches again from the FEN
  alone, the second time it replaces the engine, the third time it stops with a status message.
- **Dead bridge sessions were never removed** and kept counting towards the limit (two engine crashes locked the bridge until it was
  restarted), and an engine that exited at once crashed the bridge with an unhandled `EPIPE`. Dead sessions no longer count, are forgotten
  after 30 s, tell their client (`dead`), and writes to a dead engine are guarded. The client now reads that flag from its idle pings.
- **A duplicated tab could take over a live tab's engine.** Chrome copies `sessionStorage` into a duplicated tab, so the new tab found
  the other tab's session id and adopted its engine mid-game. Live pages now answer "who uses this id?" on a BroadcastChannel, and a
  page that hears "in use" starts its own session.
- **Session ids** are random now (they restarted at 1 with the bridge, so a client holding an old id could reach, or take over, another
  tab's new session). The log line after a takeover uses the new id.
- Tests: two checks claimed more than they tested. The 960 test's "515 castling moves" were legal castling options, not played moves
  (16 were played over the 4178 plies, now counted and asserted separately); the "Chess960 off" bridge check also passed if the engine had
  died, and no longer does.
- Known and not fixed in this release (reproduced by the review): the engine-start paths of `Alt+E` can leak a bridge session or let a
  pending recovery overwrite the chosen engine, and a second `Alt+E` during a switch is dropped; endgame tablebase lookups queue ahead
  of the bridge's commands (up to 7 s on a slow lichess); the client ignores the `accepted` count of its commands; a slow takeover can
  leave stale output; `plausibleMove` accepts some castling through occupied squares (harmless through the board API); `inferMove`
  cannot explain a 960 castle in which the king or rook does not move (DOM fallback only); a new standard game right after an old one on
  the same page is not recognised as a new game.

## 4.4.0 (bridge 1.2.0)

- **Chess960.** The script used to stop on any variant but standard chess ("variant chess960 unsupported"). It now plays chess.com's
  Chess960 games: analysis, arrows, auto move, premoves, pondering, pacing, human-like play, the time management and the tablebase,
  with the opening books and the lichess cloud (which know standard chess only) switched off while the castling rights are written as
  file letters. The panel shows `· 960`.
  - chess.com writes a 960 game's castling rights as file letters (`HDhd`) and a castling move as the king capturing its own rook
    (`g1h1`), which is exactly Stockfish's convention with `UCI_Chess960`, so moves and FENs pass between the page and the engine
    unchanged. The engine option is switched per search (`UCI_Chess960` on for a 960 job, off again for a standard one).
  - The board logic understands both conventions: `sortRights`, `legalCastlingRights`, `plausibleMove`, `applyMove` (the king goes
    to g/c and the rook to f/d, wherever they started), `stepFEN` (castling is not a capture; a rook that leaves or is taken on its
    square takes its right with it), `historyConsistent`, `isValidFEN`. A standard FEN (`KQkq`, castling as `e1g1`) behaves as before,
    and a king-takes-rook move is never accepted in a standard game.
  - **Bridge 1.2.0:** the command whitelist now accepts file-letter castling rights in `position fen`, and option names with digits.
    The second was an existing bug: `setoption name UCI_Chess960 ...` was always dropped, because the name pattern had no digits. Update
    and restart the bridge (`systemctl --user restart evilfish-bridge`) together with the userscript, otherwise 960 positions are
    dropped and the engine never answers.
  - **Tested** against Stockfish as the oracle (`test/chess960.test.js`): 60 random 960 games, 4178 plies, 515 castling moves. After
    every move the script's FEN agrees with Stockfish's on placement, side, castling rights and both clocks; every legal move
    (`go perft 1`) passes `plausibleMove`; the history check and the FEN validator accept the positions. The bridge suite checks that
    the engine really is in 960 mode (a search restricted to the castling move `g1h1` answers with it only when the option is on), on
    both engines.
  - **Live** on chess.com against the 1600 bot, no timer: two Chess960 games, both won by mate (47 and 53 plies); history consistent
    after every move; in the second game the script castled queenside through the board API (`g1f1`, ending with king c1, rook d1).
- Not covered: the DOM fallback (used only when the board's game object is unreachable) assumes standard chess; other chess.com
  variants (crazyhouse, king of the hill, ...) are still reported as unsupported.

## 4.3.8

- **`Alt+E` switches the engine** (also a panel chip, `ENGINE: auto | local | page`, remembered in `eni-engine`):
  - **auto**: the local bridge (native Stockfish) whenever it answers, otherwise the in-page engine, swapping when the bridge
    appears (as before);
  - **local**: only the bridge; if it is down the panel says "waiting for the local engine…" and the in-page engine is never
    loaded or downloaded; it reconnects by itself when the bridge is back;
  - **page**: only the in-page WASM engine; the bridge session is closed.
  Switching is live (the old engine is killed once the new one is ready). Checked in a fresh Chromium against a throwaway
  bridge: auto → local native 4t in 0.4 s; local with the bridge killed → waiting (no in-page engine in the next 6 s) → back in
  2.4 s after the bridge restarted; page → in-page engine in 1.6 s; auto → bridge again in 0.4 s.
- The panel footer says which engine it is: `engine local native 12t` (or `local wasm 12t`).
- **A dead bridge is noticed in seconds while the engine is idle.** The idle ping used to be retried only after another 20 s idle
  wait, so three failures took a minute; a failed ping is now retried at once (about 22 s from the last good ping, then recovery).
- Tests: the engine-mode decision table; a dead idle bridge is noticed (both engines).

## 4.3.7

- **Fixed: duplicate moves and a missing score in the top three after a timed search.** When a search is stopped by its time
  limit the engine prints a final snapshot of all MultiPV slots; slots can carry different depths (slot 1 at depth 22, slots 2
  and 3 re-printed at 21) and slot 1 can end on a fail-high/low bound line, which was skipped. The final list took the last
  *exact* line of each slot, so it could mix depths, repeat a move, and give the engine's own move no score (found when the new
  bridge test failed on 4 of 12 runs against the native engine; then 1 of 12 after a first, wrong fix). The list is now the
  engine's last line for each slot, bound lines included; exact lines still drive the live preview and the early stop. Tests
  use real engine output; 36 stress runs on both engines: 0 bad.
- Bridge 1.1 (native engine support), see below.

## Bridge 1.1

- **Native engine support.** The bridge now prefers a native `stockfish` (`--engine`, `EF_ENGINE`, `~/.local/share/evilfish/stockfish`,
  `~/.local/bin/stockfish`, or on `PATH`) and falls back to the WASM build (`--wasm` forces it). `npm run engine:native`
  installs the official Stockfish 19 Linux build without root, after checking the SHA-256 GitHub publishes for the release
  asset. Measured on this laptop (i7-14650HX), native against the WASM build run by Node:

  | | WASM | native |
  |---|---|---|
  | 1 thread | 0.46 Mnps | 1.16 Mnps |
  | 12 threads | 4.15 Mnps | 9.44 Mnps |
  | 24 threads | 5.23 Mnps | 11.27 Mnps |
  | session start to `readyok` (12 threads) | 4-5 s | 0.3 s |
  | `ucinewgame` + `isready` | 530 ms | 23 ms |
  | resident memory per session | about 1.3 GB (256 MB hash) | about 0.6 GB (512 MB hash) |
  | hash sizes | up to 1024 MB | 4096 MB works (140 ms to clear) |

- **Strength, equal 300 ms per move, 30 games:** native engine on 7 threads against the in-page single-thread engine:
  12 wins, 18 draws, 0 losses = **+147 Elo** (95 %: +79 to +228). The same match with the WASM engine on 7 threads gave +120
  (+49 to +203); the intervals overlap, and drawish adjudication makes both figures floors (`results/m4_*`, `results/m1_*`).
- Default hash is 512 MB for a native engine (256 MB for WASM); the installer no longer pins it.
- `tools/bench.js` and `tools/strength_match.js` can run the native engine (`EF_ENGINE=...`, `bin: native`).
- `npm test` runs the bridge suite against both engines.

## 4.3.6

Found by running the script under the real Tampermonkey 5.5.1 (MV3, Chromium 157) in a separate profile, which the earlier
`GM_xmlhttpRequest` shim could not show.

- **Tampermonkey runs one `GM_xmlhttpRequest` at a time for the whole browser, across tabs.** The bridge client held a 20 s
  poll open, so every other request in every tab (another tab's poll, this tab's commands) waited behind it: a command
  arrived exactly one hold time late, the 2.5 s `stop` watchdog fired, and the engine was thrown away and restarted (two to
  five times a minute). New protocol (`POST /x`): one request in flight per tab, carrying the commands and returning the
  output; a poll only while a response is expected (uciok, readyok, one bestmove per `go`), held 1.5 s at most; a ping every
  20 s when idle; a poll in flight is aborted when there is a command to send. 110 s of real play now: 17 moves, no
  recoveries, with a second chess.com tab open.
- **Fixed: `parseInfo` threw on an `info ... pv` line with no moves** (real engine output). Under the old Worker path the
  exception was silent; the new pipe also reports handler errors and keeps going, instead of dropping the lines that follow.
- **Bridge memory and start-up.** A session with a 1 GB hash was 2.1 GB resident; with a browser open on a 16 GB laptop that
  meant swapping, a 6 s engine start and slow `stop` answers. Default hash is now 256 MB (about 1.3 GB per session); the
  WASM engine cannot use more than 1024 MB (asking for 2048 made it hang silently, so it is clamped). Start-up scales with
  threads (about 1.7 s + 0.23 s per thread, `tools/bench.js`).
- **Session reuse.** A reloaded page sends the id of its old session (`sessionStorage`) and takes over the running engine
  (`POST /session?adopt=ID`): no start-up, no extra process. Sessions untouched for 60 s can be taken over by anyone, and
  are killed after 90 s. `MAX_SESSIONS` 2.
- **`ucinewgame` is sent when a new game is detected** (it costs about 0.5 s inside the engine, independent of the hash),
  not in front of the first search.
- **Ponder:** the last step runs 8 s, not until stopped (it kept 12 threads at 100 % while the opponent thought);
  top-up of a stored answer only at full strength; bridge `stop` grace 10 s (replacing the engine costs a process).
- `tools/bridge/install-service.sh`: a `systemd --user` service so the bridge starts at login (`npm run bridge:install`).
- `tools/bench.js`: nodes per second by thread count, `ucinewgame` cost by hash size, bridge round trip.
- Tests: the GM shim in `bridge.test.js` now behaves like Tampermonkey (one request at a time, abortable); regression tests
  for a command behind an idle poll, a second tab behind a running search, adoption, ping, poll hold, `parseInfo`;
  `cloud-live.test.js` (network) runs the script's cloud path against the real lichess API.

## 4.3.2 - 4.3.5

Intermediate builds of the above while the cause was being found (single request protocol, handler-error isolation).

## 4.3.1

Found by playing timed games against chess.com's 3200 engine bot (Komodo): at 1+0 the script lost on time from a
winning position (+5). Every move took 0.25-0.35 s even with 1-2 s left, because of a 260 ms pacing floor and a 250 ms
low-clock search cap; 28 moves from 8.7 s do not fit in that.

- **Exact clocks.** Read from the board's own clock objects (about 100 ms resolution, both players) instead of the DOM,
  which only shows whole seconds above ten. The DOM stays as the fallback.
- **Increment learned** from the PGN's `%clk` / `%timestamp` comments (`learnIncrement`).
- **`moveBudget(clock, increment, plies)`** replaces the clock/35 rule: the share of the remaining clock this move may use
  (a long game is assumed once the clock is short), plus 70 % of the increment, never more than 12 % of the clock, never
  below 30 ms, minus the measured round-trip overhead (an exponential average of how far searches overshoot their limit).
- **Every speed obeys the clock.** "Fast" and "balanced" are capped by it; "deep" gets a time limit when there is a clock.
- **No focus passes, extensions or surprise extensions** with under 45 s left.
- **Pacing can no longer cost the game:** capped at 3 % of the clock (+40 ms), and off under 3 s.
- Cloud evals are skipped under 90 s of clock (the local engine never waits for the network).
- Fixed: increment learning failed on chess.com's line-wrapped PGN clock comments (found live in a 3+2 game).
- Bridge: sessions nobody polls (a reloaded page) are reclaimed after 4 s when the limit is reached, and expire after 45 s.
- `tools/strength_match.js`: engine-vs-engine matches with real clocks, an increment, simulated per-move overhead and
  the 'old' / 'new' time policies; results in `results/`.
- Tests: budget monotonicity and bounds, a scramble that must survive 28 moves from 8.7 s, API clock reading, increment
  learning, job behaviour at every speed (`behaviour.test.js`); the harness can inject a fake board with a game object.

## 4.3.0

- **Local engine bridge** (`tools/bridge/evilfish-bridge.js`, `npm run bridge`): a multi-thread (or native) Stockfish
  on this machine, reached with `GM_xmlhttpRequest` only. About 12x the nodes per second of the in-page build. The
  script probes for it at start and every 20 s afterwards and swaps it in; when it is there the in-page engine is
  never downloaded or started. If the bridge dies the in-page engine takes over.
- **Pacing** (`Alt+D`, off / natural / quick, default natural): automatic moves and premoves are held back to a
  modelled human think time (clock, kind of move, phase, closeness of the candidates, evaluation, log-normal noise).
  Book, theory, forced, cached-cloud, ponder-stored and premoved answers used to be instant.
- **Fixed: mid-search arrows were never drawn.** `showSearchPreview` set the candidate list but the renderer required
  the final position marker, so arrows only appeared when the search ended (up to 20 s on "deep").
- **Fixed: premoves played with AUTO off.** Queued premoves (recaptures, forced mates) are now played only with AUTO on.
- **Cloud evals: one request at a time**, the awaited position first, warm-ups for predicted replies dropped when
  stale (lichess asks API users for this; the parallel requests could trigger a 429 that disabled the tier for 60 s).
- **Ponder: a short ponder pass no longer weakens a hit.** If the stored answer was searched for less than a fresh
  search would get, it is shown as tentative and the search continues for the missing time (the table is warm).
- **No fixed depth cap at full strength with a time budget** (depth 22 cut long searches short, and the last ponder
  step never kept deepening). Fixed depth stays for the weaker tiers and the "deep" speed.
- **Tablebase:** only moves in the same category as the best one are listed, so an alternative that throws the win
  away is no longer labelled "TB win".
- **Board reading (DOM fallback):** a board two plies ahead (throttled tab, premove plus reply between polls) is
  explained by `inferMoves` instead of resetting the move history; `inferMove` now only tries the changed squares.
- **Arrows** are drawn in a fixed 800x800 viewBox that the browser scales, so they stay right when the layout
  changes without a window resize.
- **Human-like play:** the chance of a slip rises with a short clock and stays raised for a few plies after a slip.
- Engine start-up: no more duplicate full-engine upgrades (and the orphaned worker they could leave behind).
- `eni-debug` read from a legacy `localStorage` value `"0"` no longer switches debug logging on.
- Tests: `behaviour.test.js`, `bridge.test.js`; `human.test.js` follows the depth change.

## 4.2.1

- **Strength ladder re-tuned.** The 80 / 70 / 60 % tiers used Stockfish's `UCI_Elo` scale and the 45 / 30 / 20 %
  tiers its `Skill Level` scale, and the two do not line up: 60 % played far weaker than 20 %, and 45 % was about
  as strong as 80 %. Each tier now sends engine settings measured in engine-vs-engine matches, giving an ordered
  ladder with roughly even steps. Menu labels are unchanged.
- `TIERS` gains a `uci` field: the `UCI_Elo` actually sent to the engine. The `elo` field is now only the label.
- 80 / 70 / 60 % play stronger than before, 45 % slightly weaker (and faster); 30 / 20 % and the human-like mode
  are unchanged.
- Tests: `tiers.test.js` checks the exact options each tier sends.

## 4.2.0

- **Human-like play** (opt-in; chip in the panel, `Alt+U`) for the 80–20 % tiers: a shallow search, several
  candidate lines, a softmax choice with a bias towards natural moves (captures, promotions, castling, checks),
  a chance to overlook a hanging piece, and an occasional slip. Parameters per tier are in the `HUMAN` table.
- Tablebase and pondering are skipped in human-like mode.
- Calibration tools (`selfplay_h.js`, `reftest.js`) and tests (`hanging`, `human`).

## 4.1.0

- **Opening theory book**: 2054 engine-best positions for both colours, gambits and sidelines included, embedded
  in the script; repertoire lines validated against deep evaluations.
- **Panel**: draggable and minimisable.
- **Pondering** in staged passes with growing time per reply.
- **LEVEL mode** (play for a win): in level positions, choose the practically-equal move that avoids repetition
  and keeps pieces on the board; clear advantages are always converted and worse positions never gambled with.
  A focus pass gives level positions a second, equally long look. Tolerance widened from 12 to 20 cp.

## 4.0.0

- Rewritten core on **Stockfish 19.0.1**: pinned, SHA-256-verified builds; lite engine first, full engine
  downloaded in the background and hot-swapped; engine cache.
- Settings store (`GM_getValue` / `GM_setValue`); legacy `localStorage` values are read once so settings survive.
- Chess helpers: board and FEN handling, move inference, history consistency, attack detection.
- Board and clock reading rewritten and hardened.
- New: lichess cloud evals and pondering.
- Offline test harness.

## 3.29

Starting point of this repository.
