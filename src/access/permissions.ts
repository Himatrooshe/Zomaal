/**
 * The permission catalogue, taken directly from the Staff Details screen's
 * module list and its sub-actions.
 *
 * Permissions are stored on Role as a string[] of these keys rather than as
 * boolean columns, so a new sub-action never needs a migration — a role just
 * starts carrying one more string.
 *
 * Naming is always `<module>.<action>`. `<module>.view` is the read gate for
 * that module; the other actions are writes and should each be checked
 * independently rather than inferred from `view`.
 */
export const PERMISSION_MODULES = {
  ORDERS: 'orders',
  RETURNS: 'returns',
  PRODUCTS: 'products',
  EXPENSES: 'expenses',
  ADS: 'ads',
  CUSTOMERS: 'customers',
  ANALYTICS: 'analytics',
  SHOP: 'shop',
  PURCHASES: 'purchases',
  INTEGRATIONS: 'integrations',
} as const;

export type PermissionModule =
  (typeof PERMISSION_MODULES)[keyof typeof PERMISSION_MODULES];

export const PERMISSIONS = {
  // "View orders, Edit Orders, Cancel Orders, Export Orders"
  ORDERS_VIEW: 'orders.view',
  ORDERS_EDIT: 'orders.edit',
  ORDERS_CANCEL: 'orders.cancel',
  ORDERS_EXPORT: 'orders.export',

  // "View Returns, Process Returns, Scan Returns"
  RETURNS_VIEW: 'returns.view',
  RETURNS_PROCESS: 'returns.process',
  RETURNS_SCAN: 'returns.scan',

  // "View Products, Edit Products, Add Products, Delete Products"
  PRODUCTS_VIEW: 'products.view',
  PRODUCTS_ADD: 'products.add',
  PRODUCTS_EDIT: 'products.edit',
  PRODUCTS_DELETE: 'products.delete',

  // "View Expenses, Add Expenses, Edit Expenses, Delete Expenses"
  EXPENSES_VIEW: 'expenses.view',
  EXPENSES_ADD: 'expenses.add',
  EXPENSES_EDIT: 'expenses.edit',
  EXPENSES_DELETE: 'expenses.delete',

  // "View Ads" — the Add/Edit Staff screens label this module "Advertising",
  // Staff Details labels it "Ads". Same module, one key.
  ADS_VIEW: 'ads.view',
  // Pause / resume campaigns on the ad platform.
  ADS_MANAGE: 'ads.manage',

  // "View Customers, Manage Blacklist"
  CUSTOMERS_VIEW: 'customers.view',
  CUSTOMERS_BLACKLIST: 'customers.blacklist',

  // "View Analytics, Export Analytics"
  ANALYTICS_VIEW: 'analytics.view',
  ANALYTICS_EXPORT: 'analytics.export',

  // Add/Edit Staff shows a "Shop" toggle in the same slot where Staff Details
  // shows "Analytics". Both are defined so whichever way the design settles,
  // the backend already supports it — see the note in the plan.
  SHOP_VIEW: 'shop.view',
  SHOP_PURCHASE: 'shop.purchase',

  // "Purchases" toggle. Gated /purchases with shop.* until 2026-12; the
  // 20261210_500000 migration copied shop.view -> purchases.view and
  // shop.purchase -> purchases.manage onto existing roles and overrides.
  PURCHASES_VIEW: 'purchases.view',
  PURCHASES_MANAGE: 'purchases.manage',

  // "Integrations" toggle. Catalogue-only for now: store, courier and ad
  // connection routes do not check these keys yet (see `enforced` below).
  INTEGRATIONS_VIEW: 'integrations.view',
  INTEGRATIONS_MANAGE: 'integrations.manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

/** Grouped for the UI's module-with-sub-actions layout. */
export const PERMISSIONS_BY_MODULE: Record<PermissionModule, Permission[]> = {
  [PERMISSION_MODULES.ORDERS]: [
    PERMISSIONS.ORDERS_VIEW,
    PERMISSIONS.ORDERS_EDIT,
    PERMISSIONS.ORDERS_CANCEL,
    PERMISSIONS.ORDERS_EXPORT,
  ],
  [PERMISSION_MODULES.RETURNS]: [
    PERMISSIONS.RETURNS_VIEW,
    PERMISSIONS.RETURNS_PROCESS,
    PERMISSIONS.RETURNS_SCAN,
  ],
  [PERMISSION_MODULES.PRODUCTS]: [
    PERMISSIONS.PRODUCTS_VIEW,
    PERMISSIONS.PRODUCTS_ADD,
    PERMISSIONS.PRODUCTS_EDIT,
    PERMISSIONS.PRODUCTS_DELETE,
  ],
  [PERMISSION_MODULES.EXPENSES]: [
    PERMISSIONS.EXPENSES_VIEW,
    PERMISSIONS.EXPENSES_ADD,
    PERMISSIONS.EXPENSES_EDIT,
    PERMISSIONS.EXPENSES_DELETE,
  ],
  [PERMISSION_MODULES.ADS]: [PERMISSIONS.ADS_VIEW, PERMISSIONS.ADS_MANAGE],
  [PERMISSION_MODULES.CUSTOMERS]: [
    PERMISSIONS.CUSTOMERS_VIEW,
    PERMISSIONS.CUSTOMERS_BLACKLIST,
  ],
  [PERMISSION_MODULES.ANALYTICS]: [
    PERMISSIONS.ANALYTICS_VIEW,
    PERMISSIONS.ANALYTICS_EXPORT,
  ],
  [PERMISSION_MODULES.SHOP]: [
    PERMISSIONS.SHOP_VIEW,
    PERMISSIONS.SHOP_PURCHASE,
  ],
  [PERMISSION_MODULES.PURCHASES]: [
    PERMISSIONS.PURCHASES_VIEW,
    PERMISSIONS.PURCHASES_MANAGE,
  ],
  [PERMISSION_MODULES.INTEGRATIONS]: [
    PERMISSIONS.INTEGRATIONS_VIEW,
    PERMISSIONS.INTEGRATIONS_MANAGE,
  ],
};

export interface PermissionModuleInfo {
  label: string;
  description: string;
  /** Not shown as a Staff Details toggle, but still granted and enforced. */
  hidden: boolean;
  /** False while no route checks the module's keys yet. */
  enforced: boolean;
}

/**
 * Display copy for the Staff Details permission list, in the order the app
 * shows it. Billing is deliberately absent: it is owner-only.
 */
export const PERMISSION_MODULE_INFO: Record<
  PermissionModule,
  PermissionModuleInfo
> = {
  [PERMISSION_MODULES.PRODUCTS]: {
    label: 'Products',
    description: 'Product catalogue, variants, stock and packaging.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.PURCHASES]: {
    label: 'Purchases',
    description: 'Purchase records for stock bought in the app or elsewhere.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.ORDERS]: {
    label: 'Orders',
    description: 'Store and courier orders, shipping and order exports.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.RETURNS]: {
    label: 'Returns',
    description: 'Returned parcels, scanning and return verification.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.EXPENSES]: {
    label: 'Expenses',
    description: 'Expense records, categories and the expense breakdown.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.INTEGRATIONS]: {
    label: 'Integrations',
    description: 'Store, courier and ad platform connections.',
    hidden: false,
    enforced: false,
  },
  [PERMISSION_MODULES.CUSTOMERS]: {
    label: 'Risk Center',
    description: 'Customers, duplicate orders and the blacklist.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.SHOP]: {
    label: 'Shop',
    description: 'Zomaal Shop catalogue, cart and shop orders.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.ADS]: {
    label: 'Advertisement',
    description: 'Ad accounts, campaigns and ad performance.',
    hidden: false,
    enforced: true,
  },
  [PERMISSION_MODULES.ANALYTICS]: {
    label: 'Home & Analytics',
    description: 'Home dashboard figures and store analytics.',
    hidden: true,
    enforced: true,
  },
};

/** Short label and note for each permission toggle. */
export const PERMISSION_INFO: Record<
  Permission,
  { label: string; description: string }
> = {
  [PERMISSIONS.ORDERS_VIEW]: {
    label: 'View orders',
    description: 'See orders, order details and their timeline.',
  },
  [PERMISSIONS.ORDERS_EDIT]: {
    label: 'Edit orders',
    description: 'Create manual orders, update orders and dispatch parcels.',
  },
  [PERMISSIONS.ORDERS_CANCEL]: {
    label: 'Cancel orders',
    description: 'Cancel orders.',
  },
  [PERMISSIONS.ORDERS_EXPORT]: {
    label: 'Export orders',
    description: 'Download order lists as a file.',
  },
  [PERMISSIONS.RETURNS_VIEW]: {
    label: 'View returns',
    description: 'See returned orders and return details.',
  },
  [PERMISSIONS.RETURNS_PROCESS]: {
    label: 'Process returns',
    description: 'Verify returns and mark returned items as sold.',
  },
  [PERMISSIONS.RETURNS_SCAN]: {
    label: 'Scan returns',
    description: 'Scan parcels to find the returned order.',
  },
  [PERMISSIONS.PRODUCTS_VIEW]: {
    label: 'View products',
    description: 'See products, stock levels and packaging.',
  },
  [PERMISSIONS.PRODUCTS_ADD]: {
    label: 'Add products',
    description: 'Create products and variants.',
  },
  [PERMISSIONS.PRODUCTS_EDIT]: {
    label: 'Edit products',
    description: 'Change products, variants and stock.',
  },
  [PERMISSIONS.PRODUCTS_DELETE]: {
    label: 'Delete products',
    description: 'Remove products and variants.',
  },
  [PERMISSIONS.EXPENSES_VIEW]: {
    label: 'View expenses',
    description: 'See expenses and the expense breakdown.',
  },
  [PERMISSIONS.EXPENSES_ADD]: {
    label: 'Add expenses',
    description: 'Record expenses and create categories.',
  },
  [PERMISSIONS.EXPENSES_EDIT]: {
    label: 'Edit expenses',
    description: 'Change recorded expenses and categories.',
  },
  [PERMISSIONS.EXPENSES_DELETE]: {
    label: 'Delete expenses',
    description: 'Remove expenses and custom categories.',
  },
  [PERMISSIONS.ADS_VIEW]: {
    label: 'View ads',
    description: 'See ad accounts, campaigns and ad spend.',
  },
  [PERMISSIONS.ADS_MANAGE]: {
    label: 'Manage ads',
    description:
      'Connect ad accounts, pick tracked campaigns and pause or resume them.',
  },
  [PERMISSIONS.CUSTOMERS_VIEW]: {
    label: 'View customers',
    description: 'See customers, risk details and duplicate orders.',
  },
  [PERMISSIONS.CUSTOMERS_BLACKLIST]: {
    label: 'Manage blacklist',
    description: 'Add customers to or remove them from the blacklist.',
  },
  [PERMISSIONS.ANALYTICS_VIEW]: {
    label: 'View analytics',
    description: 'See Home dashboard figures and insights.',
  },
  [PERMISSIONS.ANALYTICS_EXPORT]: {
    label: 'Export analytics',
    description: 'Download analytics reports.',
  },
  [PERMISSIONS.SHOP_VIEW]: {
    label: 'View shop',
    description: 'Browse the Zomaal Shop and see shop orders.',
  },
  [PERMISSIONS.SHOP_PURCHASE]: {
    label: 'Buy from shop',
    description: 'Use the cart and place or cancel Zomaal Shop orders.',
  },
  [PERMISSIONS.PURCHASES_VIEW]: {
    label: 'View purchases',
    description: 'See purchase records and their totals.',
  },
  [PERMISSIONS.PURCHASES_MANAGE]: {
    label: 'Manage purchases',
    description: 'Add, edit and delete purchase records.',
  },
  [PERMISSIONS.INTEGRATIONS_VIEW]: {
    label: 'View integrations',
    description: 'See connected stores, couriers and ad platforms.',
  },
  [PERMISSIONS.INTEGRATIONS_MANAGE]: {
    label: 'Manage integrations',
    description: 'Connect and disconnect stores, couriers and ad platforms.',
  },
};

/**
 * Managing staff and roles is deliberately absent from this catalogue: it is
 * owner-only and can never be delegated to a staff member, so it is gated by
 * the owner check in StoreAccessService rather than by a permission a role
 * could be given.
 */
export function isValidPermission(value: string): value is Permission {
  return (ALL_PERMISSIONS as string[]).includes(value);
}
