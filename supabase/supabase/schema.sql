-- 할 일 표: 사용자마다 자기 할 일만 보고 고칠 수 있다
create table if not exists public.todos (
  id          text primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text        text not null check (char_length(text) between 1 and 120),
  category    text not null default 'work',
  important   boolean not null default false,
  due         date,
  done        boolean not null default false,
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists todos_user_position_idx on public.todos (user_id, position);

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists todos_touch_updated_at on public.todos;
create trigger todos_touch_updated_at
  before update on public.todos
  for each row execute function public.touch_updated_at();

alter table public.todos enable row level security;

drop policy if exists "본인 할 일 보기" on public.todos;
drop policy if exists "본인 할 일 추가" on public.todos;
drop policy if exists "본인 할 일 수정" on public.todos;
drop policy if exists "본인 할 일 삭제" on public.todos;

create policy "본인 할 일 보기" on public.todos
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "본인 할 일 추가" on public.todos
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "본인 할 일 수정" on public.todos
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "본인 할 일 삭제" on public.todos
  for delete to authenticated using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.todos to authenticated;
revoke all on public.todos from anon;
