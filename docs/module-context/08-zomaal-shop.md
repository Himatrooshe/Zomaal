# 8. Zomaal Shop & My Orders

## Screens
Explore the Shop · Shop (products, popular items) · Product details (size, color, quantity, tier price,
specifications) · Favorites · My Cart · Shipping address / Add address · Checkout (promo code, Online
payment or Cash on delivery) · Confirm COD ("Repeated cancellations may restrict your account") · My
Orders (All / Processing / Shipped / Delivered / Cancelled) · Order track.

## Data flow (as Figma shows it)
1. **Zomaal** (not the merchant) sells supplies such as boxes, bubble wrap, and stickers to merchants.
2. The merchant orders and pays online or by COD.
3. Zomaal fulfills the order, and its status shows in My Orders with a timeline (courier + tracking).
4. The order becomes a "From Shop" purchase (tab 7).
5. Plans say "Access Zomaal Shop" is a **Pro** feature.

## Questions

**Q8.1 (blocker) — Who manages the shop catalog, prices, promo codes, and order statuses?**
Assumption: Zomaal staff, through a super-admin panel. Order status changes are made manually by Zomaal admins.
Answer:

**Q8.2 (blocker) — Online payment gateway**
Which gateway for Morocco (CMI, Stripe, PayZone)? The Figma checkout shows SSLCommerz (Bangladesh).
Answer:

**Q8.3 — COD cancellation restriction**
What exactly does "Repeated cancellations may restrict your account" mean? For example, "after 3 cancelled COD orders,
COD is disabled and only online payment is allowed"?
Assumption: that rule, with a limit set by the admin.
Answer:

**Q8.4 — Delivery fee rules**
Figma shows "Free". Is it always free, a flat fee, or free above a minimum amount?
Answer:

**Q8.5 — Starter plan**
Can Starter users see the shop but not buy, or is it hidden entirely?
Assumption: hidden, with an upgrade prompt.
Answer:

## Shop accounting and concurrency fixes — 21 October 2026

Implementation covers the nine live findings; see `../final-test/zomaal-shop-my-orders/fix-verification-2026-10-21.md` for rollout status. Delivered From Shop costs allocate the paid total (discount and delivery included), preserve source currency, and convert Expense costs into the store base currency using real FX. Missing rates fail delivery atomically with503. Cart/checkout/address operations serialize per store; catalog stock uses parent-first sorted locks. No migration or historical bulk accounting rewrite is performed.

### Deployed verification

Final app `2b31110`, ready revision `zomaal-backend-00068-vbx`, CI/CD success.362/362 live regression observations passed; all nine audit findings resolved. See the final-test report for real-payment/courier/mobile, invoice/reorder/courier-name/tier-pricing and historical accounting limits. Temporary fixtures were removed; original store context and data snapshots matched.

## Shop and My Orders updates — 23 December 2026

Client decision: checkout stays **Cash on Delivery** for now; no online payment in this release (`ONLINE` is still reported as unavailable). The Explore Shop page, the My Orders search bar, the order timeline and View invoice are app-side removals; the API keeps the old fields for older builds.

- **Search:** `GET /shop/products?search=` splits the text into words. Every word must match the name, description, SKU, an option SKU or the category name. New `inStock=true` filter; `categoryId`, `sort` and `page`/`pageSize` as before. No match returns 200 with empty `items`.
- **My Orders filters:** tabs are `ALL`, `PENDING`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `CANCELLED`. **Contract change:** `PROCESSING` now means `CONFIRMED` only (it used to include `PENDING`), and `listTab` of a pending order is `PENDING`. `GET /shop/orders/counts` returns the count for each filter.
- **Order Details buttons:** `canCancel` (PENDING) shows Cancel order; `canOrderAgain` (every other status) shows Order again. `statusSteps` stays in the response but the screen no longer shows it.
- **Order again:** `POST /shop/orders/:id/reorder` adds the order's items to the cart at today's price and stock, merged with what is already there. Each line returns `ADDED`, `REDUCED` (only part in stock), `UNAVAILABLE`, `OPTIONS_CHANGED` or `OUT_OF_STOCK`, with a message and `priceChanged`. 409 for a PENDING order. The old order is not changed.
- **My Cart Auto Order:** `GET /shop/cart` returns `autoOrder {enabled, minStockLevel, items[]}` from the items' packaging. Turning it on is sent with the order: `POST /shop/orders {…, autoOrder: {enabled: true, minStockLevel}}` (needs `products.add` and `products.edit`). It is stored on the order (`ShopOrder.autoOrderMinStockLevel`) and applied **when the order is delivered**: the delivered items' Shop packaging gets Auto Order on with that minimum and the ordered quantity, then the packaging Auto Order engine takes over. It is not applied at checkout, because packaging stock is still 0 then and Auto Order would immediately place a second order.
- **Swagger:** the Shop catalog, cart, address and order endpoints now have typed response schemas.
- **Migration:** `20261214_700000_shop_order_auto_order` (additive: one nullable column).
