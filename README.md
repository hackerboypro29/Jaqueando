# ♞ Jaqueando — Ajedrez gratis en español

**Live (when deployed):** https://hackerboypro29.github.io/Jaqueando/

Jaqueando is an original, free chess website in Spanish and English: play vs
computer, play real people online with Elo, solve daily puzzles, climb the
leaderboard, follow players and learn chess. React + Vite + chess.js +
Supabase, hosted on GitHub Pages. No Chess.com branding or assets — original
design (deep slate + emerald + gold), SVG pieces, WebAudio sounds.

## Features

- **Vs Computer** — 6 levels (~400–2300 Elo) powered by Jaqueando's own
  alpha-beta engine (piece-square tables, quiescence, move ordering),
  click + drag moves, legal-move dots, promotion picker, clocks
  (none / 1+0 / 3+2 / 5+0 / 10+0), hints, undo, draw offers, evaluation bar,
  opening names, captured pieces, sounds, rematch with colors swapped.
- **Online** — Supabase Auth accounts, matchmaking queue by time control,
  private games by room code, realtime moves + chat + presence, clocks,
  draw offers, rematches, Elo per category (bullet/blitz/rapid + overall).
- **Team chess (2v2 / 4v4)** — random teams via matchmaking queue or a
  private team room code, in two modes: **Relay** (one board, teammates
  share a color and rotate moves, team chat) and **Points** (parallel
  1v1 boards, live team scoreboard, win = 1, draw = 0.5). Bigger board
  in team modes only. **Party admin** in private team rooms: the owner
  can start early with uneven teams (others late-join by code/invite
  link up to the 4/8 limit), kick players, and reset the lobby code
  from inside (kicked players can only return with the new code);
  empty seats and invite copy are shown in the lobby and in game.
  Schema: `supabase-teams.sql` + `supabase-party.sql` (both merged
  into `supabase.sql`).
- **Users** — username at signup, profiles (avatar color, bio, country),
  player search, public profiles, follow/unfollow, recent games with replay.
- **Leaderboard** — overall / bullet / blitz / rapid / puzzles, top 100,
  medals, search, your row highlighted.
- **Puzzles** — 16 curated tactics (mates, forks, pins, discovered checks,
  queen sacrifice) with hints, solution reveal, puzzle Elo + streak,
  plus a puzzle of the day.
- **Learn** — pieces, mate patterns, openings, tactics, endgames (ES/EN).
- **History** — local computer games + online games, move-by-move replay.
- **Settings** — ES/EN, dark/light, 4 board themes, sound, coordinates,
  auto-queen. Everything persists in localStorage.
- **Verification flow** — beautiful email-verified page that counts down
  and redirects straight to Play; expired-link page with resend;
  password recovery landing page.
- **SEO** — canonical/OG/Twitter/JSON-LD, Spanish + English landing pages,
  sitemap, robots, OG image, knight favicon.
- **Guest mode** — with no Supabase env vars the site still loads:
  computer games and puzzles work, with a clear setup notice.

## Run locally

```bash
npm install
npm run dev     # http://localhost:5173/Jaqueando/
npm test        # engine + puzzle + rules tests
npm run build   # production build into dist/
```

Copy `.env.example` to `.env.local` and fill in your Supabase URL +
publishable key to enable accounts/online locally.

## Deploy checklist (GitHub + Supabase + Brevo)

1. **Supabase**: create a new project named `jaqueando` (the database
   password is yours to set and keep — never share it). In the SQL Editor,
   run the whole [`supabase.sql`](supabase.sql) file once.
2. **Supabase Auth → URL Configuration**:
   - Site URL: `https://hackerboypro29.github.io/Jaqueando/`
   - Redirect URLs: add `https://hackerboypro29.github.io/Jaqueando/`
     (and `http://localhost:5173/Jaqueando/` for local dev if wanted).
   - Keep **Confirm email** ON.
3. **Brevo SMTP** (Supabase Auth → SMTP Settings): enable custom SMTP with
   Brevo (`smtp-relay.brevo.com`, port 587, your Brevo login + an SMTP key
   you generate in Brevo — paste it only into Supabase, never into code),
   sender name `Jaqueando`. Raise the auth email rate limit if needed.
4. **Email templates** (Supabase Auth → Email Templates):
   - *Confirm signup*: paste [`email-verificacion.txt`](email-verificacion.txt)
     (subject is on the first line, HTML below it).
   - *Reset password*: paste [`email-reset.txt`](email-reset.txt).
   Both preserve `{{ .ConfirmationURL }}` exactly.
5. **GitHub repo** `hackerboypro29/Jaqueando`: push this code to `main`,
   then Settings → Pages → Source: **GitHub Actions**.
6. **GitHub Actions secrets** (Settings → Secrets and variables → Actions):
   - `VITE_SUPABASE_URL` — `https://<project-ref>.supabase.co`
   - `VITE_SUPABASE_PUBLISHABLE_KEY` — the publishable/anon key only.
     **Never** put the `service_role` key or DB password in GitHub or code.
7. Push (or re-run the workflow) and verify the live site, signup email,
   verification redirect to Play, and a two-account online game.

## Honest limits

- **Client-trusted online play.** Moves are validated by chess.js in each
  browser and results are reported by the players' browsers. The
  `jaq_finish_game` RPC validates participants and applies Elo exactly
  once, and guard triggers stop direct rating/result edits — but there is
  no server engine or anti-cheat, so a determined cheater could still lie
  about a result. Built for friendly/community play.
- **No TURN/server clock authority.** Clocks are computed from stored
  remaining time + last-move timestamp; small drift is possible.
- **Free Supabase limits.** Free projects pause after inactivity and have
  connection/storage caps; the site degrades to guest mode if the database
  is unreachable. Brevo free tier caps daily emails.
- **Engine strength** is approximate: levels are named with rough Elo
  targets, not measured against rated opponents.
- Online/auth flows are implemented against the SQL in this repo but must
  be smoke-tested against the real Supabase project after setup.

## Project structure

```
src/
  App.jsx            shell, routing (hash), auth session, settings
  components/        Board, shared UI (player bars, move list, replay…)
  pages/             Computer, Online, Puzzles, Account, Pages (home…)
  lib/               engine, puzzles/openings/lessons, i18n, supabase, util
public/              SEO pages, sitemap, robots, favicon, OG image
supabase.sql         tables, RLS, RPCs, realtime (jaq_ prefix)
email-*.txt          Brevo/Supabase auth email templates
tests/run.mjs        engine + puzzle + rules tests (npm test)
```

## License

MIT — see [LICENSE](LICENSE).
