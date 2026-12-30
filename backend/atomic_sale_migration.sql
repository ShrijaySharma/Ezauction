-- ============================================================
-- EzAuction atomic sale
-- Run once in the Supabase SQL Editor. Changes no existing data.
-- Saves player, team purse and winning bid together: all or nothing.
-- ============================================================
create or replace function public.sell_player(
  p_auction_id text,
  p_player_id bigint,
  p_team_id bigint,
  p_price numeric
) returns numeric
language plpgsql
set search_path = ''
as $$
declare
  v_status text;
  v_budget numeric;
begin
  if p_price is null or p_price < 0 then raise exception 'INVALID_PRICE'; end if;

  select status into v_status from public.players
    where id = p_player_id and auction_id = p_auction_id for update;
  if not found then raise exception 'PLAYER_NOT_FOUND'; end if;
  if v_status = 'SOLD' then raise exception 'ALREADY_SOLD'; end if;

  select budget into v_budget from public.teams
    where id = p_team_id and auction_id = p_auction_id for update;
  if not found then raise exception 'TEAM_NOT_FOUND'; end if;
  if v_budget < p_price then raise exception 'INSUFFICIENT_BUDGET'; end if;

  update public.players
    set status = 'SOLD', sold_price = p_price, sold_to_team = p_team_id, was_unsold = 0
    where id = p_player_id and auction_id = p_auction_id;
  update public.teams set budget = budget - p_price
    where id = p_team_id and auction_id = p_auction_id
    returning budget into v_budget;
  insert into public.bids (auction_id, player_id, team_id, amount, "timestamp")
    values (p_auction_id, p_player_id, p_team_id, p_price, now());

  return v_budget;
end;
$$;

-- Only the backend's secret key may call it
revoke all on function public.sell_player(text, bigint, bigint, numeric) from public, anon, authenticated;
grant execute on function public.sell_player(text, bigint, bigint, numeric) to service_role;

-- Default purse for new teams (existing teams are not changed)
alter table public.teams alter column budget set default 100000;

notify pgrst, 'reload schema';
