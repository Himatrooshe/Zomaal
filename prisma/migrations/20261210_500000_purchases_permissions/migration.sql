-- Purchases gets its own permission keys. /purchases was gated by shop.*,
-- so copy each grant across to keep current access unchanged:
--   shop.view     -> purchases.view
--   shop.purchase -> purchases.manage
-- Data-only and additive; shop.* stays in place for the Shop module.
-- Empty permissionOverrides mean "inherit the role" and are left empty.

UPDATE "Role"
SET "permissions" = array_append("permissions", 'purchases.view')
WHERE 'shop.view' = ANY("permissions")
  AND NOT ('purchases.view' = ANY("permissions"));

UPDATE "Role"
SET "permissions" = array_append("permissions", 'purchases.manage')
WHERE 'shop.purchase' = ANY("permissions")
  AND NOT ('purchases.manage' = ANY("permissions"));

UPDATE "StaffMember"
SET "permissionOverrides" = array_append("permissionOverrides", 'purchases.view')
WHERE 'shop.view' = ANY("permissionOverrides")
  AND NOT ('purchases.view' = ANY("permissionOverrides"));

UPDATE "StaffMember"
SET "permissionOverrides" = array_append("permissionOverrides", 'purchases.manage')
WHERE 'shop.purchase' = ANY("permissionOverrides")
  AND NOT ('purchases.manage' = ANY("permissionOverrides"));
