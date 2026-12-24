-- Per-decade and per-genre boards.
--
-- A run still posts to the pool board it always posted to; the decade and genre
-- boards are views over the same rows, filtered by the years and genres of the
-- songs that run dealt. So a score row now records which decades and genres it
-- covered, and two functions read them back.

alter table public.scores add column if not exists eras text[] not null default '{}';
alter table public.scores add column if not exists genres text[] not null default '{}';

create index if not exists scores_eras_idx on public.scores using gin (eras);
create index if not exists scores_genres_idx on public.scores using gin (genres);

-- the same rules as submit_score, plus the two tags. Kept beside it rather than
-- inside it because a function's signature cannot be changed in place.
create or replace function public.submit_score_boards(
  p_name text,
  p_score integer,
  p_clip_ms integer,
  p_mistakes integer,
  p_songs integer,
  p_pool text,
  p_device text,
  p_eras text[],
  p_genres text[]
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_clean text; v_fold text; v_display text; v_flag boolean;
  v_ceiling int; v_hour int; v_pool text; v_row public.scores;
  v_rank bigint; v_best int;
begin
  v_pool := coalesce(nullif(p_pool, ''), 'all');
  if p_device is null or length(p_device) < 8 or length(p_device) > 80 then
    return jsonb_build_object('ok', false, 'error', 'device');
  end if;
  if p_songs is null or p_songs < 1 or p_songs > 20 then
    return jsonb_build_object('ok', false, 'error', 'songs');
  end if;
  if p_clip_ms is null or p_clip_ms < 250 or p_clip_ms > 30000 then
    return jsonb_build_object('ok', false, 'error', 'clip');
  end if;
  if p_mistakes is null or p_mistakes < 0 or p_mistakes > 200 then
    return jsonb_build_object('ok', false, 'error', 'mistakes');
  end if;

  v_clean := regexp_replace(coalesce(p_name, ''), E'[\u0001-\u001F\u007F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]', '', 'g');
  v_clean := trim(regexp_replace(v_clean, '\s+', ' ', 'g'));
  v_fold := fold_name(v_clean);
  if char_length(v_fold) < 2 then
    return jsonb_build_object('ok', false, 'error', 'name_short');
  end if;
  if char_length(v_fold) > 16 then
    return jsonb_build_object('ok', false, 'error', 'name_long');
  end if;

  v_ceiling := p_songs * worth_ms(p_clip_ms);
  if p_score is null or p_score < 0 or p_score > v_ceiling then
    return jsonb_build_object('ok', false, 'error', 'score_bounds');
  end if;

  select count(*) into v_hour from public.scores
   where device = p_device and created_at > now() - interval '1 hour';
  if v_hour >= 20 then
    return jsonb_build_object('ok', false, 'error', 'rate_hour');
  end if;
  if exists (select 1 from public.scores where device = p_device and created_at > now() - interval '15 seconds') then
    return jsonb_build_object('ok', false, 'error', 'rate_fast');
  end if;

  v_flag := is_profane(v_fold);
  v_display := left(v_clean, 16);
  if v_flag then v_display := censor_name(v_display); end if;

  insert into public.scores (name, name_key, score, clip_ms, mistakes, songs, pool, device, flagged, eras, genres)
  values (v_display, fold_name(v_display), p_score, p_clip_ms, p_mistakes, p_songs, v_pool, p_device, v_flag,
          coalesce(p_eras, '{}'), coalesce(p_genres, '{}'))
  returning * into v_row;

  select max(s.score) into v_best from public.scores s
   where s.name_key = v_row.name_key and (v_pool = 'all' or s.pool = v_pool);
  select r.rank into v_rank from public.leaderboard(v_pool, 100) r where r.name_key = v_row.name_key;

  return jsonb_build_object(
    'ok', true, 'name', v_row.name, 'flagged', v_flag, 'score', v_row.score,
    'best', coalesce(v_best, v_row.score), 'rank', v_rank,
    'improved', (v_row.score = coalesce(v_best, v_row.score))
  );
end;
$function$;

-- one row per player: their best run that covered this decade
create or replace function public.board_era(p_key text, p_limit integer default 10)
returns table (rank bigint, name text, name_key text, score integer, clip_ms integer, created_at timestamptz)
language sql
stable
security definer
set search_path to 'public'
as $$
  with best as (
    select distinct on (s.name_key) s.name_key, s.name, s.score, s.clip_ms, s.created_at
    from public.scores s
    where not s.flagged and p_key = any(s.eras)
    order by s.name_key, s.score desc, s.clip_ms asc, s.created_at asc
  )
  select row_number() over (order by b.score desc, b.clip_ms asc, b.created_at asc) as rank,
         b.name, b.name_key, b.score, b.clip_ms, b.created_at
  from best b
  order by b.score desc, b.clip_ms asc, b.created_at asc
  limit greatest(1, least(coalesce(p_limit, 10), 100));
$$;

-- one row per player: their best run that covered this genre
create or replace function public.board_genre(p_key text, p_limit integer default 10)
returns table (rank bigint, name text, name_key text, score integer, clip_ms integer, created_at timestamptz)
language sql
stable
security definer
set search_path to 'public'
as $$
  with best as (
    select distinct on (s.name_key) s.name_key, s.name, s.score, s.clip_ms, s.created_at
    from public.scores s
    where not s.flagged and p_key = any(s.genres)
    order by s.name_key, s.score desc, s.clip_ms asc, s.created_at asc
  )
  select row_number() over (order by b.score desc, b.clip_ms asc, b.created_at asc) as rank,
         b.name, b.name_key, b.score, b.clip_ms, b.created_at
  from best b
  order by b.score desc, b.clip_ms asc, b.created_at asc
  limit greatest(1, least(coalesce(p_limit, 10), 100));
$$;

revoke all on function public.submit_score_boards(text, integer, integer, integer, integer, text, text, text[], text[]) from public;
revoke all on function public.board_era(text, integer) from public;
revoke all on function public.board_genre(text, integer) from public;
grant execute on function public.submit_score_boards(text, integer, integer, integer, integer, text, text, text[], text[]) to anon, authenticated;
grant execute on function public.board_era(text, integer) to anon, authenticated;
grant execute on function public.board_genre(text, integer) to anon, authenticated;
