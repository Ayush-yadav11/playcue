-- Daily challenge: one fixed set of five songs per day, the same for everyone.
--
-- The set is derived from the day, never picked at runtime, so two devices that
-- load at different times get the same five in the same order. The day itself
-- comes from the server (Asia/Kolkata midnight) so nobody's clock decides it.
--
-- Daily scores live in their own table, so they never mix into the pool boards
-- and All songs stays a record of open runs.

create table if not exists public.daily_scores (
  id bigserial primary key,
  day date not null,
  name text not null,
  name_key text not null,
  score int not null,
  clip_ms int not null,
  mistakes int not null default 0,
  songs int not null default 5,
  device text not null,
  flagged boolean not null default false,
  created_at timestamptz not null default now(),
  unique (day, device)
);

create index if not exists daily_scores_day_score_idx
  on public.daily_scores (day, score desc, clip_ms asc);

alter table public.daily_scores enable row level security;

-- the one place that decides which day it is
create or replace function public.daily_day()
returns date
language sql
stable
as $$ select ((now() at time zone 'Asia/Kolkata')::date) $$;

-- consecutive days played, counting back from today (or from yesterday, if
-- today is still unplayed, so the streak is still there before you start)
create or replace function public.daily_streak(p_device text)
returns int
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  d date;
  s int := 0;
begin
  if p_device is null or length(p_device) < 6 then return 0; end if;
  select max(day) into d from daily_scores where device = p_device;
  if d is null then return 0; end if;
  if d < daily_day() - 1 then return 0; end if;
  loop
    exit when not exists (select 1 from daily_scores where device = p_device and day = d);
    s := s + 1;
    d := d - 1;
  end loop;
  return s;
end $$;

-- what the start screen needs: the day, whether this device has played it, and
-- the streak
create or replace function public.daily_status(p_device text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  d date := daily_day();
  row_scores daily_scores;
begin
  select * into row_scores from daily_scores where day = d and device = p_device;
  return jsonb_build_object(
    'day', d,
    'played', row_scores.id is not null,
    'score', coalesce(row_scores.score, 0),
    'rank', null,
    'streak', daily_streak(p_device)
  );
end $$;

create or replace function public.daily_leaderboard(p_limit int default 50)
returns table (rank bigint, name text, name_key text, score int, clip_ms int, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select row_number() over (order by d.score desc, d.clip_ms asc, d.created_at asc) as rank,
         d.name, d.name_key, d.score, d.clip_ms, d.created_at
  from daily_scores d
  where d.day = daily_day() and not d.flagged
  order by d.score desc, d.clip_ms asc, d.created_at asc
  limit greatest(1, least(coalesce(p_limit, 50), 100));
$$;

-- one attempt per day per device, enforced by the unique row rather than by the
-- browser
create or replace function public.submit_daily(
  p_name text,
  p_score int,
  p_clip_ms int,
  p_mistakes int,
  p_device text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d date := daily_day();
  nm text;
  key text;
  flagged boolean;
  placed int;
  streak int;
  clean text;
begin
  if p_device is null or length(p_device) < 6 then
    return jsonb_build_object('ok', false, 'error', 'device');
  end if;

  clean := regexp_replace(btrim(coalesce(p_name, '')), '[[:space:]]+', ' ', 'g');
  if length(regexp_replace(clean, '[^[:alnum:]]', '', 'g')) < 2 then
    return jsonb_build_object('ok', false, 'error', 'name_short');
  end if;
  if length(clean) > 16 then
    return jsonb_build_object('ok', false, 'error', 'name_long');
  end if;

  if exists (select 1 from daily_scores where day = d and device = p_device) then
    return jsonb_build_object('ok', false, 'error', 'played');
  end if;

  nm := censor_name(clean);
  flagged := is_profane(clean);
  key := fold_name(nm);

  insert into daily_scores (day, name, name_key, score, clip_ms, mistakes, songs, device, flagged)
  values (d, nm, key, greatest(coalesce(p_score, 0), 0), greatest(coalesce(p_clip_ms, 0), 0),
          greatest(coalesce(p_mistakes, 0), 0), 5, p_device, flagged);

  select count(*) + 1 into placed
  from daily_scores x
  where x.day = d and not x.flagged
    and (x.score > p_score or (x.score = p_score and x.clip_ms < p_clip_ms));

  streak := daily_streak(p_device);

  return jsonb_build_object(
    'ok', true, 'name', nm, 'flagged', flagged, 'score', p_score,
    'rank', placed, 'streak', streak, 'day', d
  );
end $$;

revoke all on function public.daily_day() from public;
revoke all on function public.daily_streak(text) from public;
revoke all on function public.daily_status(text) from public;
revoke all on function public.daily_leaderboard(int) from public;
revoke all on function public.submit_daily(text, int, int, int, text) from public;

grant execute on function public.daily_day() to anon, authenticated;
grant execute on function public.daily_streak(text) to anon, authenticated;
grant execute on function public.daily_status(text) to anon, authenticated;
grant execute on function public.daily_leaderboard(int) to anon, authenticated;
grant execute on function public.submit_daily(text, int, int, int, text) to anon, authenticated;
