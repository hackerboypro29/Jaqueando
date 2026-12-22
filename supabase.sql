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
