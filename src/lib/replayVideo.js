// Replay video: records a finished Jaqueando game as a portrait video
// (720x1080) with player names, Elo/points, team rosters and a big
// CHECKMATE / Victoria contra (username) ending. Pure helpers are
// exported for tests; the recorder itself needs a browser with
// MediaRecorder + canvas.captureStream.
import { Chess } from 'chess.js';

export const REPLAY_WIDTH = 720;
export const REPLAY_HEIGHT = 1080;
export const MAX_EMAIL_VIDEO_BYTES = 7 * 1024 * 1024;

const slug = (s) => String(s || 'jugador')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'jugador';

export function winnerLoser({ result, whiteName, blackName, winnerName, loserName,
  teamWhite, teamBlack } = {}) {
  const whiteLabel = (teamWhite && teamWhite.length) ? teamWhite.join(' + ') : whiteName;
  const blackLabel = (teamBlack && teamBlack.length) ? teamBlack.join(' + ') : blackName;
  if (result === '1/2-1/2') return { winner: null, loser: null, whiteLabel, blackLabel };
  const winner = winnerName || (result === '1-0' ? whiteLabel : result === '0-1' ? blackLabel : null);
  const loser = loserName || (result === '1-0' ? blackLabel : result === '0-1' ? whiteLabel : null);
  return { winner, loser, whiteLabel, blackLabel };
}

// Big final-overlay text. CHECKMATE only when the game really ended in
// checkmate; otherwise Victoria/Derrota wording adapts to the result.
export function replayTitle(meta = {}) {
  const lang = meta.lang === 'en' ? 'en' : 'es';
  const { winner, loser } = winnerLoser(meta);
  if (meta.result === '1/2-1/2' || !winner) {
    return {
      headline: lang === 'en' ? 'DRAW' : 'TABLAS',
      subline: meta.scoreText || meta.result || '1/2-1/2',
      winner, loser,
    };
  }
  const checkmate = meta.reason === 'checkmate';
  return {
    headline: checkmate ? 'CHECKMATE' : (lang === 'en' ? 'VICTORY' : 'VICTORIA'),
    subline: lang === 'en' ? `Victory against ${loser}` : `Victoria contra ${loser}`,
    winner, loser,
  };
}

export function videoFilename(meta = {}, ext = 'webm') {
  const { whiteLabel, blackLabel } = winnerLoser(meta);
  const date = (meta.date ? new Date(meta.date) : new Date()).toISOString().slice(0, 10);
  return `jaqueando-${slug(whiteLabel)}-vs-${slug(blackLabel)}-${date}.${ext}`;
}

// ~450ms per move, speeding up so intro + moves + ending stay ~45s max.
export function moveIntervalMs(count) {
  if (!count || count < 1) return 450;
  return Math.max(120, Math.min(450, Math.floor(41000 / count)));
}

export function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return null;
  // MP4 first: Brevo rejects .webm email attachments.
  const candidates = [
    'video/mp4;codecs=avc1', 'video/mp4',
    'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm',
  ];
  return candidates.find((m) => {
    try { return MediaRecorder.isTypeSupported(m); } catch { return false; }
  }) || null;
}

function loadPieceImages() {
  const base = (typeof import.meta !== 'undefined' && import.meta.env
    && import.meta.env.BASE_URL) || '/';
  const names = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];
  return Promise.all(names.map((name) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve([name, img]);
    img.onerror = () => resolve([name, null]); // letter fallback in draw
    img.src = `${base}pieces/${name}.svg`;
  }))).then((entries) => Object.fromEntries(entries));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 3) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = word; }
    else line = test;
  }
  if (line) lines.push(line);
  lines.slice(0, maxLines).forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
  return Math.min(lines.length, maxLines);
}

export async function generateReplayVideo(meta = {}) {
  if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder no está disponible en este navegador / not available in this browser');
  }
  const mimeType = pickMimeType();
  const canvas = document.createElement('canvas');
  canvas.width = REPLAY_WIDTH;
  canvas.height = REPLAY_HEIGHT;
  if (!canvas.captureStream) {
    throw new Error('canvas.captureStream no está disponible / not available in this browser');
  }
  const ctx = canvas.getContext('2d');
  const pieces = await loadPieceImages();
  const lang = meta.lang === 'en' ? 'en' : 'es';
  const { whiteLabel, blackLabel } = winnerLoser(meta);
  const title = replayTitle(meta);
  const dateText = (meta.date ? new Date(meta.date) : new Date())
    .toLocaleDateString(lang === 'en' ? 'en-US' : 'es-ES');

  // Positions: start + after every SAN move that chess.js accepts.
  const chess = new Chess(meta.initialFen || undefined);
  const fens = [chess.fen()];
  const playedSans = [];
  for (const san of meta.moves || []) {
    try {
      const mv = chess.move(san);
      if (!mv) break;
      playedSans.push(mv.san);
      fens.push(chess.fen());
    } catch { break; }
  }

  const boardX = 40; const boardY = 300; const boardSize = 640; const sq = boardSize / 8;

  function drawBackground() {
    const grad = ctx.createLinearGradient(0, 0, 0, REPLAY_HEIGHT);
    grad.addColorStop(0, '#0d2b21');
    grad.addColorStop(0.55, '#123524');
    grad.addColorStop(1, '#0a1f18');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, REPLAY_WIDTH, REPLAY_HEIGHT);
    ctx.strokeStyle = '#d9a441';
    ctx.lineWidth = 6;
    ctx.strokeRect(14, 14, REPLAY_WIDTH - 28, REPLAY_HEIGHT - 28);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d9a441';
    ctx.font = '800 54px system-ui, sans-serif';
    ctx.fillText('JAQUEANDO', REPLAY_WIDTH / 2, 92);
    ctx.fillStyle = '#eef4f1';
    ctx.font = '700 30px system-ui, sans-serif';
    wrapText(ctx, `${whiteLabel || ''}${meta.whiteElo ? ` (${meta.whiteElo})` : ''}`, REPLAY_WIDTH / 2, 140, 640, 34, 2);
    ctx.fillStyle = '#d9a441';
    ctx.font = '800 28px system-ui, sans-serif';
    ctx.fillText('VS', REPLAY_WIDTH / 2, 212);
    ctx.fillStyle = '#eef4f1';
    ctx.font = '700 30px system-ui, sans-serif';
    wrapText(ctx, `${blackLabel || ''}${meta.blackElo ? ` (${meta.blackElo})` : ''}`, REPLAY_WIDTH / 2, 252, 640, 34, 2);
  }

  function drawBoard(fen, lastSan) {
    drawBackground();
    const board = new Chess(fen).board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#ececd0' : '#739552';
        ctx.fillRect(boardX + c * sq, boardY + r * sq, sq, sq);
        const piece = board[r][c];
        if (piece) {
          const key = `${piece.color}${piece.type.toUpperCase()}`;
          const img = pieces[key];
          if (img) {
            ctx.drawImage(img, boardX + c * sq + 4, boardY + r * sq + 4, sq - 8, sq - 8);
          } else {
            ctx.fillStyle = piece.color === 'w' ? '#ffffff' : '#111111';
            ctx.font = '800 44px system-ui, sans-serif';
            ctx.fillText(piece.type.toUpperCase(),
              boardX + c * sq + sq / 2, boardY + r * sq + sq / 2 + 16);
          }
        }
      }
    }
    ctx.strokeStyle = '#d9a441';
    ctx.lineWidth = 4;
    ctx.strokeRect(boardX, boardY, boardSize, boardSize);
    ctx.fillStyle = '#eef4f1';
    ctx.font = '700 30px system-ui, sans-serif';
    if (lastSan) ctx.fillText(lastSan, REPLAY_WIDTH / 2, boardY + boardSize + 52);
    if (meta.scoreText) {
      ctx.fillStyle = '#d9a441';
      ctx.font = '800 32px system-ui, sans-serif';
      ctx.fillText(meta.scoreText, REPLAY_WIDTH / 2, boardY + boardSize + 96);
    }
  }

  function drawFinal() {
    drawBoard(fens[fens.length - 1], playedSans[playedSans.length - 1] || '');
    ctx.fillStyle = 'rgba(6, 20, 15, 0.82)';
    ctx.fillRect(30, 400, REPLAY_WIDTH - 60, 330);
    ctx.strokeStyle = '#d9a441';
    ctx.lineWidth = 4;
    ctx.strokeRect(30, 400, REPLAY_WIDTH - 60, 330);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d9a441';
    ctx.font = '900 72px system-ui, sans-serif';
    ctx.fillText(title.headline, REPLAY_WIDTH / 2, 505);
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 38px system-ui, sans-serif';
    wrapText(ctx, title.subline, REPLAY_WIDTH / 2, 575, 620, 44, 3);
    ctx.font = '700 30px system-ui, sans-serif';
    ctx.fillStyle = '#a9e8cf';
    const points = [
      meta.result,
      meta.whiteElo ? `${whiteLabel}: ${meta.whiteElo}` : null,
      meta.blackElo ? `${blackLabel}: ${meta.blackElo}` : null,
      meta.scoreText,
      dateText,
    ].filter(Boolean).join(' · ');
    wrapText(ctx, points, REPLAY_WIDTH / 2, 665, 620, 36, 2);
  }

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, mimeType
    ? { mimeType, videoBitsPerSecond: 1_200_000 }
    : { videoBitsPerSecond: 1_200_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });

  drawBoard(fens[0], '');
  recorder.start(250);
  const totalSteps = fens.length + 2;
  let step = 0;
  const progress = () => {
    step += 1;
    if (meta.onProgress) meta.onProgress(Math.min(1, step / totalSteps));
  };
  await wait(1200); progress(); // intro
  const interval = moveIntervalMs(playedSans.length);
  for (let i = 1; i < fens.length; i++) {
    drawBoard(fens[i], `${Math.ceil(i / 2)}${i % 2 ? '.' : '...'} ${playedSans[i - 1]}`);
    progress();
    await wait(interval);
  }
  drawFinal(); progress();
  await wait(2600); // final CHECKMATE / Victoria overlay
  recorder.stop();
  await stopped;
  if (meta.onProgress) meta.onProgress(1);

  const type = recorder.mimeType || mimeType || 'video/webm';
  const blob = new Blob(chunks, { type });
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  return { blob, url: URL.createObjectURL(blob), filename: videoFilename(meta, ext), mimeType: type };
}

async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    binary += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

// Sends the proof video through the send-replay-email Edge Function.
// The Brevo key lives only in Supabase secrets — never in this code.
export async function sendReplayEmail(blob, meta = {}) {
  if (!blob) return { ok: false, error: 'no-video' };
  if (blob.size > MAX_EMAIL_VIDEO_BYTES) return { ok: false, error: 'too-large' };
  let supabase; let supabaseConfigured;
  try {
    ({ supabase, supabaseConfigured } = await import('./supabase.js'));
  } catch {
    return { ok: false, error: 'not-configured' };
  }
  if (!supabaseConfigured || !supabase) return { ok: false, error: 'not-configured' };
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session) return { ok: false, error: 'no-session' };
  const title = replayTitle(meta);
  const { data, error } = await supabase.functions.invoke('send-replay-email', {
    body: {
      whiteName: meta.whiteName, blackName: meta.blackName,
      whiteElo: meta.whiteElo, blackElo: meta.blackElo,
      teamWhite: meta.teamWhite || [], teamBlack: meta.teamBlack || [],
      result: meta.result, reason: meta.reason,
      winnerName: title.winner, loserName: title.loser,
      headline: title.headline, subline: title.subline,
      scoreText: meta.scoreText || '', mode: meta.mode || '', moves: Array.isArray(meta.moves) ? meta.moves.join(' ') : (meta.moves || ''), white: meta.whiteName, black: meta.blackName, summary: `${title.headline} ${title.subline} ${meta.result || ''} ${meta.scoreText || ''}`.trim(),
      filename: meta.filename || videoFilename(meta),
      mime: blob.type || 'video/webm',
      videoBase64: await blobToBase64(blob),
    },
  });
  if (error) {
    let detail = error.message || 'function-error';
    try { const j = await error.context?.json(); if (j?.error) detail = j.error; } catch { /* keep message */ }
    return { ok: false, error: detail };
  }
  if (data && data.ok === false) return { ok: false, error: data.error || 'send-failed' };
  return { ok: true };
}
