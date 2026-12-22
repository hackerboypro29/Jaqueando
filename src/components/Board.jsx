import { useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { t } from '../lib/i18n.js';

/**
 * Chess board. Props:
 * fen, orientation ('w'|'b'), interactive, movableColor ('w'|'b'|null),
 * onMove({from,to,promotion}) -> bool, lastMove {from,to}, hint {from,to},
 * boardTheme, showCoordinates, autoQueen, lang
 */
export default function Board({
  fen, orientation = 'w', interactive = true, movableColor = null,
  onMove, lastMove = null, hint = null, boardTheme = 'emerald',
  showCoordinates = true, autoQueen = false, lang = 'es',
}) {
  const [selected, setSelected] = useState(null);
  const [promotion, setPromotion] = useState(null); // {from,to,color}
  const [dragFrom, setDragFrom] = useState(null);

  const chess = useMemo(() => {
    try { return new Chess(fen); } catch { return new Chess(); }
  }, [fen]);

  const board = chess.board();
  const pieceAt = {};
  for (const row of board) for (const sq of row) if (sq) pieceAt[sq.square] = sq;

  const turn = chess.turn();
  const canMoveColor = movableColor || turn;
  const legalTargets = useMemo(() => {
    if (!selected) return {};
    const map = {};
    for (const m of chess.moves({ square: selected, verbose: true })) {
      map[m.to] = m;
    }
    return map;
  }, [chess, selected]);

  const kingInCheck = useMemo(() => {
    if (!chess.inCheck()) return null;
    for (const row of board) for (const sq of row) {
      if (sq && sq.type === 'k' && sq.color === turn) return sq.square;
    }
    return null;
  }, [chess, board, turn]);

  function attemptMove(from, to) {
    const moves = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!moves.length) return false;
    const promo = moves.find((m) => m.promotion);
    if (promo && !autoQueen) {
      setPromotion({ from, to, color: chess.get(from)?.color || 'w' });
      return true;
    }
    const ok = onMove && onMove({ from, to, promotion: promo ? 'q' : undefined });
    if (ok) setSelected(null);
    return ok;
  }

  function handleSquareClick(square) {
    if (!interactive || promotion) return;
    const piece = pieceAt[square];
    if (selected && legalTargets[square]) {
      attemptMove(selected, square);
      return;
    }
    if (piece && piece.color === canMoveColor && piece.color === turn) {
      setSelected(selected === square ? null : square);
    } else {
      setSelected(null);
    }
  }

  const files = orientation === 'w' ? 'abcdefgh' : 'hgfedcba';
  const ranks = orientation === 'w' ? '87654321' : '12345678';
  const squares = [];
  for (const rank of ranks) for (const file of files) squares.push(file + rank);

  return (
    <div className={`board-wrap board-${boardTheme}`}>
      <div className="board" role="grid" aria-label="Chess board">
        {squares.map((square, idx) => {
          const file = square[0];
          const rank = square[1];
          const isLight = (file.charCodeAt(0) + Number(rank)) % 2 === 0;
          const piece = pieceAt[square];
          const target = legalTargets[square];
          const classes = [
            'square', isLight ? 'light' : 'dark',
            selected === square ? 'selected' : '',
            lastMove && (lastMove.from === square || lastMove.to === square) ? 'last-move' : '',
            kingInCheck === square ? 'in-check' : '',
            hint && (hint.from === square || hint.to === square) ? 'hint-square' : '',
          ].join(' ');
          const showFile = showCoordinates && idx >= 56;
          const showRank = showCoordinates && idx % 8 === 0;
          return (
            <button
              key={square}
              type="button"
              className={classes}
              aria-label={square}
              onClick={() => handleSquareClick(square)}
              onDragOver={(e) => { if (dragFrom) e.preventDefault(); }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom && interactive) attemptMove(dragFrom, square);
                setDragFrom(null);
              }}
            >
              {showRank && <span className="coord coord-rank">{rank}</span>}
              {showFile && <span className="coord coord-file">{file}</span>}
              {target && !target.captured && <span className="move-dot" />}
              {target && target.captured && <span className="capture-ring" />}
              {piece && (
                <span
                  className={`piece piece-${piece.color}`}
                  draggable={interactive && piece.color === canMoveColor && piece.color === turn}
                  onDragStart={(e) => { setDragFrom(square); setSelected(square); e.dataTransfer.effectAllowed = 'move'; }}
                  onDragEnd={() => setDragFrom(null)}
                >
                  <img className="piece-img" src={`${import.meta.env.BASE_URL}pieces/${piece.color}${piece.type.toUpperCase()}.svg`} alt="" draggable={false} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      {promotion && (
        <div className="promotion-overlay" role="dialog" aria-label={t(lang, 'promoteTo')}>
          <div className="promotion-box">
            <p>{t(lang, 'promoteTo')}</p>
            <div className="promotion-choices">
              {['q', 'r', 'b', 'n'].map((type) => (
                <button
                  key={type}
                  type="button"
                  className={`promotion-choice piece-${promotion.color}`}
                  onClick={() => {
                    const ok = onMove && onMove({ from: promotion.from, to: promotion.to, promotion: type });
                    if (ok) setSelected(null);
                    setPromotion(null);
                  }}
                >
                  <img className="piece-img" src={`${import.meta.env.BASE_URL}pieces/${promotion.color}${type.toUpperCase()}.svg`} alt="" draggable={false} />
                </button>
              ))}
            </div>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setPromotion(null)}>
              {lang === 'en' ? 'Cancel' : 'Cancelar'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
