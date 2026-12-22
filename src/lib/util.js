import { Chess } from 'chess.js';

export const GLYPHS = {
  wk: '♔', wq: '♕', wr: '♖', wb: '♗', wn: '♘', wp: '♙',
  bk: '♚', bq: '♛', br: '♜', bb: '♝', bn: '♞', bp: '♟',
};
export const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const START_COUNT = { p: 8, n: 2, b: 2, r: 2, q: 1 };

// Captured pieces + material difference from a FEN.
export function capturedInfo(fen) {
  const chess = new Chess(fen);
  const counts = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) for (const sq of row) {
    if (sq && sq.type !== 'k') counts[sq.color][sq.type]++;
  }
  const capturedByWhite = []; // black pieces white has taken
  const capturedByBlack = [];
  let material = 0;
  for (const type of ['q', 'r', 'b', 'n', 'p']) {
    const missingBlack = Math.max(0, START_COUNT[type] - counts.b[type]);
    const missingWhite = Math.max(0, START_COUNT[type] - counts.w[type]);
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(type);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(type);
    material += (counts.w[type] - counts.b[type]) * PIECE_VALUES[type];
  }
  return { capturedByWhite, capturedByBlack, material };
}

export function formatClock(ms) {
  if (ms == null) return '∞';
  const clamped = Math.max(0, ms);
  const totalSec = Math.ceil(clamped / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (clamped < 20000) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${m}:${String(s).padStart(2, '0')}.${tenths}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

// WebAudio beeps — no external sound assets.
let audioCtx = null;
export function playSound(kind, enabled) {
  if (!enabled) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const notes = {
      move: [520], capture: [300, 200], check: [880, 880], castle: [440, 660],
      start: [523, 659, 784], end: [784, 659, 523], illegal: [160], puzzle: [659, 880],
    }[kind] || [520];
    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.12, audioCtx.currentTime + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + i * 0.09 + 0.12);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(audioCtx.currentTime + i * 0.09);
      osc.stop(audioCtx.currentTime + i * 0.09 + 0.13);
    });
  } catch { /* audio not available */ }
}

export function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
export function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

export function saveLocalGame(game) {
  const list = loadJSON('jaq_history', []);
  list.unshift({ ...game, id: `local-${Date.now()}`, date: new Date().toISOString() });
  saveJSON('jaq_history', list.slice(0, 100));
}

// Replay helper: returns array of FENs from start to end for a PGN.
export function pgnToFens(pgn) {
  try {
    const chess = new Chess();
    chess.loadPgn(pgn);
    const sans = chess.history();
    const replay = new Chess();
    const fens = [replay.fen()];
    for (const san of sans) {
      replay.move(san);
      fens.push(replay.fen());
    }
    return { fens, sans };
  } catch {
    return { fens: [new Chess().fen()], sans: [] };
  }
}

export function resultText(result, lang) {
  if (result === '1-0') return lang === 'en' ? 'White wins' : 'Ganan blancas';
  if (result === '0-1') return lang === 'en' ? 'Black wins' : 'Ganan negras';
  return lang === 'en' ? 'Draw' : 'Tablas';
}

export const AVATAR_COLORS = ['#0e9f6e', '#b8860b', '#2563eb', '#9333ea', '#dc2626', '#ea580c', '#0891b2', '#4d7c0f'];
