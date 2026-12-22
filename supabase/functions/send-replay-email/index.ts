// Jaqueando proof-video email with beautiful HTML/CSS.
// Secrets (Supabase Edge Function secrets, never in code):
//   BREVO_API_KEY    - Brevo transactional API key (Luis pastes it himself)
//   BREVO_FROM_EMAIL - sender address (hackerboypro29@gmail.com)
//   REPLAY_TO_EMAIL  - Luis inbox that also receives every proof video
import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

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
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);

  const auth = req.headers.get('Authorization') || '';
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: auth } } },
  );
  const { data: userData } = await supabase.auth.getUser();
  const user = userData?.user;
  if (!user?.email) return json({ error: 'unauthorized' }, 401);

  let payload: Record<string, any>;
  try { payload = await req.json(); } catch { return json({ error: 'bad-json' }, 400); }

  const videoBase64 = String(payload?.videoBase64 || '');
  const filename = String(payload?.filename || 'jaqueando-replay.mp4')
    .replace(/[^\w.-]+/g, '_');
  const summary = String(payload?.summary || '').slice(0, 300);
  const moves = Array.isArray(payload?.moves)
    ? payload.moves.join(' ').slice(0, 20000)
    : String(payload?.moves || '').slice(0, 20000);
  const white = String(payload?.white || payload?.whiteName || 'Blancas').slice(0, 200);
  const black = String(payload?.black || payload?.blackName || 'Negras').slice(0, 200);
  const result = String(payload?.result || '').slice(0, 40);
  const headline = String(payload?.headline || 'JAQUEANDO').slice(0, 80);
  const subline = String(payload?.subline || summary).slice(0, 200);
  const scoreText = String(payload?.scoreText || '').slice(0, 200);
  const mode = String(payload?.mode || '').slice(0, 80);

  const hasVideo = videoBase64.length > 100 && videoBase64.length < 9000000;
  if (!hasVideo && !moves) return json({ error: 'nothing-to-send' }, 400);

  const brevoKey = Deno.env.get('BREVO_API_KEY');
  const fromEmail = Deno.env.get('BREVO_FROM_EMAIL') || Deno.env.get('REPLAY_FROM_EMAIL');
  const proofEmail = Deno.env.get('REPLAY_TO_EMAIL');
  if (!brevoKey || !fromEmail) return json({ error: 'email-not-configured' }, 503);

  const recipients = [{ email: user.email }];
  if (proofEmail && proofEmail.toLowerCase() !== user.email.toLowerCase()) {
    recipients.push({ email: proofEmail });
  }

  const subject = `♟️ Jaqueando: ${headline} — ${white} vs ${black}${result ? ` (${result})` : ''}`;

  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jaqueando — Video de la partida</title></head>
<body style="margin:0;padding:0;background:#07150f;font-family:Arial,Helvetica,sans-serif;color:#eef4f1;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:radial-gradient(circle at top,#14532d 0,#07150f 55%);padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:linear-gradient(160deg,#0d2b21,#123524);border:2px solid #d9a441;border-radius:20px;overflow:hidden;box-shadow:0 18px 50px rgba(0,0,0,.45);">
        <tr><td style="padding:34px 30px 10px;text-align:center;">
          <div style="font-size:44px;line-height:1;">♞</div>
          <p style="margin:10px 0 0;color:#d9a441;font-weight:900;letter-spacing:4px;font-size:14px;">JAQUEANDO</p>
          <h1 style="margin:14px 0 6px;color:#d9a441;font-size:46px;line-height:1.05;font-weight:900;">${esc(headline)}</h1>
          <p style="margin:0;color:#ffffff;font-size:22px;font-weight:800;">${esc(subline)}</p>
          <p style="margin:14px 0 0;color:#a9e8cf;font-size:15px;">🎬 El video de la partida va adjunto como prueba.</p>
        </td></tr>
        <tr><td style="padding:22px 30px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:rgba(255,255,255,.05);border:1px solid #2c5c47;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#a9e8cf;font-weight:800;">⚪ Blancas / White</td>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#ffffff;font-weight:700;">${esc(white)}</td>
            </tr>
            <tr>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#a9e8cf;font-weight:800;">⚫ Negras / Black</td>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#ffffff;font-weight:700;">${esc(black)}</td>
            </tr>
            ${result ? `<tr>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#a9e8cf;font-weight:800;">🏆 Resultado / Result</td>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#d9a441;font-weight:900;font-size:18px;">${esc(result)}</td>
            </tr>` : ''}
            ${scoreText ? `<tr>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#a9e8cf;font-weight:800;">⭐ Puntos / Points</td>
              <td style="padding:14px 16px;border-bottom:1px solid #2c5c47;color:#ffffff;font-weight:700;">${esc(scoreText)}</td>
            </tr>` : ''}
            ${mode ? `<tr>
              <td style="padding:14px 16px;color:#a9e8cf;font-weight:800;">♟️ Modo / Mode</td>
              <td style="padding:14px 16px;color:#ffffff;font-weight:700;">${esc(mode)}</td>
            </tr>` : ''}
          </table>
          ${moves ? `<div style="margin-top:20px;background:#07150f;border:1px solid #2c5c47;border-radius:14px;padding:16px;">
            <p style="margin:0 0 8px;color:#d9a441;font-weight:900;letter-spacing:2px;font-size:12px;">JUGADAS / MOVES</p>
            <p style="margin:0;color:#eef4f1;font-family:Consolas,Menlo,monospace;font-size:14px;line-height:1.6;word-break:break-word;">${esc(moves)}</p>
          </div>` : ''}
          <div style="text-align:center;padding:26px 0 8px;">
            <a href="https://hackerboypro29.github.io/Jaqueando/" style="display:inline-block;background:linear-gradient(135deg,#d9a441,#f3c969);color:#07150f;text-decoration:none;font-weight:900;font-size:17px;padding:14px 30px;border-radius:999px;box-shadow:0 8px 24px rgba(217,164,65,.35);">▶ Jugar en Jaqueando</a>
          </div>
          <p style="text-align:center;color:#8fb8a6;font-size:13px;margin:14px 0 4px;">Jaqueando — ajedrez en línea en español e inglés · computadora, usuarios, equipos 2v2 y 4v4, puzzles y leaderboards con Elo.</p>
        </td></tr>
      </table>
      <p style="color:#5f8574;font-size:12px;margin:18px 0 0;">hackerboypro29.github.io/Jaqueando</p>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    `JAQUEANDO — ${headline}`,
    subline,
    `Blancas/White: ${white}`,
    `Negras/Black: ${black}`,
    result ? `Resultado/Result: ${result}` : '',
    scoreText ? `Puntos/Points: ${scoreText}` : '',
    moves ? `Jugadas/Moves: ${moves}` : '',
    'El video de la partida va adjunto como prueba.',
    'https://hackerboypro29.github.io/Jaqueando/',
  ].filter(Boolean).join('\n');

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': brevoKey, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Jaqueando', email: fromEmail },
      to: recipients,
      subject,
      htmlContent: html,
      textContent: text,
      ...(hasVideo ? { attachment: [{ content: videoBase64, name: filename }] } : {}),
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    console.error('Brevo error', res.status, detail.slice(0, 500));
    return json({ error: 'email-failed', detail: detail.slice(0, 300) }, 502);
  }
  return json({ ok: true, attached: hasVideo });
});
