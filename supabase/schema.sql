-- Chạy một lần trong Supabase: Dashboard -> SQL Editor -> New query -> dán toàn bộ file này -> Run.
-- Có thể chạy lại nhiều lần, không làm mất dữ liệu.

-- Bảng đợt chấm: mỗi dòng là một đợt chấm (danh sách bài, đáp án, kết quả nhận dạng).
-- Ảnh bài làm nằm trong kho ảnh (bucket) "dot-cham", đường dẫn <mã đợt>/<khóa ảnh>.jpg.
create table if not exists public.dot_cham (
  id             text primary key check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  title          text    not null default 'Đợt chấm',
  class_name     text    not null default '',
  elective_class text    not null default '',
  time_ms        bigint  not null,            -- lần lưu gần nhất (mili giây)
  paper_count    integer not null default 0,
  reviewed       integer not null default 0,
  bytes          bigint  not null default 0,
  owner          text    not null default '', -- tài khoản người lưu đầu tiên
  owner_name     text    not null default '', -- họ tên người lưu đầu tiên
  editor_name    text    not null default '', -- họ tên người lưu gần nhất
  record         text    not null,            -- toàn bộ dữ liệu đợt chấm (JSON, không gồm ảnh)
  created_at     timestamptz not null default now()
);

create index if not exists dot_cham_time_idx on public.dot_cham (time_ms desc);

-- Bật khóa dòng và KHÔNG tạo chính sách nào: khóa công khai (anon) không đọc/ghi được gì.
-- Chỉ Apps Script, dùng khóa bí mật (secret / service_role), mới truy cập được.
alter table public.dot_cham enable row level security;

-- Kho ảnh riêng tư (không công khai), chỉ nhận ảnh JPEG tối đa 8 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dot-cham', 'dot-cham', false, 8388608, array['image/jpeg'])
on conflict (id) do nothing;
