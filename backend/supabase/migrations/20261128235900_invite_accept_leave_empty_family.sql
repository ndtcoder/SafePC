-- SafePC — Migration 33: chấp nhận lời mời rời gia đình rỗng tự tạo
-- Ngày: 28/11/2026. Áp dụng qua Dashboard > SQL Editor (như migration
-- 1-32), chạy một lần. PHỤ THUỘC: migration 14 (family_invites) đã áp.
--
-- Vấn đề (test máy thật 28/11/2026): người được mời mở link, ĐĂNG KÝ
-- tài khoản mới, Dashboard dẫn tài khoản mới đi tạo một gia đình rỗng
-- (lib/family.ts createFamily khi user chưa có gia đình). Sau đó RPC
-- safepc_accept_family_invite của migration 14 trả 'already_has_family'
-- vì caller là chủ của BẤT KỲ gia đình nào — kể cả gia đình rỗng vừa tự
-- tạo — nên lời mời không bao giờ nối được, phía người mời mãi thấy
-- "chưa chấp nhận".
--
-- Migration này: CREATE OR REPLACE safepc_accept_family_invite, giữ
-- nguyên toàn bộ hành vi của bản migration 14 (khóa theo token, 'invalid'
-- gộp chung, ràng buộc email qua claim JWT fail-closed, dùng một lần,
-- shape kết quả) NGOẠI TRỪ một điểm: ngay trước bước kiểm tra "đã có
-- gia đình", nếu gia đình caller làm chủ THẬT SỰ RỖNG — không có hồ sơ
-- con nào, không có thiết bị nào, và family_members của gia đình đó
-- không có ai khác ngoài caller — thì trong cùng transaction: xóa dòng
-- family_members của caller ở gia đình rỗng, xóa dòng families rỗng đó,
-- rồi đi tiếp luồng chấp nhận như thường. Gia đình có bất kỳ dữ liệu
-- nào (con / thiết bị / thành viên khác) vẫn trả 'already_has_family'
-- như cũ. Gia đình được mời (đích của lời mời) không bao giờ bị xóa.
--
-- Không đụng safepc_create_family_invite / safepc_revoke_family_invite.
-- Không có secret hay giá trị thật nào trong file này. File chạy lại an
-- toàn (chỉ CREATE OR REPLACE + thu hồi/cấp quyền lặp lại vô hại).

-- ============ Chấp nhận lời mời (bản migration 33) ============
-- Trả về JSON có status như migration 14: 'accepted', 'email_mismatch'
-- (kèm email được mời), 'already_has_family', hoặc 'invalid' gộp chung.
create or replace function public.safepc_accept_family_invite(
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
volatile
set search_path = public, extensions
as $$
declare
  v_invite public.family_invites;
  v_caller_email text;
  v_family_name text;
  v_owned record;
begin
  if auth.uid() is null then
    raise exception 'unauthenticated';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('status', 'invalid');
  end if;

  -- Khóa theo token cho hết transaction: hai lần chấp nhận cùng token
  -- chạy chồng nhau sẽ nối tiếp nhau, bên sau thấy accepted_at của bên
  -- trước và trả 'invalid' — lời mời chỉ dùng được đúng một lần.
  perform pg_advisory_xact_lock(hashtext('safepc_invite_token_' || p_token_hash));

  select * into v_invite
  from public.family_invites
  where token_hash = p_token_hash;
  if not found
    or v_invite.revoked_at is not null
    or v_invite.accepted_at is not null
    or v_invite.expires_at <= now()
  then
    return jsonb_build_object('status', 'invalid');
  end if;

  -- Ràng buộc email: chỉ tài khoản đăng nhập bằng ĐÚNG email được mời
  -- mới chấp nhận được. Claim email lấy từ JWT của phiên hiện tại; thiếu
  -- claim thì từ chối (fail-closed) thay vì chấp nhận mù.
  v_caller_email := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  if v_caller_email = '' or v_caller_email <> v_invite.invited_email then
    return jsonb_build_object(
      'status', 'email_mismatch',
      'invited_email', v_invite.invited_email
    );
  end if;

  -- Migration 33: rời + xóa gia đình RỖNG caller đang làm chủ trước khi
  -- kiểm tra "đã có gia đình" bên dưới. Gia đình rỗng điển hình là gia
  -- đình Dashboard tự dẫn tài khoản mới tạo (createFamily) — nó không
  -- chứa dữ liệu thật nào nên việc rời nó không mất gì. Điều kiện rỗng
  -- đủ ba: không hồ sơ con, không thiết bị, và không thành viên nào
  -- khác ngoài caller. Loại trừ chính gia đình được mời: không bao giờ
  -- tự xóa gia đình đích của lời mời. Gia đình không rỗng giữ nguyên
  -- cho bước kiểm tra sau trả 'already_has_family' như migration 14.
  for v_owned in
    select f.id as family_id
    from public.families f
    where f.owner_id = auth.uid()
      and f.id <> v_invite.family_id
  loop
    if not exists (
        select 1 from public.children c where c.family_id = v_owned.family_id
      )
      and not exists (
        select 1 from public.devices d where d.family_id = v_owned.family_id
      )
      and not exists (
        select 1 from public.family_members fm
        where fm.family_id = v_owned.family_id and fm.user_id <> auth.uid()
      )
    then
      delete from public.family_members
      where family_id = v_owned.family_id and user_id = auth.uid();
      delete from public.families
      where id = v_owned.family_id and owner_id = auth.uid();
    end if;
  end loop;

  -- Dashboard theo mô hình một gia đình một tài khoản (getMyFamily ưu
  -- tiên gia đình do user làm chủ): tài khoản đã có gia đình riêng mà
  -- chấp nhận thì sẽ không bao giờ thấy gia đình được mời, gây hiểu nhầm
  -- lặng lẽ. Từ chối rõ ràng để người được mời dùng tài khoản khác.
  -- (Sau bước dọn gia đình rỗng ở trên, chỉ còn gia đình CÓ dữ liệu
  -- mới chạm tới dòng này.)
  if exists (
    select 1 from public.families f where f.owner_id = auth.uid()
  ) then
    return jsonb_build_object('status', 'already_has_family');
  end if;

  -- Trường hợp còn lại: đã là thành viên (không phải chủ) của một gia
  -- đình KHÁC — getMyFamily không có giao diện chuyển gia đình nên gia
  -- đình còn lại sẽ vô hình lặng lẽ. Chỉ loại trừ gia đình khác, để
  -- chấp nhận lũy đẳng khi đã là thành viên của đúng gia đình được mời
  -- (đường ON CONFLICT DO NOTHING bên dưới) vẫn thành công. (Dòng
  -- thành viên ở gia đình rỗng đã bị xóa ở bước dọn trên nên không
  -- chặn oan trường hợp đó.)
  if exists (
    select 1 from public.family_members fm
    where fm.user_id = auth.uid() and fm.family_id <> v_invite.family_id
  ) then
    return jsonb_build_object('status', 'already_has_family');
  end if;

  -- Thêm thành viên + đánh dấu đã dùng trong cùng một transaction.
  -- ON CONFLICT DO NOTHING: người được mời đã là thành viên (vd được
  -- thêm bằng đường khác) thì chấp nhận vẫn thành công, lũy đẳng.
  insert into public.family_members (family_id, user_id, role)
  values (v_invite.family_id, auth.uid(), 'parent')
  on conflict (family_id, user_id) do nothing;

  update public.family_invites
  set accepted_at = now(), accepted_by = auth.uid()
  where id = v_invite.id and accepted_at is null;

  select name into v_family_name
  from public.families
  where id = v_invite.family_id;

  return jsonb_build_object(
    'status', 'accepted',
    'family_id', v_invite.family_id,
    'family_name', v_family_name
  );
end;
$$;

-- Giữ nguyên phân quyền như migration 14 (CREATE OR REPLACE vốn giữ
-- quyền cũ; thu hồi/cấp lại ở đây chỉ để file tự chứa, chạy lại vô hại).
revoke execute on function public.safepc_accept_family_invite(text) from public;
grant execute on function public.safepc_accept_family_invite(text) to authenticated;

-- ============ Kiểm chứng sau khi áp dụng (chạy riêng, không phải một phần của migration) ===========
-- 1. Hàm accept đã được thay bằng bản mới (prosrc chứa logic dọn gia đình rỗng):
-- select position('v_owned' in prosrc) > 0 as has_m33_logic
-- from pg_proc where proname = 'safepc_accept_family_invite';
-- Kỳ vọng: has_m33_logic = true.
--
-- 2. Kịch bản tay: tài khoản B (email được mời) đăng ký mới, để Dashboard
-- tự tạo gia đình rỗng, rồi mở lại link lời mời và bấm chấp nhận.
-- Kỳ vọng: status 'accepted'; gia đình rỗng của B biến mất:
-- select count(*) from public.families where owner_id = '<uuid của B>';
-- (chỉ còn đúng khi B là chủ gia đình được mời — bình thường là 0), và
-- family_members có hàng (gia đình được mời, B, 'parent').
