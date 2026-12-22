-- ============================================================
-- Jaqueando — Supabase schema
-- Run this whole file once in the Supabase SQL Editor of the NEW
-- Jaqueando project (hackerboypro account). Safe to re-run:
-- tables use IF NOT EXISTS, policies/functions are replaced.
--
-- Design notes (honest limits):
-- * Friendly, client-trusted online play. Moves are validated by
--   chess.js in each player's browser; the finish RPC validates
--   participants and applies Elo exactly once, but there is no
--   server engine / anti-cheat. A determined cheater could lie
--   about a result. Good for friends and community play.
-- * Profiles and finished games are public (leaderboard/history).
--   Active games are readable only by their two players; joining
--   a private game happens through a SECURITY DEFINER RPC so the
--   room code is never publicly listable.
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- Tables ----------

create table if not exists public.jaq_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[a-zA-Z0-9_]{3,20}$'),
  display_name text,
  avatar_color text not null default '#0e9f6e',
  bio text check (char_length(coalesce(bio, '')) <= 200),
  country text check (char_length(coalesce(country, '')) <= 30),
  elo_overall int not null default 1200,
  elo_bullet int not null default 1200,
  elo_blitz int not null default 1200,
  elo_rapid int not null default 1200,
  elo_puzzle int not null default 1000,
  wins int not null default 0,
  losses int not null default 0,
  draws int not null default 0,
  games_played int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists jaq_profiles_username_lower_idx
  on public.jaq_profiles (lower(username));

create table if not exists public.jaq_games (
  id uuid primary key default gen_random_uuid(),
  white_id uuid not null references public.jaq_profiles (id) on delete cascade,
  black_id uuid references public.jaq_profiles (id) on delete cascade,
  time_control text not null default '5+0'
    check (time_control in ('1+0', '3+2', '5+0', '10+0')),
  category text not null default 'blitz'
    check (category in ('bullet', 'blitz', 'rapid')),
  status text not null default 'waiting'
    check (status in ('waiting', 'active', 'finished')),
  fen text not null default 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  pgn text not null default '',
  moves jsonb not null default '[]'::jsonb,
  white_ms bigint not null default 300000,
  black_ms bigint not null default 300000,
  last_move_at timestamptz,
  result text check (result in ('1-0', '0-1', '1/2-1/2')),
  winner_id uuid references public.jaq_profiles (id) on delete set null,
  end_reason text,
  room_code text unique,
  draw_offer_by uuid references public.jaq_profiles (id) on delete set null,
  rematch_offer_by uuid references public.jaq_profiles (id) on delete set null,
  rematch_game_id uuid references public.jaq_games (id) on delete set null,
  elo_applied boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists jaq_games_white_idx on public.jaq_games (white_id, status);
create index if not exists jaq_games_black_idx on public.jaq_games (black_id, status);
create index if not exists jaq_games_finished_idx on public.jaq_games (status, updated_at desc);

create table if not exists public.jaq_queue (
  user_id uuid primary key references public.jaq_profiles (id) on delete cascade,
  time_control text not null check (time_control in ('1+0', '3+2', '5+0', '10+0')),
  elo int not null default 1200,
  created_at timestamptz not null default now()
);

create table if not exists public.jaq_chat_messages (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.jaq_games (id) on delete cascade,
  user_id uuid not null references public.jaq_profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists jaq_chat_game_idx on public.jaq_chat_messages (game_id, created_at);

create table if not exists public.jaq_follows (
  follower_id uuid not null references public.jaq_profiles (id) on delete cascade,
  following_id uuid not null references public.jaq_profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  check (follower_id <> following_id)
);

create table if not exists public.jaq_puzzle_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.jaq_profiles (id) on delete cascade,
  puzzle_id text not null,
  solved boolean not null,
  puzzle_rating int,
  created_at timestamptz not null default now()
);
create index if not exists jaq_puzzle_attempts_user_idx
  on public.jaq_puzzle_attempts (user_id, created_at desc);

-- ---------- Helpers ----------

create or replace function public.jaq_category(p_time_control text)
returns text language sql immutable as $$
  select case p_time_control
    when '1+0' then 'bullet'
    when '10+0' then 'rapid'
    else 'blitz'
  end;
$$;

create or replace function public.jaq_base_ms(p_time_control text)
returns bigint language sql immutable as $$
  select case p_time_control
    when '1+0' then 60000
    when '3+2' then 180000
    when '10+0' then 600000
    else 300000
  end;
$$;

create or replace function public.jaq_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists jaq_profiles_touch on public.jaq_profiles;
create trigger jaq_profiles_touch before update on public.jaq_profiles
  for each row execute function public.jaq_touch_updated_at();

drop trigger if exists jaq_games_touch on public.jaq_games;
create trigger jaq_games_touch before update on public.jaq_games
  for each row execute function public.jaq_touch_updated_at();

-- Auto-create a profile when a user signs up (username from metadata).
create or replace function public.jaq_handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_username text;
begin
  v_username := nullif(trim(new.raw_user_meta_data ->> 'username'), '');
  if v_username is null or v_username !~ '^[a-zA-Z0-9_]{3,20}$' then
    v_username := regexp_replace(split_part(new.email, '@', 1), '[^a-zA-Z0-9_]', '', 'g');
    v_username := left(coalesce(nullif(v_username, ''), 'jugador'), 16);
    if char_length(v_username) < 3 then
      v_username := v_username || '29';
    end if;
  end if;
  insert into public.jaq_profiles (id, username)
  values (new.id, v_username)
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists jaq_on_auth_user_created on auth.users;
create trigger jaq_on_auth_user_created
  after insert on auth.users
  for each row execute function public.jaq_handle_new_user();

-- Guard: direct client updates may only change the live position,
-- clocks and offers. Players/result/status change only via RPCs
-- (which run as the function owner, not as 'authenticated').
create or replace function public.jaq_guard_game_update()
returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.white_id is distinct from old.white_id
       or new.black_id is distinct from old.black_id
       or new.status is distinct from old.status
       or new.result is distinct from old.result
       or new.winner_id is distinct from old.winner_id
       or new.elo_applied is distinct from old.elo_applied
       or new.category is distinct from old.category
       or new.time_control is distinct from old.time_control
       or new.room_code is distinct from old.room_code
       or new.rematch_game_id is distinct from old.rematch_game_id then
      raise exception 'that field can only change through the game RPCs';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists jaq_games_guard on public.jaq_games;
create trigger jaq_games_guard before update on public.jaq_games
  for each row execute function public.jaq_guard_game_update();

-- Guard: clients may edit their profile fields and puzzle rating,
-- but game Elo / W-L-D only change through jaq_finish_game.
create or replace function public.jaq_guard_profile_update()
returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.elo_overall is distinct from old.elo_overall
       or new.elo_bullet is distinct from old.elo_bullet
       or new.elo_blitz is distinct from old.elo_blitz
       or new.elo_rapid is distinct from old.elo_rapid
       or new.wins is distinct from old.wins
       or new.losses is distinct from old.losses
       or new.draws is distinct from old.draws
       or new.games_played is distinct from old.games_played then
      raise exception 'ratings only change through finished games';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists jaq_profiles_guard on public.jaq_profiles;
create trigger jaq_profiles_guard before update on public.jaq_profiles
  for each row execute function public.jaq_guard_profile_update();

-- ---------- Row Level Security ----------

alter table public.jaq_profiles enable row level security;
alter table public.jaq_games enable row level security;
alter table public.jaq_queue enable row level security;
alter table public.jaq_chat_messages enable row level security;
alter table public.jaq_follows enable row level security;
alter table public.jaq_puzzle_attempts enable row level security;

-- Profiles: public read (leaderboard), own insert/update.
drop policy if exists jaq_profiles_select on public.jaq_profiles;
create policy jaq_profiles_select on public.jaq_profiles
  for select to anon, authenticated using (true);
drop policy if exists jaq_profiles_insert on public.jaq_profiles;
create policy jaq_profiles_insert on public.jaq_profiles
  for insert to authenticated with check (id = auth.uid());
drop policy if exists jaq_profiles_update on public.jaq_profiles;
create policy jaq_profiles_update on public.jaq_profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Games: participants read their games; finished games are public.
-- Participants update their waiting/active games (moves, offers).
-- Creation/joining/finishing goes through SECURITY DEFINER RPCs.
drop policy if exists jaq_games_select on public.jaq_games;
create policy jaq_games_select on public.jaq_games
  for select to anon, authenticated
  using (status = 'finished' or white_id = auth.uid() or black_id = auth.uid());
drop policy if exists jaq_games_update on public.jaq_games;
create policy jaq_games_update on public.jaq_games
  for update to authenticated
  using ((white_id = auth.uid() or black_id = auth.uid()) and status in ('waiting', 'active', 'finished'))
  with check (white_id = auth.uid() or black_id = auth.uid());

-- Queue: only your own row (matchmaking RPC bypasses via definer).
drop policy if exists jaq_queue_all on public.jaq_queue;
create policy jaq_queue_all on public.jaq_queue
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Chat: only the two players of the game.
drop policy if exists jaq_chat_select on public.jaq_chat_messages;
create policy jaq_chat_select on public.jaq_chat_messages
  for select to authenticated
  using (exists (
    select 1 from public.jaq_games g
    where g.id = game_id and (g.white_id = auth.uid() or g.black_id = auth.uid())
  ));
drop policy if exists jaq_chat_insert on public.jaq_chat_messages;
create policy jaq_chat_insert on public.jaq_chat_messages
  for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.jaq_games g
    where g.id = game_id and (g.white_id = auth.uid() or g.black_id = auth.uid())
  ));

-- Follows: public read, manage your own.
drop policy if exists jaq_follows_select on public.jaq_follows;
create policy jaq_follows_select on public.jaq_follows
  for select to anon, authenticated using (true);
drop policy if exists jaq_follows_insert on public.jaq_follows;
create policy jaq_follows_insert on public.jaq_follows
  for insert to authenticated with check (follower_id = auth.uid());
drop policy if exists jaq_follows_delete on public.jaq_follows;
create policy jaq_follows_delete on public.jaq_follows
  for delete to authenticated using (follower_id = auth.uid());

-- Puzzle attempts: your own only.
drop policy if exists jaq_puzzle_attempts_select on public.jaq_puzzle_attempts;
create policy jaq_puzzle_attempts_select on public.jaq_puzzle_attempts
  for select to authenticated using (user_id = auth.uid());
drop policy if exists jaq_puzzle_attempts_insert on public.jaq_puzzle_attempts;
create policy jaq_puzzle_attempts_insert on public.jaq_puzzle_attempts
  for insert to authenticated with check (user_id = auth.uid());

-- ---------- Grants ----------
grant select on public.jaq_profiles to anon, authenticated;
grant insert, update on public.jaq_profiles to authenticated;
grant select on public.jaq_games to anon, authenticated;
grant update on public.jaq_games to authenticated;
grant select, insert, update, delete on public.jaq_queue to authenticated;
grant select, insert on public.jaq_chat_messages to authenticated;
grant select on public.jaq_follows to anon, authenticated;
grant insert, delete on public.jaq_follows to authenticated;
grant select, insert on public.jaq_puzzle_attempts to authenticated;

-- ---------- RPCs ----------

-- Matchmaking: returns the game row when matched, null while waiting.
-- The waiting player polls this; when a second player arrives the
-- game is created and both sides receive it.
create or replace function public.jaq_find_match(p_time_control text)
returns public.jaq_games
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_elo int;
  v_opponent uuid;
  v_game public.jaq_games;
  v_white uuid;
  v_black uuid;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_time_control not in ('1+0', '3+2', '5+0', '10+0') then
    raise exception 'invalid time control';
  end if;

  -- Already matched / resume an active matchmade game.
  select * into v_game from public.jaq_games
  where status = 'active' and room_code is null
    and (white_id = v_me or black_id = v_me)
    and created_at > now() - interval '2 hours'
  order by created_at desc limit 1;
  if found then return v_game; end if;

  perform pg_advisory_xact_lock(hashtext('jaq_queue_' || p_time_control));
  delete from public.jaq_queue where created_at < now() - interval '2 minutes';

  select elo_overall into v_elo from public.jaq_profiles where id = v_me;
  if v_elo is null then raise exception 'profile not found'; end if;

  select user_id into v_opponent from public.jaq_queue
  where time_control = p_time_control and user_id <> v_me
  order by abs(elo - v_elo), created_at
  limit 1;

  if v_opponent is null then
    insert into public.jaq_queue (user_id, time_control, elo)
    values (v_me, p_time_control, v_elo)
    on conflict (user_id) do update
      set time_control = excluded.time_control, elo = excluded.elo, created_at = now();
    return null;
  end if;

  delete from public.jaq_queue where user_id in (v_me, v_opponent);
  if random() < 0.5 then v_white := v_me; v_black := v_opponent;
  else v_white := v_opponent; v_black := v_me; end if;

  insert into public.jaq_games (
    white_id, black_id, time_control, category, status,
    white_ms, black_ms, last_move_at
  ) values (
    v_white, v_black, p_time_control, public.jaq_category(p_time_control), 'active',
    public.jaq_base_ms(p_time_control), public.jaq_base_ms(p_time_control), now()
  ) returning * into v_game;
  return v_game;
end;
$$;

create or replace function public.jaq_create_private_game(p_time_control text)
returns public.jaq_games
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_code text;
  v_game public.jaq_games;
  v_try int := 0;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_time_control not in ('1+0', '3+2', '5+0', '10+0') then
    raise exception 'invalid time control';
  end if;
  loop
    v_try := v_try + 1;
    v_code := (
      select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789',
        1 + floor(random() * 31)::int, 1), '')
      from generate_series(1, 6)
    );
    begin
      insert into public.jaq_games (
        white_id, time_control, category, status, room_code, white_ms, black_ms
      ) values (
        v_me, p_time_control, public.jaq_category(p_time_control), 'waiting',
        v_code, public.jaq_base_ms(p_time_control), public.jaq_base_ms(p_time_control)
      ) returning * into v_game;
      return v_game;
    exception when unique_violation then
      if v_try > 10 then raise; end if;
    end;
  end loop;
end;
$$;

create or replace function public.jaq_join_private_game(p_room_code text)
returns public.jaq_games
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_game public.jaq_games;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_game from public.jaq_games
  where room_code = upper(trim(p_room_code)) and status = 'waiting'
  for update;
  if not found then raise exception 'room not found or already started'; end if;
  if v_game.white_id = v_me then return v_game; end if;
  update public.jaq_games
  set black_id = v_me, status = 'active', last_move_at = now()
  where id = v_game.id
  returning * into v_game;
  return v_game;
end;
$$;

-- Finish a game exactly once and apply Elo (K=32) to overall + category.
create or replace function public.jaq_finish_game(p_game_id uuid, p_result text, p_reason text)
returns public.jaq_games
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_game public.jaq_games;
  v_white public.jaq_profiles;
  v_black public.jaq_profiles;
  v_winner uuid;
  v_score_white numeric;
  v_expected_white numeric;
  v_delta int;
  v_cat_col text;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_result not in ('1-0', '0-1', '1/2-1/2') then
    raise exception 'invalid result';
  end if;

  select * into v_game from public.jaq_games where id = p_game_id for update;
  if not found then raise exception 'game not found'; end if;
  if v_me <> v_game.white_id and v_me <> coalesce(v_game.black_id, '00000000-0000-0000-0000-000000000000'::uuid) then
    raise exception 'not a player in this game';
  end if;
  if v_game.status = 'finished' then return v_game; end if;
  if v_game.black_id is null then raise exception 'game has not started'; end if;

  v_winner := case p_result
    when '1-0' then v_game.white_id
    when '0-1' then v_game.black_id
    else null
  end;
  v_score_white := case p_result when '1-0' then 1 when '0-1' then 0 else 0.5 end;

  select * into v_white from public.jaq_profiles where id = v_game.white_id for update;
  select * into v_black from public.jaq_profiles where id = v_game.black_id for update;

  v_expected_white := 1 / (1 + power(10, (v_black.elo_overall - v_white.elo_overall) / 400.0));
  v_delta := round(32 * (v_score_white - v_expected_white));
  v_cat_col := 'elo_' || v_game.category;

  update public.jaq_games
  set status = 'finished', result = p_result, winner_id = v_winner,
      end_reason = left(coalesce(p_reason, ''), 40), elo_applied = true,
      draw_offer_by = null
  where id = v_game.id
  returning * into v_game;

  -- Overall + category Elo, W/L/D. Dynamic column via format() with a
  -- whitelisted category value (bullet/blitz/rapid from a CHECK).
  execute format(
    'update public.jaq_profiles set elo_overall = elo_overall + $1, %I = %I + $1,'
    || ' wins = wins + $2, losses = losses + $3, draws = draws + $4,'
    || ' games_played = games_played + 1 where id = $5', v_cat_col, v_cat_col)
    using v_delta,
      (case when p_result = '1-0' then 1 else 0 end),
      (case when p_result = '0-1' then 1 else 0 end),
      (case when p_result = '1/2-1/2' then 1 else 0 end),
      v_game.white_id;
  execute format(
    'update public.jaq_profiles set elo_overall = elo_overall - $1, %I = %I - $1,'
    || ' wins = wins + $2, losses = losses + $3, draws = draws + $4,'
    || ' games_played = games_played + 1 where id = $5', v_cat_col, v_cat_col)
    using v_delta,
      (case when p_result = '0-1' then 1 else 0 end),
      (case when p_result = '1-0' then 1 else 0 end),
      (case when p_result = '1/2-1/2' then 1 else 0 end),
      v_game.black_id;

  return v_game;
end;
$$;

-- Rematch: the player accepting the offer creates the new game with
-- colors swapped and links it from the finished game.
create or replace function public.jaq_create_rematch(p_game_id uuid)
returns public.jaq_games
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_old public.jaq_games;
  v_new public.jaq_games;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_old from public.jaq_games where id = p_game_id for update;
  if not found then raise exception 'game not found'; end if;
  if v_me <> v_old.white_id and v_me <> v_old.black_id then
    raise exception 'not a player in this game';
  end if;
  if v_old.status <> 'finished' then raise exception 'game is not finished'; end if;
  if v_old.rematch_game_id is not null then
    select * into v_new from public.jaq_games where id = v_old.rematch_game_id;
    return v_new;
  end if;
  if v_old.rematch_offer_by is null or v_old.rematch_offer_by = v_me then
    raise exception 'no rematch offer from opponent';
  end if;

  insert into public.jaq_games (
    white_id, black_id, time_control, category, status,
    white_ms, black_ms, last_move_at
  ) values (
    v_old.black_id, v_old.white_id, v_old.time_control, v_old.category, 'active',
    public.jaq_base_ms(v_old.time_control), public.jaq_base_ms(v_old.time_control), now()
  ) returning * into v_new;

  update public.jaq_games set rematch_game_id = v_new.id where id = v_old.id;
  return v_new;
end;
$$;

-- Leaderboard view (app queries jaq_profiles directly, this is a bonus).
create or replace view public.jaq_leaderboard as
  select id, username, display_name, avatar_color, country,
         elo_overall, elo_bullet, elo_blitz, elo_rapid, elo_puzzle,
         wins, losses, draws, games_played, created_at
  from public.jaq_profiles;
grant select on public.jaq_leaderboard to anon, authenticated;

grant execute on function public.jaq_find_match(text) to authenticated;
grant execute on function public.jaq_create_private_game(text) to authenticated;
grant execute on function public.jaq_join_private_game(text) to authenticated;
grant execute on function public.jaq_finish_game(uuid, text, text) to authenticated;
grant execute on function public.jaq_create_rematch(uuid) to authenticated;

-- ---------- Realtime ----------
do $$
begin
  begin
    alter publication supabase_realtime add table public.jaq_games;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.jaq_chat_messages;
  exception when duplicate_object then null;
  end;
end;
$$;

-- ============================================================
-- Team chess (2v2 / 4v4 relay + points) — same as supabase-teams.sql
-- ============================================================

create table if not exists public.jaq_team_matches (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('relay', 'points')),
  team_size int not null check (team_size in (2, 4)),
  time_control text not null default '5+0'
    check (time_control in ('1+0', '3+2', '5+0', '10+0')),
  category text not null default 'blitz'
    check (category in ('bullet', 'blitz', 'rapid')),
  status text not null default 'waiting'
    check (status in ('waiting', 'active', 'finished', 'cancelled')),
  room_code text unique,
  created_by uuid references public.jaq_profiles (id) on delete set null,
  white_team uuid[] not null default '{}',
  black_team uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists jaq_team_matches_status_idx
  on public.jaq_team_matches (status, created_at desc);

create table if not exists public.jaq_team_players (
  match_id uuid not null references public.jaq_team_matches (id) on delete cascade,
  user_id uuid not null references public.jaq_profiles (id) on delete cascade,
  team text check (team in ('white', 'black')),
  seat int not null default 0,
  joined_at timestamptz not null default now(),
  primary key (match_id, user_id)
);
create index if not exists jaq_team_players_user_idx
  on public.jaq_team_players (user_id, joined_at desc);

create table if not exists public.jaq_team_queue (
  user_id uuid primary key references public.jaq_profiles (id) on delete cascade,
  mode text not null check (mode in ('relay', 'points')),
  team_size int not null check (team_size in (2, 4)),
  time_control text not null check (time_control in ('1+0', '3+2', '5+0', '10+0')),
  elo int not null default 1200,
  created_at timestamptz not null default now()
);

-- ---------- Extend jaq_games (additive) ----------

alter table public.jaq_games
  add column if not exists mode text not null default '1v1'
    check (mode in ('1v1', 'relay', 'points'));
alter table public.jaq_games
  add column if not exists team_size int check (team_size in (2, 4));
alter table public.jaq_games
  add column if not exists team_match_id uuid
    references public.jaq_team_matches (id) on delete set null;
alter table public.jaq_games
  add column if not exists board_index int;
alter table public.jaq_games
  add column if not exists white_team uuid[] not null default '{}';
alter table public.jaq_games
  add column if not exists black_team uuid[] not null default '{}';
create index if not exists jaq_games_team_match_idx
  on public.jaq_games (team_match_id, board_index);

drop trigger if exists jaq_team_matches_touch on public.jaq_team_matches;
create trigger jaq_team_matches_touch before update on public.jaq_team_matches
  for each row execute function public.jaq_touch_updated_at();

-- ---------- Guards (team-aware replacements) ----------

-- Direct client updates: live position/clocks/offers only.
-- Relay moves: only the designated teammate for this ply may change
-- fen/pgn/moves. Designated player = team[floor(ply/2) % team_size]
-- for the color to move, where ply = number of moves already played.
create or replace function public.jaq_guard_game_update()
returns trigger language plpgsql as $$
declare
  v_ply int;
  v_team uuid[];
  v_designated uuid;
begin
  if current_user in ('authenticated', 'anon') then
    if new.white_id is distinct from old.white_id
       or new.black_id is distinct from old.black_id
       or new.status is distinct from old.status
       or new.result is distinct from old.result
       or new.winner_id is distinct from old.winner_id
       or new.elo_applied is distinct from old.elo_applied
       or new.category is distinct from old.category
       or new.time_control is distinct from old.time_control
       or new.room_code is distinct from old.room_code
       or new.rematch_game_id is distinct from old.rematch_game_id
       or new.mode is distinct from old.mode
       or new.team_size is distinct from old.team_size
       or new.team_match_id is distinct from old.team_match_id
       or new.board_index is distinct from old.board_index
       or new.white_team is distinct from old.white_team
       or new.black_team is distinct from old.black_team then
      raise exception 'that field can only change through the game RPCs';
    end if;
    if old.mode = 'relay'
       and (new.fen is distinct from old.fen
            or new.pgn is distinct from old.pgn
            or new.moves is distinct from old.moves) then
      v_ply := jsonb_array_length(coalesce(old.moves, '[]'::jsonb));
      v_team := case when v_ply % 2 = 0 then old.white_team else old.black_team end;
      if coalesce(array_length(v_team, 1), 0) = 0 then
        raise exception 'relay team is empty';
      end if;
      v_designated := v_team[1 + ((v_ply / 2) % array_length(v_team, 1))];
      if auth.uid() is distinct from v_designated then
        raise exception 'not your turn in the relay rotation';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists jaq_games_guard on public.jaq_games;
create trigger jaq_games_guard before update on public.jaq_games
  for each row execute function public.jaq_guard_game_update();

-- When a team board finishes, close the match when done:
-- relay = its single board; points = all boards finished.
create or replace function public.jaq_team_game_finished()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_match public.jaq_team_matches;
  v_open int;
begin
  if new.team_match_id is null or new.status <> 'finished' then
    return new;
  end if;
  select * into v_match from public.jaq_team_matches
  where id = new.team_match_id for update;
  if not found or v_match.status = 'finished' then return new; end if;
  if v_match.mode = 'relay' then
    update public.jaq_team_matches set status = 'finished' where id = v_match.id;
  else
    select count(*) into v_open from public.jaq_games
    where team_match_id = v_match.id and status <> 'finished';
    if v_open = 0 then
      update public.jaq_team_matches set status = 'finished' where id = v_match.id;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists jaq_games_team_finished on public.jaq_games;
create trigger jaq_games_team_finished after update of status on public.jaq_games
  for each row execute function public.jaq_team_game_finished();

-- ---------- RLS ----------

alter table public.jaq_team_matches enable row level security;
alter table public.jaq_team_players enable row level security;
alter table public.jaq_team_queue enable row level security;

-- Team matches/players: participants read (lobby + rosters + scoreboard).
drop policy if exists jaq_team_matches_select on public.jaq_team_matches;
create policy jaq_team_matches_select on public.jaq_team_matches
  for select to authenticated
  using (exists (
    select 1 from public.jaq_team_players p
    where p.match_id = id and p.user_id = auth.uid()
  ));
-- Helper avoids RLS recursion on jaq_team_players itself.
create or replace function public.jaq_is_team_player(p_match_id uuid)
returns boolean
language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from public.jaq_team_players
    where match_id = p_match_id and user_id = auth.uid()
  );
$$;
revoke all on function public.jaq_is_team_player(uuid) from public, anon;
grant execute on function public.jaq_is_team_player(uuid) to authenticated;

drop policy if exists jaq_team_players_select on public.jaq_team_players;
create policy jaq_team_players_select on public.jaq_team_players
  for select to authenticated
  using (public.jaq_is_team_player(match_id));
drop policy if exists jaq_team_queue_all on public.jaq_team_queue;
create policy jaq_team_queue_all on public.jaq_team_queue
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Games/chat: team members are participants too.
drop policy if exists jaq_games_select on public.jaq_games;
create policy jaq_games_select on public.jaq_games
  for select to anon, authenticated
  using (status = 'finished' or white_id = auth.uid() or black_id = auth.uid()
         or auth.uid() = any (white_team) or auth.uid() = any (black_team));
drop policy if exists jaq_games_update on public.jaq_games;
create policy jaq_games_update on public.jaq_games
  for update to authenticated
  using ((white_id = auth.uid() or black_id = auth.uid()
          or auth.uid() = any (white_team) or auth.uid() = any (black_team))
         and status in ('waiting', 'active', 'finished'))
  with check (white_id = auth.uid() or black_id = auth.uid()
              or auth.uid() = any (white_team) or auth.uid() = any (black_team));

drop policy if exists jaq_chat_select on public.jaq_chat_messages;
create policy jaq_chat_select on public.jaq_chat_messages
  for select to authenticated
  using (exists (
    select 1 from public.jaq_games g
    where g.id = game_id
      and (g.white_id = auth.uid() or g.black_id = auth.uid()
           or auth.uid() = any (g.white_team) or auth.uid() = any (g.black_team))
  ));
drop policy if exists jaq_chat_insert on public.jaq_chat_messages;
create policy jaq_chat_insert on public.jaq_chat_messages
  for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.jaq_games g
    where g.id = game_id
      and (g.white_id = auth.uid() or g.black_id = auth.uid()
           or auth.uid() = any (g.white_team) or auth.uid() = any (g.black_team))
  ));

-- ---------- Grants ----------

grant select on public.jaq_team_matches to authenticated;
grant select on public.jaq_team_players to authenticated;
grant select, insert, update, delete on public.jaq_team_queue to authenticated;

-- ---------- Team RPCs ----------

-- Internal: shuffle the joined players into random teams and create
-- the board(s). Relay = 1 board; points = team_size parallel boards,
-- paired across teams with colors alternating by board_index.
create or replace function public.jaq_start_team_match(p_match_id uuid)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_match public.jaq_team_matches;
  v_players uuid[];
  v_white uuid[];
  v_black uuid[];
  v_i int;
  v_w uuid;
  v_b uuid;
begin
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then raise exception 'team match not found'; end if;
  if v_match.status <> 'waiting' then return v_match; end if;

  select array_agg(user_id order by random()) into v_players
  from public.jaq_team_players where match_id = p_match_id;
  if coalesce(array_length(v_players, 1), 0) < v_match.team_size * 2 then
    raise exception 'not enough players';
  end if;
  v_players := v_players[1:(v_match.team_size * 2)];
  v_white := v_players[1:v_match.team_size];
  v_black := v_players[(v_match.team_size + 1):(v_match.team_size * 2)];

  update public.jaq_team_players p
  set team = case when p.user_id = any (v_white) then 'white' else 'black' end,
      seat = case when p.user_id = any (v_white)
                  then array_position(v_white, p.user_id) - 1
                  else array_position(v_black, p.user_id) - 1 end
  where p.match_id = p_match_id;

  update public.jaq_team_matches
  set status = 'active', white_team = v_white, black_team = v_black
  where id = p_match_id
  returning * into v_match;

  if v_match.mode = 'relay' then
    insert into public.jaq_games (
      white_id, black_id, time_control, category, status,
      white_ms, black_ms, last_move_at,
      mode, team_size, team_match_id, board_index, white_team, black_team
    ) values (
      v_white[1], v_black[1], v_match.time_control, v_match.category, 'active',
      public.jaq_base_ms(v_match.time_control),
      public.jaq_base_ms(v_match.time_control), now(),
      'relay', v_match.team_size, v_match.id, 0, v_white, v_black
    );
  else
    for v_i in 0..(v_match.team_size - 1) loop
      if v_i % 2 = 0 then
        v_w := v_white[v_i + 1]; v_b := v_black[v_i + 1];
      else
        v_w := v_black[v_i + 1]; v_b := v_white[v_i + 1];
      end if;
      insert into public.jaq_games (
        white_id, black_id, time_control, category, status,
        white_ms, black_ms, last_move_at,
        mode, team_size, team_match_id, board_index, white_team, black_team
      ) values (
        v_w, v_b, v_match.time_control, v_match.category, 'active',
        public.jaq_base_ms(v_match.time_control),
        public.jaq_base_ms(v_match.time_control), now(),
        'points', v_match.team_size, v_match.id, v_i, v_white, v_black
      );
    end loop;
  end if;
  return v_match;
end;
$$;
revoke all on function public.jaq_start_team_match(uuid) from public, anon, authenticated;

-- Random-teams matchmaking: queue until 2*team_size players wait for
-- the same mode/size/time control, then shuffle into teams and start.
-- Returns the match when started (or your current waiting/active
-- match), null while still searching. Poll like jaq_find_match.
create or replace function public.jaq_find_team_match(
  p_mode text, p_team_size int, p_time_control text)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_elo int;
  v_match public.jaq_team_matches;
  v_needed int;
  v_waiting uuid[];
  v_user uuid;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_mode not in ('relay', 'points') then raise exception 'invalid mode'; end if;
  if p_team_size not in (2, 4) then raise exception 'invalid team size'; end if;
  if p_time_control not in ('1+0', '3+2', '5+0', '10+0') then
    raise exception 'invalid time control';
  end if;
  v_needed := p_team_size * 2;

  -- Already in a waiting/active team match: resume it.
  select m.* into v_match
  from public.jaq_team_matches m
  join public.jaq_team_players p on p.match_id = m.id
  where p.user_id = v_me and m.status in ('waiting', 'active')
    and m.created_at > now() - interval '2 hours'
  order by m.created_at desc limit 1;
  if found then return v_match; end if;

  perform pg_advisory_xact_lock(
    hashtext('jaq_team_queue_' || p_mode || '_' || p_team_size || '_' || p_time_control));
  delete from public.jaq_team_queue where created_at < now() - interval '2 minutes';

  select elo_overall into v_elo from public.jaq_profiles where id = v_me;
  if v_elo is null then raise exception 'profile not found'; end if;

  insert into public.jaq_team_queue (user_id, mode, team_size, time_control, elo)
  values (v_me, p_mode, p_team_size, p_time_control, v_elo)
  on conflict (user_id) do update
    set mode = excluded.mode, team_size = excluded.team_size,
        time_control = excluded.time_control, elo = excluded.elo,
        created_at = now();

  select array_agg(user_id order by created_at) into v_waiting
  from (
    select user_id, created_at from public.jaq_team_queue
    where mode = p_mode and team_size = p_team_size
      and time_control = p_time_control
    order by created_at limit v_needed
  ) q;
  if coalesce(array_length(v_waiting, 1), 0) < v_needed then
    return null;
  end if;

  delete from public.jaq_team_queue where user_id = any (v_waiting);
  insert into public.jaq_team_matches (
    mode, team_size, time_control, category, status, created_by
  ) values (
    p_mode, p_team_size, p_time_control,
    public.jaq_category(p_time_control), 'waiting', v_me
  ) returning * into v_match;

  foreach v_user in array v_waiting loop
    insert into public.jaq_team_players (match_id, user_id)
    values (v_match.id, v_user)
    on conflict (match_id, user_id) do nothing;
  end loop;

  return public.jaq_start_team_match(v_match.id);
end;
$$;

create or replace function public.jaq_team_queue_count(
  p_mode text, p_team_size int, p_time_control text)
returns int
language sql security definer set search_path = public as $$
  select count(*)::int from public.jaq_team_queue
  where mode = p_mode and team_size = p_team_size
    and time_control = p_time_control
    and created_at > now() - interval '2 minutes';
$$;

-- Private team room: creator waits in the lobby, friends join with
-- the code, teams are shuffled at random when the room fills.
create or replace function public.jaq_create_team_match(
  p_mode text, p_team_size int, p_time_control text)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_code text;
  v_match public.jaq_team_matches;
  v_try int := 0;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_mode not in ('relay', 'points') then raise exception 'invalid mode'; end if;
  if p_team_size not in (2, 4) then raise exception 'invalid team size'; end if;
  if p_time_control not in ('1+0', '3+2', '5+0', '10+0') then
    raise exception 'invalid time control';
  end if;
  loop
    v_try := v_try + 1;
    v_code := (
      select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789',
        1 + floor(random() * 31)::int, 1), '')
      from generate_series(1, 6)
    );
    begin
      insert into public.jaq_team_matches (
        mode, team_size, time_control, category, status, room_code, created_by
      ) values (
        p_mode, p_team_size, p_time_control,
        public.jaq_category(p_time_control), 'waiting', v_code, v_me
      ) returning * into v_match;
      exit;
    exception when unique_violation then
      if v_try > 10 then raise; end if;
    end;
  end loop;
  insert into public.jaq_team_players (match_id, user_id)
  values (v_match.id, v_me)
  on conflict (match_id, user_id) do nothing;
  return v_match;
end;
$$;

create or replace function public.jaq_join_team_match(p_room_code text)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
  v_count int;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where room_code = upper(trim(p_room_code))
  for update;
  if not found then raise exception 'room not found'; end if;
  if v_match.status = 'finished' or v_match.status = 'cancelled' then
    raise exception 'room already finished';
  end if;
  if exists (select 1 from public.jaq_team_players
             where match_id = v_match.id and user_id = v_me) then
    return v_match;
  end if;
  if v_match.status <> 'waiting' then
    raise exception 'room already started';
  end if;
  select count(*) into v_count from public.jaq_team_players
  where match_id = v_match.id;
  if v_count >= v_match.team_size * 2 then
    raise exception 'room is full';
  end if;
  insert into public.jaq_team_players (match_id, user_id)
  values (v_match.id, v_me);
  if v_count + 1 >= v_match.team_size * 2 then
    return public.jaq_start_team_match(v_match.id);
  end if;
  return v_match;
end;
$$;

-- Leave a waiting team room. If the creator leaves, the room is
-- cancelled for everyone; other players just leave the lobby.
create or replace function public.jaq_cancel_team_match(p_match_id uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then return false; end if;
  if v_match.status <> 'waiting' then
    raise exception 'match already started';
  end if;
  if v_match.created_by = v_me then
    update public.jaq_team_matches set status = 'cancelled' where id = p_match_id;
    delete from public.jaq_team_players where match_id = p_match_id;
  else
    delete from public.jaq_team_players
    where match_id = p_match_id and user_id = v_me;
  end if;
  return true;
end;
$$;

create or replace function public.jaq_cancel_team_queue()
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  delete from public.jaq_team_queue where user_id = auth.uid();
  return true;
end;
$$;

-- ---------- Finish: team-aware replacement ----------
-- Same as the 1v1 version, except: any team member may finish a
-- relay board (resign/draw/timeout for the team) and Elo/W-L-D is
-- applied to every teammate (delta from team-average Elo).
-- Points boards and 1v1 keep the original two-player behavior.
create or replace function public.jaq_finish_game(p_game_id uuid, p_result text, p_reason text)
returns public.jaq_games
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_game public.jaq_games;
  v_white public.jaq_profiles;
  v_black public.jaq_profiles;
  v_winner uuid;
  v_score_white numeric;
  v_expected_white numeric;
  v_delta int;
  v_cat_col text;
  v_white_elo numeric;
  v_black_elo numeric;
  v_is_player boolean;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  if p_result not in ('1-0', '0-1', '1/2-1/2') then
    raise exception 'invalid result';
  end if;

  select * into v_game from public.jaq_games where id = p_game_id for update;
  if not found then raise exception 'game not found'; end if;
  v_is_player := v_me = v_game.white_id
    or v_me = coalesce(v_game.black_id, '00000000-0000-0000-0000-000000000000'::uuid)
    or v_me = any (v_game.white_team)
    or v_me = any (v_game.black_team);
  if not v_is_player then
    raise exception 'not a player in this game';
  end if;
  if v_game.status = 'finished' then return v_game; end if;
  if v_game.black_id is null then raise exception 'game has not started'; end if;

  v_winner := case p_result
    when '1-0' then v_game.white_id
    when '0-1' then v_game.black_id
    else null
  end;
  v_score_white := case p_result when '1-0' then 1 when '0-1' then 0 else 0.5 end;

  select * into v_white from public.jaq_profiles where id = v_game.white_id for update;
  select * into v_black from public.jaq_profiles where id = v_game.black_id for update;

  if v_game.mode = 'relay'
     and coalesce(array_length(v_game.white_team, 1), 0) > 0
     and coalesce(array_length(v_game.black_team, 1), 0) > 0 then
    select avg(elo_overall) into v_white_elo from public.jaq_profiles
    where id = any (v_game.white_team);
    select avg(elo_overall) into v_black_elo from public.jaq_profiles
    where id = any (v_game.black_team);
  else
    v_white_elo := v_white.elo_overall;
    v_black_elo := v_black.elo_overall;
  end if;

  v_expected_white := 1 / (1 + power(10, (v_black_elo - v_white_elo) / 400.0));
  v_delta := round(32 * (v_score_white - v_expected_white));
  v_cat_col := 'elo_' || v_game.category;

  update public.jaq_games
  set status = 'finished', result = p_result, winner_id = v_winner,
      end_reason = left(coalesce(p_reason, ''), 40), elo_applied = true,
      draw_offer_by = null
  where id = v_game.id
  returning * into v_game;

  if v_game.mode = 'relay'
     and coalesce(array_length(v_game.white_team, 1), 0) > 0
     and coalesce(array_length(v_game.black_team, 1), 0) > 0 then
    execute format(
      'update public.jaq_profiles set elo_overall = elo_overall + $1, %I = %I + $1,'
      || ' wins = wins + $2, losses = losses + $3, draws = draws + $4,'
      || ' games_played = games_played + 1 where id = any ($5)', v_cat_col, v_cat_col)
      using v_delta,
        (case when p_result = '1-0' then 1 else 0 end),
        (case when p_result = '0-1' then 1 else 0 end),
        (case when p_result = '1/2-1/2' then 1 else 0 end),
        v_game.white_team;
    execute format(
      'update public.jaq_profiles set elo_overall = elo_overall - $1, %I = %I - $1,'
      || ' wins = wins + $2, losses = losses + $3, draws = draws + $4,'
      || ' games_played = games_played + 1 where id = any ($5)', v_cat_col, v_cat_col)
      using v_delta,
        (case when p_result = '0-1' then 1 else 0 end),
        (case when p_result = '1-0' then 1 else 0 end),
        (case when p_result = '1/2-1/2' then 1 else 0 end),
        v_game.black_team;
  else
    execute format(
      'update public.jaq_profiles set elo_overall = elo_overall + $1, %I = %I + $1,'
      || ' wins = wins + $2, losses = losses + $3, draws = draws + $4,'
      || ' games_played = games_played + 1 where id = $5', v_cat_col, v_cat_col)
      using v_delta,
        (case when p_result = '1-0' then 1 else 0 end),
        (case when p_result = '0-1' then 1 else 0 end),
        (case when p_result = '1/2-1/2' then 1 else 0 end),
        v_game.white_id;
    execute format(
      'update public.jaq_profiles set elo_overall = elo_overall - $1, %I = %I - $1,'
      || ' wins = wins + $2, losses = losses + $3, draws = draws + $4,'
      || ' games_played = games_played + 1 where id = $5', v_cat_col, v_cat_col)
      using v_delta,
        (case when p_result = '0-1' then 1 else 0 end),
        (case when p_result = '1-0' then 1 else 0 end),
        (case when p_result = '1/2-1/2' then 1 else 0 end),
        v_game.black_id;
  end if;

  return v_game;
end;
$$;

grant execute on function public.jaq_find_team_match(text, int, text) to authenticated;
grant execute on function public.jaq_team_queue_count(text, int, text) to authenticated;
grant execute on function public.jaq_create_team_match(text, int, text) to authenticated;
grant execute on function public.jaq_join_team_match(text) to authenticated;
grant execute on function public.jaq_cancel_team_match(uuid) to authenticated;
grant execute on function public.jaq_cancel_team_queue() to authenticated;
grant execute on function public.jaq_finish_game(uuid, text, text) to authenticated;

-- ---------- Realtime ----------

do $$
begin
  begin
    alter publication supabase_realtime add table public.jaq_team_matches;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.jaq_team_players;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.jaq_games;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.jaq_chat_messages;
  exception when duplicate_object then null;
  end;
end;
$$;

notify pgrst, 'reload schema';

-- Party admin (owner start/kick/reset code, late join) — same as supabase-party.sql
-- ============================================================
-- Jaqueando — Party admin for team chess (2v2 / 4v4)
-- Owner (private-room creator) can: start early with uneven
-- teams, kick players, reset the lobby code from inside.
-- Late join by current code while waiting OR active, up to
-- 2*team_size players. Kicked players cannot rejoin with the
-- same code; after the owner resets the code they can join
-- with the new code. Additive + idempotent. Preserves rows.
-- Run after supabase-teams.sql. Also merged at the end of
-- supabase.sql and supabase-teams.sql for fresh installs.
-- ============================================================

-- ---------- Kicked tracking ----------
-- A row here blocks rejoining until the owner resets the code
-- (reset deletes these rows). Only the RPCs write this table.

create table if not exists public.jaq_team_kicked (
  match_id uuid not null references public.jaq_team_matches (id) on delete cascade,
  user_id uuid not null references public.jaq_profiles (id) on delete cascade,
  kicked_at timestamptz not null default now(),
  primary key (match_id, user_id)
);
alter table public.jaq_team_kicked enable row level security;
drop policy if exists jaq_team_kicked_select on public.jaq_team_kicked;
create policy jaq_team_kicked_select on public.jaq_team_kicked
  for select to authenticated
  using (user_id = auth.uid() or public.jaq_is_team_player(match_id));
grant select on public.jaq_team_kicked to authenticated;

-- Owner can always view the party table, even if their player
-- row is somehow missing.
drop policy if exists jaq_team_matches_select on public.jaq_team_matches;
create policy jaq_team_matches_select on public.jaq_team_matches
  for select to authenticated
  using (created_by = auth.uid() or exists (
    select 1 from public.jaq_team_players p
    where p.match_id = id and p.user_id = auth.uid()
  ));
drop policy if exists jaq_team_players_select on public.jaq_team_players;
create policy jaq_team_players_select on public.jaq_team_players
  for select to authenticated
  using (public.jaq_is_team_player(match_id) or exists (
    select 1 from public.jaq_team_matches m
    where m.id = match_id and m.created_by = auth.uid()
  ));

-- Team games/chat: access only through the current team arrays,
-- so a kicked player (removed from the arrays) loses access even
-- if they are still white_id/black_id on a finished points board.
drop policy if exists jaq_games_select on public.jaq_games;
create policy jaq_games_select on public.jaq_games
  for select to anon, authenticated
  using (status = 'finished'
         or (mode = '1v1' and (white_id = auth.uid() or black_id = auth.uid()))
         or auth.uid() = any (white_team) or auth.uid() = any (black_team));
drop policy if exists jaq_games_update on public.jaq_games;
create policy jaq_games_update on public.jaq_games
  for update to authenticated
  using (((mode = '1v1' and (white_id = auth.uid() or black_id = auth.uid()))
          or auth.uid() = any (white_team) or auth.uid() = any (black_team))
         and status in ('waiting', 'active', 'finished'))
  with check ((mode = '1v1' and (white_id = auth.uid() or black_id = auth.uid()))
              or auth.uid() = any (white_team) or auth.uid() = any (black_team));
drop policy if exists jaq_chat_select on public.jaq_chat_messages;
create policy jaq_chat_select on public.jaq_chat_messages
  for select to authenticated
  using (exists (
    select 1 from public.jaq_games g
    where g.id = game_id
      and ((g.mode = '1v1' and (g.white_id = auth.uid() or g.black_id = auth.uid()))
           or auth.uid() = any (g.white_team) or auth.uid() = any (g.black_team))
  ));
drop policy if exists jaq_chat_insert on public.jaq_chat_messages;
create policy jaq_chat_insert on public.jaq_chat_messages
  for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.jaq_games g
    where g.id = game_id
      and ((g.mode = '1v1' and (g.white_id = auth.uid() or g.black_id = auth.uid()))
           or auth.uid() = any (g.white_team) or auth.uid() = any (g.black_team))
  ));

-- ---------- Internal helpers ----------

create or replace function public.jaq_new_team_code()
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_code text;
  v_try int := 0;
begin
  loop
    v_try := v_try + 1;
    v_code := (
      select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789',
        1 + floor(random() * 31)::int, 1), '')
      from generate_series(1, 6)
    );
    if not exists (select 1 from public.jaq_team_matches where room_code = v_code) then
      return v_code;
    end if;
    if v_try > 20 then raise exception 'could not generate a room code'; end if;
  end loop;
end;
$$;
revoke all on function public.jaq_new_team_code() from public, anon, authenticated;

-- Copy the match team arrays onto every board of the match, so
-- relay rotation, RLS and chat always use the current rosters.
create or replace function public.jaq_sync_team_arrays(p_match_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_match public.jaq_team_matches;
begin
  select * into v_match from public.jaq_team_matches where id = p_match_id;
  if not found then return; end if;
  update public.jaq_games
  set white_team = v_match.white_team, black_team = v_match.black_team
  where team_match_id = p_match_id;
end;
$$;
revoke all on function public.jaq_sync_team_arrays(uuid) from public, anon, authenticated;

-- Points mode: one counting board per seat pair. Seat s pairs
-- white_team[s+1] vs black_team[s+1]; colors alternate by seat.
-- A board voided by a kick (finished, end_reason='kicked') does
-- not count, so a late joiner refilling the seat gets a new
-- board for that seat. Extra players are substitutes (waiting
-- seat) until an opposite player arrives.
create or replace function public.jaq_ensure_points_boards(p_match_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_match public.jaq_team_matches;
  v_pairs int;
  v_seat int;
  v_w uuid;
  v_b uuid;
begin
  select * into v_match from public.jaq_team_matches where id = p_match_id;
  if not found or v_match.mode <> 'points' or v_match.status <> 'active' then
    return;
  end if;
  v_pairs := least(coalesce(array_length(v_match.white_team, 1), 0),
                   coalesce(array_length(v_match.black_team, 1), 0));
  for v_seat in 0..(v_pairs - 1) loop
    if exists (
      select 1 from public.jaq_games g
      where g.team_match_id = p_match_id and g.board_index = v_seat
        and not (g.status = 'finished' and g.end_reason = 'kicked')
    ) then
      continue;
    end if;
    if v_seat % 2 = 0 then
      v_w := v_match.white_team[v_seat + 1];
      v_b := v_match.black_team[v_seat + 1];
    else
      v_w := v_match.black_team[v_seat + 1];
      v_b := v_match.white_team[v_seat + 1];
    end if;
    insert into public.jaq_games (
      white_id, black_id, time_control, category, status,
      white_ms, black_ms, last_move_at,
      mode, team_size, team_match_id, board_index, white_team, black_team
    ) values (
      v_w, v_b, v_match.time_control, v_match.category, 'active',
      public.jaq_base_ms(v_match.time_control),
      public.jaq_base_ms(v_match.time_control), now(),
      'points', v_match.team_size, v_match.id, v_seat,
      v_match.white_team, v_match.black_team
    );
  end loop;
end;
$$;
revoke all on function public.jaq_ensure_points_boards(uuid) from public, anon, authenticated;

-- ---------- Start (uneven teams allowed) ----------
-- Shuffle joined players into random teams. With n players the
-- white team gets ceil(n/2) (capped at team_size): 3 -> 2v1,
-- 5 -> 3v2, 7 -> 4v3. Full rooms/queue behave as before.
-- Points boards are created for min(white, black) seat pairs;
-- extra players wait as substitutes for a late joiner.

create or replace function public.jaq_start_team_match(p_match_id uuid)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_match public.jaq_team_matches;
  v_players uuid[];
  v_n int;
  v_white_n int;
  v_white uuid[];
  v_black uuid[];
begin
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then raise exception 'team match not found'; end if;
  if v_match.status <> 'waiting' then return v_match; end if;

  select array_agg(user_id order by random()) into v_players
  from public.jaq_team_players where match_id = p_match_id;
  v_n := coalesce(array_length(v_players, 1), 0);
  if v_n < 2 then raise exception 'not enough players'; end if;
  v_players := v_players[1:least(v_n, v_match.team_size * 2)];
  v_n := array_length(v_players, 1);
  v_white_n := least(v_match.team_size, (v_n + 1) / 2);
  v_white := v_players[1:v_white_n];
  v_black := v_players[(v_white_n + 1):v_n];

  update public.jaq_team_players p
  set team = case when p.user_id = any (v_white) then 'white' else 'black' end,
      seat = case when p.user_id = any (v_white)
                  then array_position(v_white, p.user_id) - 1
                  else array_position(v_black, p.user_id) - 1 end
  where p.match_id = p_match_id;

  update public.jaq_team_matches
  set status = 'active', white_team = v_white, black_team = v_black
  where id = p_match_id
  returning * into v_match;

  if v_match.mode = 'relay' then
    insert into public.jaq_games (
      white_id, black_id, time_control, category, status,
      white_ms, black_ms, last_move_at,
      mode, team_size, team_match_id, board_index, white_team, black_team
    ) values (
      v_white[1], v_black[1], v_match.time_control, v_match.category, 'active',
      public.jaq_base_ms(v_match.time_control),
      public.jaq_base_ms(v_match.time_control), now(),
      'relay', v_match.team_size, v_match.id, 0, v_white, v_black
    );
  else
    perform public.jaq_ensure_points_boards(p_match_id);
  end if;
  return v_match;
end;
$$;
revoke all on function public.jaq_start_team_match(uuid) from public, anon, authenticated;

-- Owner presses "Start now" inside the lobby: start with the
-- players already in (>= 2), uneven teams allowed. Others can
-- late-join with the code afterwards.
create or replace function public.jaq_start_team_match_now(p_match_id uuid)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
  v_count int;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then raise exception 'team match not found'; end if;
  if v_match.created_by is distinct from v_me or v_match.room_code is null then
    raise exception 'only the party owner can start the game';
  end if;
  if v_match.status <> 'waiting' then return v_match; end if;
  select count(*) into v_count from public.jaq_team_players
  where match_id = p_match_id;
  if v_count < 2 then
    raise exception 'need at least 2 players to start';
  end if;
  return public.jaq_start_team_match(p_match_id);
end;
$$;

-- ---------- Join / late join ----------
-- Works while waiting or active, until 2*team_size players.
-- Late joiner goes to the smaller team (random if equal),
-- appended to that team's relay rotation / points seat order.

create or replace function public.jaq_join_team_match(p_room_code text)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
  v_count int;
  v_white_n int;
  v_black_n int;
  v_team text;
  v_seat int;
  v_ply int;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where room_code = upper(trim(p_room_code))
  for update;
  if not found then raise exception 'room not found'; end if;
  if v_match.status = 'finished' or v_match.status = 'cancelled' then
    raise exception 'room already finished';
  end if;
  if exists (select 1 from public.jaq_team_players
             where match_id = v_match.id and user_id = v_me) then
    return v_match;
  end if;
  if exists (select 1 from public.jaq_team_kicked
             where match_id = v_match.id and user_id = v_me) then
    raise exception 'kicked: ask the owner to reset the code';
  end if;
  select count(*) into v_count from public.jaq_team_players
  where match_id = v_match.id;
  if v_count >= v_match.team_size * 2 then
    raise exception 'room is full';
  end if;

  if v_match.status = 'waiting' then
    insert into public.jaq_team_players (match_id, user_id)
    values (v_match.id, v_me);
    if v_count + 1 >= v_match.team_size * 2 then
      return public.jaq_start_team_match(v_match.id);
    end if;
    select * into v_match from public.jaq_team_matches where id = v_match.id;
    return v_match;
  end if;

  -- Late join into an active match.
  v_white_n := coalesce(array_length(v_match.white_team, 1), 0);
  v_black_n := coalesce(array_length(v_match.black_team, 1), 0);
  if v_white_n < v_black_n then
    v_team := 'white';
  elsif v_black_n < v_white_n then
    v_team := 'black';
  elsif random() < 0.5 then
    v_team := 'white';
  else
    v_team := 'black';
  end if;
  if v_team = 'white' and v_white_n >= v_match.team_size then v_team := 'black'; end if;
  if v_team = 'black' and v_black_n >= v_match.team_size then v_team := 'white'; end if;

  -- Relay: insert at the rotation slot of that team's next move
  -- so the late joiner plays next instead of waiting a cycle.
  -- Points: append as the next seat.
  v_seat := case when v_team = 'white' then v_white_n else v_black_n end;
  if v_match.mode = 'relay' then
    select coalesce(jsonb_array_length(moves), 0) into v_ply
    from public.jaq_games
    where team_match_id = v_match.id and mode = 'relay'
    order by board_index limit 1;
    v_ply := coalesce(v_ply, 0);
    v_seat := (case when v_team = 'white'
                    then (v_ply + 1) / 2 else v_ply / 2 end)
              % (v_seat + 1);
  end if;
  insert into public.jaq_team_players (match_id, user_id, team, seat)
  values (v_match.id, v_me, v_team, v_seat);
  update public.jaq_team_matches
  set white_team = case when v_team = 'white'
                        then white_team[1:v_seat] || v_me
                             || white_team[(v_seat + 1):v_white_n]
                        else white_team end,
      black_team = case when v_team = 'black'
                        then black_team[1:v_seat] || v_me
                             || black_team[(v_seat + 1):v_black_n]
                        else black_team end
  where id = v_match.id
  returning * into v_match;
  update public.jaq_team_players p
  set seat = case when p.team = 'white'
                  then array_position(v_match.white_team, p.user_id) - 1
                  else array_position(v_match.black_team, p.user_id) - 1 end
  where p.match_id = v_match.id and p.team is not null;
  perform public.jaq_sync_team_arrays(v_match.id);
  perform public.jaq_ensure_points_boards(v_match.id);
  return v_match;
end;
$$;

-- ---------- Kick (owner only, lobby or in game) ----------
-- Relay: rotation continues with the remaining teammates; if a
-- team becomes empty the relay board ends as a win (no Elo) for
-- the remaining team. Points: the kicked player's unfinished
-- board is voided (finished, no result, no point, no Elo) and
-- its seat can be refilled by a late joiner, who gets a fresh
-- board for that seat.

create or replace function public.jaq_kick_team_player(p_match_id uuid, p_user_id uuid)
returns public.jaq_team_matches
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then raise exception 'team match not found'; end if;
  if v_match.created_by is distinct from v_me or v_match.room_code is null then
    raise exception 'only the party owner can kick';
  end if;
  if p_user_id = v_me then raise exception 'the owner cannot kick themselves'; end if;
  if v_match.status not in ('waiting', 'active') then
    raise exception 'match already finished';
  end if;
  if not exists (select 1 from public.jaq_team_players
                 where match_id = p_match_id and user_id = p_user_id) then
    raise exception 'player is not in this party';
  end if;

  insert into public.jaq_team_kicked (match_id, user_id)
  values (p_match_id, p_user_id)
  on conflict (match_id, user_id) do update set kicked_at = now();
  delete from public.jaq_team_players
  where match_id = p_match_id and user_id = p_user_id;

  if v_match.status = 'active' then
    update public.jaq_team_matches
    set white_team = array_remove(white_team, p_user_id),
        black_team = array_remove(black_team, p_user_id)
    where id = p_match_id
    returning * into v_match;
    -- Re-seat remaining players in array order.
    update public.jaq_team_players p
    set seat = case when p.team = 'white'
                    then array_position(v_match.white_team, p.user_id) - 1
                    else array_position(v_match.black_team, p.user_id) - 1 end
    where p.match_id = p_match_id and p.team is not null;
    perform public.jaq_sync_team_arrays(p_match_id);
    update public.jaq_games
    set draw_offer_by = case when draw_offer_by = p_user_id then null else draw_offer_by end,
        rematch_offer_by = case when rematch_offer_by = p_user_id then null else rematch_offer_by end
    where team_match_id = p_match_id;

    if v_match.mode = 'relay' then
      update public.jaq_games
      set white_id = coalesce(v_match.white_team[1], white_id),
          black_id = coalesce(v_match.black_team[1], black_id)
      where team_match_id = p_match_id and status = 'active';
      if coalesce(array_length(v_match.white_team, 1), 0) = 0
         or coalesce(array_length(v_match.black_team, 1), 0) = 0 then
        update public.jaq_games
        set status = 'finished',
            result = case when coalesce(array_length(v_match.white_team, 1), 0) = 0
                          then '0-1' else '1-0' end,
            winner_id = coalesce(v_match.white_team[1], v_match.black_team[1]),
            end_reason = 'kicked', draw_offer_by = null
        where team_match_id = p_match_id and status = 'active';
      end if;
    else
      update public.jaq_games
      set status = 'finished', result = null, winner_id = null,
          end_reason = 'kicked', draw_offer_by = null
      where team_match_id = p_match_id and status = 'active'
        and (white_id = p_user_id or black_id = p_user_id);
    end if;
  end if;

  select * into v_match from public.jaq_team_matches where id = p_match_id;
  return v_match;
end;
$$;

-- ---------- Reset lobby code (owner only) ----------
-- New 6-char code; the old code stops working immediately and
-- the kicked list is cleared, so kicked/new people can join
-- with the new code. Returns the new code.

create or replace function public.jaq_reset_team_code(p_match_id uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
  v_code text;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then raise exception 'team match not found'; end if;
  if v_match.created_by is distinct from v_me or v_match.room_code is null then
    raise exception 'only the party owner can reset the code';
  end if;
  if v_match.status not in ('waiting', 'active') then
    raise exception 'match already finished';
  end if;
  v_code := public.jaq_new_team_code();
  update public.jaq_team_matches set room_code = v_code where id = p_match_id;
  delete from public.jaq_team_kicked where match_id = p_match_id;
  return v_code;
end;
$$;

-- ---------- Leave / close party ----------
-- Owner can close the party while waiting or active (escape
-- hatch when seats stay empty). Other players leave the lobby
-- while waiting; in an active match leaving is UI-only.

create or replace function public.jaq_cancel_team_match(p_match_id uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_match public.jaq_team_matches;
begin
  if v_me is null then raise exception 'not authenticated'; end if;
  select * into v_match from public.jaq_team_matches
  where id = p_match_id for update;
  if not found then return false; end if;
  if v_match.created_by = v_me then
    if v_match.status in ('waiting', 'active') then
      update public.jaq_team_matches set status = 'cancelled' where id = p_match_id;
      if v_match.status = 'waiting' then
        delete from public.jaq_team_players where match_id = p_match_id;
      end if;
    end if;
    return true;
  end if;
  if v_match.status <> 'waiting' then
    raise exception 'match already started';
  end if;
  delete from public.jaq_team_players
  where match_id = p_match_id and user_id = v_me;
  return true;
end;
$$;

-- ---------- Match close rule (late-join aware) ----------
-- Relay closes when its board finishes. Points closes when all
-- boards are finished AND nobody is left waiting for a seat:
-- the party is full, or teams are equal with no voided seat
-- waiting to be refilled. Otherwise it stays active so late
-- joiners can still fill the empty seats.

create or replace function public.jaq_team_game_finished()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_match public.jaq_team_matches;
  v_open int;
  v_players int;
  v_void_open boolean;
begin
  if new.team_match_id is null or new.status <> 'finished' then
    return new;
  end if;
  select * into v_match from public.jaq_team_matches
  where id = new.team_match_id for update;
  if not found or v_match.status <> 'active' then return new; end if;
  if v_match.mode = 'relay' then
    update public.jaq_team_matches set status = 'finished' where id = v_match.id;
    return new;
  end if;
  select count(*) into v_open from public.jaq_games
  where team_match_id = v_match.id and status <> 'finished';
  if v_open > 0 then return new; end if;
  select count(*) into v_players from public.jaq_team_players
  where match_id = v_match.id;
  select exists (
    select 1 from public.jaq_games g
    where g.team_match_id = v_match.id
      and g.status = 'finished' and g.end_reason = 'kicked'
      and not exists (
        select 1 from public.jaq_games g2
        where g2.team_match_id = v_match.id
          and g2.board_index = g.board_index
          and not (g2.status = 'finished' and g2.end_reason = 'kicked')
      )
  ) into v_void_open;
  if v_players >= v_match.team_size * 2
     or (coalesce(array_length(v_match.white_team, 1), 0)
         = coalesce(array_length(v_match.black_team, 1), 0)
         and not v_void_open) then
    update public.jaq_team_matches set status = 'finished' where id = v_match.id;
  end if;
  return new;
end;
$$;

-- ---------- Grants + realtime ----------

grant execute on function public.jaq_start_team_match_now(uuid) to authenticated;
grant execute on function public.jaq_kick_team_player(uuid, uuid) to authenticated;
grant execute on function public.jaq_reset_team_code(uuid) to authenticated;
grant execute on function public.jaq_join_team_match(text) to authenticated;
grant execute on function public.jaq_cancel_team_match(uuid) to authenticated;

do $$
begin
  begin
    alter publication supabase_realtime add table public.jaq_team_kicked;
  exception when duplicate_object then null;
  end;
end;
$$;

notify pgrst, 'reload schema';
