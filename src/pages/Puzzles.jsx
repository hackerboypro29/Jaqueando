import { useCallback, useEffect, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import Board from '../components/Board.jsx';
import { PUZZLES, dailyPuzzle } from '../lib/data.js';
import { supabase, supabaseConfigured } from '../lib/supabase.js';
import { loadJSON, saveJSON, playSound } from '../lib/util.js';
import { t } from '../lib/i18n.js';

export default function Puzzles({ lang, settings, user, profile, refreshProfile, daily = false }) {
  const [index, setIndex] = useState(() => {
    if (daily) return PUZZLES.findIndex((p) => p.id === dailyPuzzle().id);
    return Math.floor(Math.random() * PUZZLES.length);
  });
  const puzzle = PUZZLES[index];
  const chessRef = useRef(new Chess(puzzle.fen));
  const [fen, setFen] = useState(puzzle.fen);
  const [step, setStep] = useState(0);
  const [state, setState] = useState('playing'); // playing | solved | revealed
  const [feedback, setFeedback] = useState('');
  const [hintMove, setHintMove] = useState(null);
  const [attempts, setAttempts] = useState(0);
  const [local, setLocal] = useState(() => loadJSON('jaq_puzzle_local', { rating: 1000, streak: 0, solved: 0 }));
  const recordedRef = useRef(false);

  const loadPuzzle = useCallback((i) => {
    const p = PUZZLES[i];
    chessRef.current = new Chess(p.fen);
    setFen(p.fen);
    setStep(0);
    setState('playing');
    setFeedback('');
    setHintMove(null);
    setAttempts(0);
    recordedRef.current = false;
  }, []);

  useEffect(() => { loadPuzzle(index); }, [index, loadPuzzle]);

  const recordResult = useCallback(async (solved) => {
    if (recordedRef.current) return;
    recordedRef.current = true;
    const delta = solved ? Math.max(5, Math.round((puzzle.rating - local.rating) / 20) + 10) : -12;
    const nextLocal = {
      rating: Math.max(100, local.rating + delta),
      streak: solved ? local.streak + 1 : 0,
      solved: local.solved + (solved ? 1 : 0),
    };
    setLocal(nextLocal);
    saveJSON('jaq_puzzle_local', nextLocal);
    if (supabaseConfigured && user) {
      await supabase.from('jaq_puzzle_attempts').insert({
        user_id: user.id, puzzle_id: puzzle.id, solved, puzzle_rating: puzzle.rating,
      });
      if (profile) {
        const newRating = Math.max(100, (profile.elo_puzzle || 1000) + delta);
        await supabase.from('jaq_profiles').update({ elo_puzzle: newRating }).eq('id', user.id);
        if (refreshProfile) refreshProfile();
      }
    }
  }, [local, profile, puzzle, refreshProfile, user]);

  function tryMove(move) {
    if (state !== 'playing') return false;
    const expected = puzzle.solution[step];
    const uci = move.from + move.to + (move.promotion || '');
    const expectedBase = expected.slice(0, 4);
    const isPromo = expected.length === 5;
    const correct = isPromo ? uci === expected : move.from + move.to === expectedBase;
    if (!correct) {
      setAttempts((a) => a + 1);
      setFeedback(`❌ ${t(lang, 'wrongMove')}`);
      playSound('illegal', settings.sound);
      if (attempts >= 2) recordResult(false);
      return false;
    }
    const c = chessRef.current;
    c.move({ from: move.from, to: move.to, promotion: move.promotion || (isPromo ? expected[4] : undefined) });
    setFen(c.fen());
    setHintMove(null);
    playSound('move', settings.sound);
    const nextStep = step + 1;
    if (nextStep >= puzzle.solution.length) {
      setState('solved');
      setFeedback(`🏆 ${t(lang, 'puzzleSolved')} ${puzzle.explain[lang]}`);
      playSound('puzzle', settings.sound);
      recordResult(true);
      return true;
    }
    setFeedback(`✅ ${t(lang, 'correct')}`);
    setStep(nextStep);
    // Opponent reply
    setTimeout(() => {
      const reply = puzzle.solution[nextStep];
      c.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] || undefined });
      setFen(c.fen());
      setStep(nextStep + 1);
      playSound('capture', settings.sound);
    }, 550);
    return true;
  }

  function showHint() {
    const expected = puzzle.solution[step];
    if (!expected) return;
    setHintMove({ from: expected.slice(0, 2), to: expected.slice(2, 4) });
    setFeedback(`💡 ${puzzle.hint[lang]}`);
  }

  function reveal() {
    const c = new Chess(puzzle.fen);
    for (const uci of puzzle.solution) {
      c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    }
    chessRef.current = c;
    setFen(c.fen());
    setState('revealed');
    setFeedback(puzzle.explain[lang]);
    recordResult(false);
  }

  const displayRating = profile?.elo_puzzle ?? local.rating;

  return (
    <div className="game-layout">
      <div className="game-main">
        <div className="board-with-eval">
          <Board fen={fen} orientation="w" lang={lang}
            interactive={state === 'playing'} movableColor="w"
            onMove={tryMove} hint={hintMove}
            boardTheme={settings.boardTheme} showCoordinates={settings.coordinates}
            autoQueen={false} />
        </div>
        <p className="game-status" aria-live="polite">{feedback || t(lang, 'whiteToMove')}</p>
      </div>
      <aside className="game-side card">
        <h2>🧩 {daily ? t(lang, 'puzzleOfDay') : t(lang, 'puzzles')}</h2>
        <p><strong>{puzzle.theme[lang]}</strong> · {puzzle.rating} Elo</p>
        <p className="muted">
          {t(lang, 'yourPuzzleRating')}: <strong>{displayRating}</strong> · {t(lang, 'streak')}: 🔥 {local.streak}
          {' '}· {lang === 'en' ? 'Solved' : 'Resueltos'}: {local.solved}
        </p>
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={showHint} disabled={state !== 'playing'}>{t(lang, 'hint')}</button>
          <button type="button" className="btn btn-ghost" onClick={reveal} disabled={state !== 'playing'}>{t(lang, 'showSolution')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => loadPuzzle(index)}>
            {lang === 'en' ? 'Retry' : 'Reintentar'}
          </button>
        </div>
        <button type="button" className="btn btn-primary btn-block"
          onClick={() => setIndex((index + 1) % PUZZLES.length)}>
          {t(lang, 'nextPuzzle')} →
        </button>
        <div className="puzzle-grid">
          {PUZZLES.map((p, i) => (
            <button key={p.id} type="button"
              className={`puzzle-chip ${i === index ? 'active' : ''}`}
              onClick={() => setIndex(i)} title={`${p.theme[lang]} · ${p.rating}`}>
              {i + 1}
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
}
