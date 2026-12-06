import { Prisma } from '@prisma/client';

/**
 * `shipment_status(orderId, normalizedStatus)`: the latest courier status per
 * order, from a Zomaal dispatch (Sendit/QuickLivraison/ForceLog/OzoneExpress)
 * or a linked Ameex shipment. Opens a WITH clause; callers append more CTEs
 * with a leading comma or go straight to their statement.
 */
export const SHIPMENT_STATUS_CTE = Prisma.sql`
  WITH ameex_status AS (
    SELECT DISTINCT ON (events."orderId") events."orderId", am."normalizedStatus"
    FROM "EcommerceOrderEvent" events
    INNER JOIN "AmeexShipment" am ON am."id"=events."metadata"->>'shipmentId'
    INNER JOIN "EcommerceOrder" o ON o."id"=events."orderId"
    INNER JOIN "EcommerceConnection" c ON c."id"=o."connectionId"
    INNER JOIN "Store" st ON st."id"=c."storeId" AND st."userId"=am."userId"
    WHERE events."metadata"->>'carrier'='AMEEX'
      AND NOT EXISTS (SELECT 1 FROM "EcommerceOrderDispatch" d WHERE d."orderId"=o."id")
    ORDER BY events."orderId",am."providerUpdatedAt" DESC NULLS LAST,am."updatedAt" DESC
  ), shipment_status AS (
    SELECT
      dispatch."orderId" AS "orderId",
      COALESCE(
        sendit."normalizedStatus",
        quick."normalizedStatus",
        forcelog."normalizedStatus",
        ozone."normalizedStatus"
      ) AS "normalizedStatus"
    FROM "EcommerceOrderDispatch" dispatch
    LEFT JOIN "SenditShipment" sendit ON sendit."dispatchId" = dispatch."id"
    LEFT JOIN "QuickLivraisonShipment" quick ON quick."dispatchId" = dispatch."id"
    LEFT JOIN "ForceLogShipment" forcelog ON forcelog."dispatchId" = dispatch."id"
    LEFT JOIN "OzoneExpressShipment" ozone ON ozone."dispatchId" = dispatch."id"
    UNION ALL SELECT "orderId","normalizedStatus" FROM ameex_status
  )
`;
