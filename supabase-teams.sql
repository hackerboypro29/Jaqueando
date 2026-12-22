-- ============================================================
-- Jaqueando — Team chess (2v2 / 4v4, relay + points, random teams)
-- Additive migration. Safe to re-run. Preserves all existing rows.
-- Run in the Jaqueando Supabase project SQL Editor.
-- Also merged at the end of supabase.sql for fresh installs.
-- ============================================================

-- ---------- Team tables ----------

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
