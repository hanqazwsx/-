-- ============================================================
-- 三人小馆 · 联调期存储桶 dishes 的 RLS 策略（仅用于家庭内测 / 联调）
--
-- 背景：
--   CloudBase PG 存储的权限由 PostgreSQL storage.objects 的 RLS 控制。
--   仅创建存储桶 dishes 不会自动放行读写；默认拒绝会报：
--   errCode: -501000 / RLS policy denied access to this resource
--
-- 使用方式：
--   1) 在 CloudBase 控制台 → 数据库 / SQL 编辑器中执行本文件（或使用
--      managePgDatabase(action="execute", confirm=true) 执行）。
--   2) 执行后重新在小程序后厨选图上传；仍失败时查看控制台
--      [uploadDishImage] 上传失败（完整信息）日志中的 errCode / errMsg / raw。
--   3) 本策略为联调期放宽版本（允许匿名/已登录角色写入 dishes 桶），
--      正式上线前必须收紧为 openid 白名单或改走云函数签发上传凭证。
-- ============================================================

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- 读取：展示菜品图片（含云存储 fileID 换临时链接 / 公开直链）
DROP POLICY IF EXISTS dishes_dev_select ON storage.objects;
CREATE POLICY dishes_dev_select ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'dishes');

-- 上传：联调期允许匿名/已登录角色向 dishes 桶写入图片，限制常见图片后缀
DROP POLICY IF EXISTS dishes_dev_insert ON storage.objects;
CREATE POLICY dishes_dev_insert ON storage.objects
  FOR INSERT TO anon, authenticated
  WITH CHECK (
    bucket_id = 'dishes'
    AND lower(name) ~ '\.(jpg|jpeg|png|webp|gif)$'
  );

-- 更新：仅允许上传者本人覆盖自己的对象（本小程序暂未直接更新，保留给后续维护）
DROP POLICY IF EXISTS dishes_dev_update ON storage.objects;
CREATE POLICY dishes_dev_update ON storage.objects
  FOR UPDATE TO anon, authenticated
  USING (bucket_id = 'dishes' AND owner_id = auth.uid())
  WITH CHECK (bucket_id = 'dishes' AND owner_id = auth.uid());

-- 删除：仅允许上传者本人删除自己的对象
DROP POLICY IF EXISTS dishes_dev_delete ON storage.objects;
CREATE POLICY dishes_dev_delete ON storage.objects
  FOR DELETE TO anon, authenticated
  USING (bucket_id = 'dishes' AND owner_id = auth.uid());

-- 排查用（只读）：查看当前 storage.objects 上的全部策略
-- SELECT policyname, permissive, roles, cmd, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'storage' AND tablename = 'objects';
