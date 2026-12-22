// Jaqueando proof-video email. Secrets (set in Supabase, never in code):
//   BREVO_API_KEY   - Brevo transactional API key (Luis pastes it himself)
//   REPLAY_TO_EMAIL - inbox that receives every game video as proof
// Deploy: supabase functions deploy send-replay-email
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_BASE64_CHARS = 10 * 1024 * 1024; // ~7.5 MB video

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function esc(s: unknown) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405);

  // Require a signed-in Jaqueando user (Supabase JWT). The platform also
  // verifies the JWT when verify_jwt is on; this is a belt-and-suspenders
  // presence/shape check so anonymous calls never send email.
  const auth = req.headers.get('Authorization') || '';
  if (!/^Bearer\s+[\w-]+\.[\w-]+\.[\w-]+$/.test(auth)) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }

  const brevoKey = Deno.env.get('BREVO_API_KEY');
  const toEmail = Deno.env.get('REPLAY_TO_EMAIL');
  if (!brevoKey || !toEmail) return json({ ok: false, error: 'secrets-not-set' }, 500);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ ok: false, error: 'bad-json' }, 400); }

  const {
    whiteName, blackName, whiteElo, blackElo, teamWhite, teamBlack,
    result, reason, winnerName, loserName, headline, subline,
    scoreText, mode, filename, mime, videoBase64,
  } = body as Record<string, any>;

  if (!videoBase64 || typeof videoBase64 !== 'string') {
    console.error('missing videoBase64', Object.keys(body));
    return json({ ok: false, error: 'missing-fields' }, 400);
  }
  if (videoBase64.length > MAX_BASE64_CHARS) {
    return json({ ok: false, error: 'too-large' }, 413);
  }
  const safeWhite = whiteName || 'Blancas';
  const safeBlack = blackName || 'Negras';
  const safeResult = result || '';
  const safeFilename = String(filename || 'jaqueando-partida.webm')
    .replace(/[^\w.-]+/g, '-').replace(/^-+/, '') || 'jaqueando-partida.webm';

  const whiteTeam = Array.isArray(teamWhite) && teamWhite.length ? teamWhite : [safeWhite];
  const blackTeam = Array.isArray(teamBlack) && teamBlack.length ? teamBlack : [safeBlack];
  const title = headline || 'JAQUEANDO';
  const sub = subline || (winnerName && loserName ? `Victoria contra ${loserName}` : String(safeResult));
  const subject = `♟️ Jaqueando ${title}: ${whiteTeam.join(' + ')} vs ${blackTeam.join(' + ')} (${safeResult})`;

  const html = `<!doctype html><html><body style="margin:0;background:#0a1f18;font-family:Arial,sans-serif;color:#eef4f1">
  <div style="max-width:640px;margin:0 auto;padding:28px 20px">
    <div style="border:2px solid #d9a441;border-radius:16px;padding:28px;background:linear-gradient(160deg,#0d2b21,#123524);text-align:center">
      <p style="color:#d9a441;font-weight:900;letter-spacing:3px;margin:0">JAQUEANDO</p>
      <h1 style="color:#d9a441;font-size:44px;margin:10px 0 4px">${esc(title)}</h1>
      <p style="font-size:22px;font-weight:800;margin:0 0 18px">${esc(sub)}</p>
      <table style="width:100%;border-collapse:collapse;text-align:left">
        <tr><td style="padding:8px;border-bottom:1px solid #2c5c47"><strong>Blancas / White</strong></td>
            <td style="padding:8px;border-bottom:1px solid #2c5c47">${esc(whiteTeam.join(' + '))}${whiteElo ? ` · Elo ${esc(whiteElo)}` : ''}</td></tr>
        <tr><td style="padding:8px;border-bottom:1px solid #2c5c47"><strong>Negras / Black</strong></td>
            <td style="padding:8px;border-bottom:1px solid #2c5c47">${esc(blackTeam.join(' + '))}${blackElo ? ` · Elo ${esc(blackElo)}` : ''}</td></tr>
        <tr><td style="padding:8px;border-bottom:1px solid #2c5c47"><strong>Resultado / Result</strong></td>
            <td style="padding:8px;border-bottom:1px solid #2c5c47">${esc(safeResult)}${reason ? ` · ${esc(reason)}` : ''}</td></tr>
        ${scoreText ? `<tr><td style="padding:8px;border-bottom:1px solid #2c5c47"><strong>Puntos / Points</strong></td>
            <td style="padding:8px;border-bottom:1px solid #2c5c47">${esc(scoreText)}</td></tr>` : ''}
        ${mode ? `<tr><td style="padding:8px"><strong>Modo / Mode</strong></td>
            <td style="padding:8px">${esc(mode)}</td></tr>` : ''}
      </table>
      <p style="color:#a9e8cf">El video de la partida va adjunto como prueba. / The game video is attached as proof.</p>
      <p><a href="https://hackerboypro29.github.io/Jaqueando/" style="color:#d9a441;font-weight:800">Jugar en Jaqueando</a></p>
    </div>
  </div></body></html>`;

  const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': brevoKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'Jaqueando', email: 'hackerboypro29@gmail.com' },
      to: [{ email: toEmail }],
      subject,
      htmlContent: html,
      attachment: [{ name: safeFilename, content: videoBase64 }],
    }),
  });

  if (!brevoRes.ok) {
    const detail = await brevoRes.text().catch(() => '');
    console.error('Brevo error', brevoRes.status, detail.slice(0, 300));
    return json({ ok: false, error: 'brevo-failed' }, 502);
  }
  return json({ ok: true, mime: mime || 'video/webm' });
});
