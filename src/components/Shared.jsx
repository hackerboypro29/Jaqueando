import { useEffect, useState } from 'react';
import { capturedInfo, formatClock, pgnToFens } from '../lib/util.js';
import { t } from '../lib/i18n.js';
import Board from './Board.jsx';

export function Avatar({ name = '?', color = '#0e9f6e', size = 40 }) {
  return (
    <span className="avatar" style={{ background: color, width: size, height: size, fontSize: size * 0.45 }}>
      {(name || '?').trim().charAt(0).toUpperCase()}
    </span>
  );
}

export function PlayerBar({ name, sub, color, fen, clockMs, active, lang }) {
  const info = capturedInfo(fen);
  const captured = color === 'w' ? info.capturedByWhite : info.capturedByBlack;
  const capturedColor = color === 'w' ? 'b' : 'w';
  const diff = color === 'w' ? info.material : -info.material;
  return (
    <div className={`player-bar ${active ? 'active' : ''}`}>
      <div className="player-bar-info">
        <span className={`color-dot ${color === 'w' ? 'dot-white' : 'dot-black'}`} />
        <div>
          <div className="player-bar-name">{name}</div>
          {sub && <div className="player-bar-sub">{sub}</div>}
        </div>
        <div className="captured-pieces" aria-label={t(lang, 'captured')}>
          {captured.map((type, i) => (
            <img key={i} className="captured-img" src={`${import.meta.env.BASE_URL}pieces/${capturedColor}${type.toUpperCase()}.svg`} alt="" />
          ))}
          {diff > 0 && <span className="material-diff">+{diff}</span>}
        </div>
      </div>
      <div className={`clock ${clockMs != null && clockMs < 20000 ? 'clock-low' : ''} ${active ? 'clock-active' : ''}`}>
        {formatClock(clockMs)}
      </div>
    </div>
  );
}

export function MoveList({ sans, lang }) {
  const rows = [];
  for (let i = 0; i < sans.length; i += 2) rows.push([i / 2 + 1, sans[i], sans[i + 1] || '']);
  return (
    <div className="move-list" aria-label={t(lang, 'moves')}>
      {rows.length === 0 && <p className="muted">—</p>}
      {rows.map(([num, white, black]) => (
        <div className="move-row" key={num}>
          <span className="move-num">{num}.</span>
          <span className="move-san">{white}</span>
          <span className="move-san">{black}</span>
        </div>
      ))}
    </div>
  );
}

export function EvalBar({ centipawns, orientation = 'w', lang }) {
  const cp = Math.max(-1200, Math.min(1200, centipawns || 0));
  const whitePct = 50 + 50 * (2 / (1 + Math.exp(-cp / 350)) - 1);
  const pct = orientation === 'w' ? whitePct : 100 - whitePct;
  const label = Math.abs(cp) >= 9000 ? '#' : (cp / 100).toFixed(1);
  return (
    <div className="eval-wrap" title={`${t(lang, 'evaluation')}: ${label}`}>
      <div className="eval-bar">
        <div className="eval-white" style={{ height: `${pct}%` }} />
      </div>
      <span className="eval-label">{label}</span>
    </div>
  );
}

export function GameOverModal({ title, sub, lang, onRematch, onClose, rematchLabel }) {
  return (
    <div className="modal-overlay" role="dialog" aria-modal="true">
      <div className="modal-box">
        <div className="modal-knight"><img src={`${import.meta.env.BASE_URL}pieces/bN.svg`} alt="" /></div>
        <h2>{title}</h2>
        {sub && <p className="muted">{sub}</p>}
        <div className="modal-actions">
          {onRematch && <button type="button" className="btn btn-primary" onClick={onRematch}>{rematchLabel || t(lang, 'rematch')}</button>}
          <button type="button" className="btn btn-ghost" onClick={onClose}>{t(lang, 'newGame')}</button>
        </div>
      </div>
    </div>
  );
}

export function Replay({ pgn, lang, boardTheme, showCoordinates }) {
  const { fens, sans } = pgnToFens(pgn || '');
  const [idx, setIdx] = useState(fens.length - 1);
  const [orientation, setOrientation] = useState('w');
  useEffect(() => { setIdx(fens.length - 1); }, [pgn]); // eslint-disable-line
  const lastMove = null;
  return (
    <div className="replay">
      <Board fen={fens[Math.min(idx, fens.length - 1)]} orientation={orientation} interactive={false}
        boardTheme={boardTheme} showCoordinates={showCoordinates} lang={lang} lastMove={lastMove} />
      <div className="replay-controls">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setIdx(0)}>⏮</button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setIdx(Math.max(0, idx - 1))}>◀</button>
        <span className="muted">{idx} / {sans.length}{idx > 0 ? ` · ${sans[idx - 1]}` : ''}</span>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setIdx(Math.min(fens.length - 1, idx + 1))}>▶</button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setIdx(fens.length - 1)}>⏭</button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOrientation(orientation === 'w' ? 'b' : 'w')}>
          {t(lang, 'flip')}
        </button>
      </div>
      <MoveList sans={sans} lang={lang} />
    </div>
  );
}
