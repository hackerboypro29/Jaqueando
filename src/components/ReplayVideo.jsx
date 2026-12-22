import { useEffect, useRef, useState } from 'react';
import { generateReplayVideo, sendReplayEmail, replayTitle } from '../lib/replayVideo.js';
import { t } from '../lib/i18n.js';

// Auto-generates the proof video when a game finishes. meta.key must be
// stable per finished game (game id + result) so it generates once.
// Generation runs in the background: rematch/close are never blocked.
export default function ReplayVideoPanel({ meta, lang }) {
  const [state, setState] = useState('idle'); // idle|generating|ready|error
  const [progress, setProgress] = useState(0);
  const [video, setVideo] = useState(null); // {blob,url,filename}
  const [emailStatus, setEmailStatus] = useState('');
  const startedRef = useRef(null);
  const urlRef = useRef(null);

  useEffect(() => {
    if (!meta || !meta.key || startedRef.current === meta.key) return undefined;
    startedRef.current = meta.key;
    let cancelled = false;
    setState('generating');
    setProgress(0);
    setVideo(null);
    setEmailStatus('');
    (async () => {
      try {
        const out = await generateReplayVideo({
          ...meta, lang, onProgress: (p) => { if (!cancelled) setProgress(p); },
        });
        if (cancelled) { URL.revokeObjectURL(out.url); return; }
        urlRef.current = out.url;
        setVideo(out);
        setState('ready');
        setEmailStatus('sending');
        const sent = await sendReplayEmail(out.blob, { ...meta, filename: out.filename });
        if (cancelled) return;
        setEmailStatus(sent.ok ? 'sent'
          : sent.error === 'too-large' ? 'too-large'
          : sent.error === 'no-session' ? 'no-session' : `failed:${sent.error || 'unknown'}`);
      } catch {
        if (!cancelled) setState('error');
      }
    })();
    return () => { cancelled = true; };
  }, [meta, lang]);

  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);

  if (!meta) return null;
  const title = replayTitle({ ...meta, lang });
  const canShare = Boolean(video && navigator.canShare && navigator.share
    && navigator.canShare({ files: [new File([video.blob], video.filename, { type: video.blob.type })] }));

  async function share() {
    try {
      await navigator.share({
        title: `Jaqueando — ${title.headline}`,
        text: title.subline,
        files: [new File([video.blob], video.filename, { type: video.blob.type })],
      });
    } catch { /* user cancelled */ }
  }

  const emailText = {
    sending: t(lang, 'replayEmailSending'),
    sent: t(lang, 'replayEmailSent'),
    failed: t(lang, 'replayEmailFailed'),
    'too-large': t(lang, 'replayEmailTooLarge'),
    'no-session': t(lang, 'replayEmailNoSession'),
  }[emailStatus] || (emailStatus.startsWith('failed:') ? `${t(lang, 'replayEmailFailed')} (${emailStatus.slice(7)})` : '');

  return (
    <section className="replay-video card" aria-live="polite">
      <h3>🎬 {t(lang, 'replayVideo')}</h3>
      <p className="replay-headline">{title.headline}</p>
      <p className="muted">{title.subline}{meta.result ? ` · ${meta.result}` : ''}</p>
      <p className="replay-notice">📹 {t(lang, 'replayNotice')}</p>
      {state === 'generating' && (
        <>
          <p>{t(lang, 'replayGenerating')} {Math.round(progress * 100)}%</p>
          <div className="replay-progress"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
        </>
      )}
      {state === 'error' && <p className="form-error">{t(lang, 'replayUnsupported')}</p>}
      {state === 'ready' && video && (
        <>
          <video className="replay-player" src={video.url} controls playsInline preload="metadata" />
          <div className="btn-row">
            <a className="btn btn-gold" href={video.url} download={video.filename}>
              ⬇️ {t(lang, 'replayDownload')}
            </a>
            {canShare && (
              <button type="button" className="btn btn-primary" onClick={share}>
                📤 {t(lang, 'replayShare')}
              </button>
            )}
          </div>
        </>
      )}
      {emailText && <p className="replay-email-status">{emailText}</p>}
    </section>
  );
}
