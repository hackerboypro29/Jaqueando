import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import Board from '../components/Board.jsx';
import { PlayerBar, MoveList, EvalBar, GameOverModal } from '../components/Shared.jsx';
import { findBestMove, evaluate, LEVELS } from '../lib/engine.js';
import { TIME_CONTROLS, openingName } from '../lib/data.js';
import { playSound, saveLocalGame } from '../lib/util.js';
import ReplayVideoPanel from '../components/ReplayVideo.jsx';
import { t } from '../lib/i18n.js';

export default function Computer({ lang, settings }) {
  const chessRef = useRef(new Chess());
  const [fen, setFen] = useState(chessRef.current.fen());
  const [sans, setSans] = useState([]);
  const [playerColor, setPlayerColor] = useState('w');
  const [colorChoice, setColorChoice] = useState('w');
  const [levelId, setLevelId] = useState('medio');
  const [tcId, setTcId] = useState('10+0');
  const [clocks, setClocks] = useState({ w: 600000, b: 600000 });
  const [status, setStatus] = useState('active'); // active | finished
  const [resultInfo, setResultInfo] = useState(null); // {result, reasonKey, title}
  const [orientation, setOrientation] = useState('w');
  const [hintMove, setHintMove] = useState(null);
  const [hintText, setHintText] = useState('');
  const [thinking, setThinking] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [message, setMessage] = useState('');
  const savedRef = useRef(false);

  const level = LEVELS.find((l) => l.id === levelId) || LEVELS[2];
  const tc = TIME_CONTROLS.find((x) => x.id === tcId) || TIME_CONTROLS[0];
  const chess = chessRef.current;
  const turn = chess.turn();
  const lastMove = useMemo(() => {
    const hist = chess.history({ verbose: true });
    const last = hist[hist.length - 1];
    return last ? { from: last.from, to: last.to } : null;
  }, [fen]); // eslint-disable-line
  const evalCp = useMemo(() => evaluate(new Chess(fen)), [fen]);
  const opening = openingName(sans, lang);

  const finish = useCallback((result, reasonKey) => {
    if (savedRef.current) return;
    savedRef.current = true;
    setStatus('finished');
    const playerWon = (result === '1-0' && playerColor === 'w') || (result === '0-1' && playerColor === 'b');
    const isDraw = result === '1/2-1/2';
    const playerName = lang === 'en' ? 'You' : 'Tú';
    const computerName = `${level.name} (${level[lang]})`;
    setResultInfo({
      result, reasonKey,
      title: isDraw ? t(lang, 'draw') : playerWon ? t(lang, 'youWin') : t(lang, 'youLose'),
      replayMeta: {
        key: `computer-${Date.now()}-${result}-${chessRef.current.history().length}`,
        moves: chessRef.current.history(),
        whiteName: playerColor === 'w' ? playerName : computerName,
        blackName: playerColor === 'b' ? playerName : computerName,
        whiteElo: playerColor === 'w' ? '' : level.elo,
        blackElo: playerColor === 'b' ? '' : level.elo,
        result, reason: reasonKey, mode: 'computer',
        scoreText: `${result} · ${level.name} ~${level.elo}`,
      },
    });
    setShowModal(true);
    playSound('end', settings.sound);
    const c = chessRef.current;
    c.header('Event', 'Jaqueando vs Computer', 'Site', 'Jaqueando', 'Result', result);
    saveLocalGame({
      kind: 'computer', pgn: c.pgn(), result, reason: reasonKey,
      opponent: `${level.name} (${level.elo})`, playerColor, timeControl: tcId,
    });
  }, [lang, level, playerColor, settings.sound, tcId]);

  const checkEnd = useCallback(() => {
    const c = chessRef.current;
    if (c.isCheckmate()) {
      finish(c.turn() === 'w' ? '0-1' : '1-0', 'checkmate');
      return true;
    }
    if (c.isStalemate()) { finish('1/2-1/2', 'stalemate'); return true; }
    if (c.isThreefoldRepetition()) { finish('1/2-1/2', 'repetition'); return true; }
    if (c.isInsufficientMaterial()) { finish('1/2-1/2', 'insufficient'); return true; }
    if (c.isDraw()) { finish('1/2-1/2', 'fiftyMoves'); return true; }
    return false;
  }, [finish]);

  const applyMove = useCallback((move) => {
    const c = chessRef.current;
    let result;
    try { result = c.move(move); } catch { return false; }
    if (!result) return false;
    setFen(c.fen());
    setSans(c.history());
    setHintMove(null);
    setHintText('');
    setMessage('');
    if (tc.baseMs) {
      setClocks((prev) => ({ ...prev, [result.color]: prev[result.color] + tc.incMs }));
    }
    if (c.isCheckmate()) playSound('end', settings.sound);
    else if (c.inCheck()) playSound('check', settings.sound);
    else if (result.captured) playSound('capture', settings.sound);
    else if (result.flags.includes('k') || result.flags.includes('q')) playSound('castle', settings.sound);
    else playSound('move', settings.sound);
    checkEnd();
    return true;
  }, [checkEnd, settings.sound, tc]);

  // Engine move
  useEffect(() => {
    if (status !== 'active' || turn === playerColor) return;
    setThinking(true);
    const timer = setTimeout(() => {
      const best = findBestMove(chessRef.current.fen(), {
        depth: level.depth, randomness: level.randomness, blunderChance: level.blunderChance,
      });
      setThinking(false);
      if (best) applyMove({ from: best.from, to: best.to, promotion: best.promotion });
    }, 400);
    return () => { clearTimeout(timer); setThinking(false); };
  }, [fen, status, turn, playerColor, level, applyMove]);

  // Clocks
  useEffect(() => {
    if (status !== 'active' || !tc.baseMs || sans.length === 0) return;
    const iv = setInterval(() => {
      setClocks((prev) => {
        const next = { ...prev, [turn]: prev[turn] - 100 };
        if (next[turn] <= 0) {
          next[turn] = 0;
          setTimeout(() => finish(turn === 'w' ? '0-1' : '1-0', 'timeout'), 0);
        }
        return next;
      });
    }, 100);
    return () => clearInterval(iv);
  }, [status, tc, sans.length, turn, finish]);

  function newGame(colorOverride) {
    const choice = colorOverride || colorChoice;
    const color = choice === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : choice;
    chessRef.current = new Chess();
    savedRef.current = false;
    setPlayerColor(color);
    setOrientation(color);
    setFen(chessRef.current.fen());
    setSans([]);
    setStatus('active');
    setResultInfo(null);
    setShowModal(false);
    setHintMove(null);
    setHintText('');
    setMessage('');
    const base = tc.baseMs || 0;
    setClocks({ w: base, b: base });
    playSound('start', settings.sound);
  }

  function undo() {
    if (thinking) return;
    const c = chessRef.current;
    if (!c.history().length) return;
    c.undo();
    if (c.turn() !== playerColor && c.history().length) c.undo();
    savedRef.current = false;
    setStatus('active');
    setResultInfo(null);
    setShowModal(false);
    setFen(c.fen());
    setSans(c.history());
  }

  function showHint() {
    const best = findBestMove(chessRef.current.fen(), { depth: 3 });
    if (best) {
      setHintMove({ from: best.from, to: best.to });
      setHintText(`${t(lang, 'hint')}: ${best.san}`);
    }
  }

  function offerDraw() {
    const engineScore = (playerColor === 'w' ? -1 : 1) * evalCp;
    if (engineScore <= 100 || sans.length > 80) {
      finish('1/2-1/2', 'drawAgreed');
    } else {
      setMessage(lang === 'en' ? 'The computer declines the draw.' : 'La computadora rechaza las tablas.');
    }
  }

  const topColor = orientation === 'w' ? 'b' : 'w';
  const bottomColor = orientation;
  const nameFor = (color) => color === playerColor
    ? (lang === 'en' ? 'You' : 'Tú')
    : `${level.name} · ${level.elo}`;
  const subFor = (color) => color === playerColor
    ? (color === 'w' ? t(lang, 'white') : t(lang, 'black'))
    : `${level[lang]} · ${color === 'w' ? t(lang, 'white') : t(lang, 'black')}`;

  return (
    <div className="game-layout">
      <div className="game-main">
        <PlayerBar name={nameFor(topColor)} sub={subFor(topColor)} color={topColor} fen={fen}
          clockMs={tc.baseMs ? clocks[topColor] : null} active={status === 'active' && turn === topColor} lang={lang} />
        <div className="board-with-eval">
          <EvalBar centipawns={evalCp} orientation={orientation} lang={lang} />
          <Board fen={fen} orientation={orientation} lang={lang}
            interactive={status === 'active' && turn === playerColor && !thinking}
            movableColor={playerColor}
            onMove={(m) => applyMove(m)}
            lastMove={lastMove} hint={hintMove}
            boardTheme={settings.boardTheme} showCoordinates={settings.coordinates}
            autoQueen={settings.autoQueen} />
        </div>
        <PlayerBar name={nameFor(bottomColor)} sub={subFor(bottomColor)} color={bottomColor} fen={fen}
          clockMs={tc.baseMs ? clocks[bottomColor] : null} active={status === 'active' && turn === bottomColor} lang={lang} />
        <p className="game-status" aria-live="polite">
          {status === 'finished' && resultInfo
            ? `${resultInfo.title} · ${t(lang, resultInfo.reasonKey)} (${resultInfo.result})`
            : thinking ? `${level.name} ${t(lang, 'thinking')}`
            : chess.inCheck() ? t(lang, 'check')
            : turn === playerColor ? t(lang, 'yourTurn') : '…'}
          {opening && <span className="opening-name"> · {opening}</span>}
        </p>
        {hintText && <p className="hint-text">💡 {hintText}</p>}
        {message && <p className="hint-text">{message}</p>}
      </div>

      <aside className="game-side card">
        <h2>{t(lang, 'playComputer')}</h2>
        <label className="field">
          <span>{t(lang, 'difficulty')}</span>
          <select value={levelId} onChange={(e) => setLevelId(e.target.value)}>
            {LEVELS.map((l) => <option key={l.id} value={l.id}>{l.name} · {l[lang]} (~{l.elo})</option>)}
          </select>
        </label>
        <label className="field">
          <span>{t(lang, 'timeControl')}</span>
          <select value={tcId} onChange={(e) => setTcId(e.target.value)}>
            {TIME_CONTROLS.map((x) => <option key={x.id} value={x.id}>{x[lang]}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{t(lang, 'chooseColor')}</span>
          <select value={colorChoice} onChange={(e) => setColorChoice(e.target.value)}>
            <option value="w">♔ {t(lang, 'white')}</option>
            <option value="b">{t(lang, 'black')}</option>
            <option value="random">🎲 {t(lang, 'random')}</option>
          </select>
        </label>
        <button type="button" className="btn btn-primary btn-block" onClick={() => newGame()}>
          {t(lang, 'newGame')}
        </button>
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={undo} disabled={!sans.length}>{t(lang, 'undo')}</button>
          <button type="button" className="btn btn-ghost" onClick={showHint} disabled={status !== 'active' || turn !== playerColor}>{t(lang, 'hint')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => setOrientation(orientation === 'w' ? 'b' : 'w')}>{t(lang, 'flip')}</button>
        </div>
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={offerDraw} disabled={status !== 'active'}>{t(lang, 'offerDraw')}</button>
          <button type="button" className="btn btn-danger-ghost" disabled={status !== 'active'}
            onClick={() => finish(playerColor === 'w' ? '0-1' : '1-0', 'resigned')}>
            {t(lang, 'resign')}
          </button>
        </div>
        <p className="replay-notice">📹 {t(lang, 'replayNotice')}</p>
        {status === 'finished' && resultInfo?.replayMeta && (
          <ReplayVideoPanel meta={resultInfo.replayMeta} lang={lang} />
        )}
        <h3>{t(lang, 'moves')}</h3>
        <MoveList sans={sans} lang={lang} />
      </aside>

      {showModal && resultInfo && (
        <GameOverModal title={resultInfo.title} lang={lang}
          sub={`${t(lang, resultInfo.reasonKey)} · ${resultInfo.result}${opening ? ` · ${opening}` : ''}`}
          onRematch={() => newGame(playerColor === 'w' ? 'b' : 'w')}
          onClose={() => { setShowModal(false); newGame(); }} />
      )}
    </div>
  );
}
