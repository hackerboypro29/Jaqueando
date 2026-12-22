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
