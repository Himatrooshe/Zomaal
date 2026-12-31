import { parseTrustProxy } from '../common/trust-proxy.util';

const REQUIRED_ENV_KEYS = ['DATABASE_URL', 'JWT_SECRET'] as const;
const SHOPIFY_CALLBACK_PATH = '/auth/shopify/callback';
const YOUCAN_CALLBACK_PATH = '/auth/youcan/callback';
const LIGHTFUNNELS_CALLBACK_PATH = '/auth/lightfunnels/callback';

export function validateEnvironment(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const errors: string[] = [];

  for (const key of REQUIRED_ENV_KEYS) {
    if (!config[key]) {
      errors.push(`${key} is required`);
    }
  }

  const jwtSecret =
    typeof config.JWT_SECRET === 'string' ? config.JWT_SECRET : '';
  if (jwtSecret && jwtSecret.length < 32) {
    errors.push('JWT_SECRET must be at least 32 characters long');
  }

  const shippingEncryptionKey =
    typeof config.SHIPPING_CREDENTIAL_ENCRYPTION_KEY === 'string'
      ? Buffer.from(config.SHIPPING_CREDENTIAL_ENCRYPTION_KEY, 'base64')
      : Buffer.alloc(0);
  if (shippingEncryptionKey.length !== 32) {
    errors.push(
      'SHIPPING_CREDENTIAL_ENCRYPTION_KEY must be a base64-encoded 32-byte key',
    );
  }

  const port = Number(config.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push('PORT must be a valid TCP port');
  }

  try {
    parseTrustProxy(config.TRUST_PROXY);
  } catch (error) {
    errors.push((error as Error).message);
  }

  if (!['', 'true', 'false'].includes(asString(config.RUN_MIGRATIONS_ON_START)))
    errors.push('RUN_MIGRATIONS_ON_START must be true or false');

  const developmentOtpEnabled = config.DEV_OTP_ENABLED === 'true';
  const nodeEnv = typeof config.NODE_ENV === 'string' ? config.NODE_ENV : '';
  const productImageBucket = asString(config.PRODUCT_IMAGE_BUCKET);
  const developmentOtpCode =
    typeof config.DEV_OTP_CODE === 'string' ? config.DEV_OTP_CODE : '123456';
  const oauthMobileRedirectSchemes = normalizeCsv(
    asString(config.OAUTH_MOBILE_REDIRECT_SCHEMES),
  ).map((scheme) => scheme.replace(/:$/, '').toLowerCase());

  if (developmentOtpEnabled && nodeEnv === 'production') {
    errors.push('DEV_OTP_ENABLED must never be true in production');
  }
  if (developmentOtpEnabled && !/^\d{6}$/.test(developmentOtpCode)) {
    errors.push('DEV_OTP_CODE must contain exactly 6 digits');
  }
  if (nodeEnv === 'production' && !productImageBucket) {
    errors.push('PRODUCT_IMAGE_BUCKET is required in production');
  }
  if (productImageBucket && !isValidBucketName(productImageBucket)) {
    errors.push(
      'PRODUCT_IMAGE_BUCKET is not a valid Cloud Storage bucket name',
    );
  }

  const loggerPhone =
    typeof config.LOGGER_PHONE === 'string' ? config.LOGGER_PHONE : '';
  const loggerPassword =
    typeof config.LOGGER_PASSWORD === 'string' ? config.LOGGER_PASSWORD : '';

  if ((loggerPhone && !loggerPassword) || (!loggerPhone && loggerPassword)) {
    errors.push('LOGGER_PHONE and LOGGER_PASSWORD must be configured together');
  }
  if (loggerPassword && loggerPassword.length < 8) {
    errors.push('LOGGER_PASSWORD must be at least 8 characters long');
  }
  if ((loggerPhone || loggerPassword) && nodeEnv === 'production') {
    errors.push(
      'LOGGER_PHONE/LOGGER_PASSWORD (demo login) must not be set in production',
    );
  }

  const superAdminUsername = asString(config.SUPERADMIN_USERNAME);
  const superAdminPassword = asString(config.SUPERADMIN_PASSWORD);
  const superAdminJwtSecret = asString(config.SUPER_ADMIN_JWT_SECRET);

  if (
    (superAdminUsername && !superAdminPassword) ||
    (!superAdminUsername && superAdminPassword)
  ) {
    errors.push(
      'SUPERADMIN_USERNAME and SUPERADMIN_PASSWORD must be configured together',
    );
  }
  if (superAdminPassword && superAdminPassword.length < 8) {
    errors.push('SUPERADMIN_PASSWORD must be at least 8 characters long');
  }
  if (superAdminJwtSecret && superAdminJwtSecret.length < 32) {
    errors.push('SUPER_ADMIN_JWT_SECRET must be at least 32 characters long');
  }

  const shopImageStorage = asString(config.SHOP_IMAGE_STORAGE);
  if (shopImageStorage && !['gcs', 'local'].includes(shopImageStorage)) {
    errors.push('SHOP_IMAGE_STORAGE must be "gcs" or "local"');
  }
  const shopImagePersistentDisk = asString(config.SHOP_IMAGE_PERSISTENT_DISK);
  if (!['', 'true', 'false'].includes(shopImagePersistentDisk)) {
    errors.push('SHOP_IMAGE_PERSISTENT_DISK must be true or false');
  }
  if (
    shopImageStorage === 'local' &&
    nodeEnv === 'production' &&
    shopImagePersistentDisk !== 'true'
  ) {
    errors.push(
      'SHOP_IMAGE_STORAGE=local is not allowed in production unless SHOP_IMAGE_PERSISTENT_DISK=true — container disks are ephemeral, so uploaded images would be lost',
    );
  }

  for (const flag of [
    'OLIVRAISON_ENABLED',
    'CATHEDIS_ENABLED',
    'DIGYLOG_ENABLED',
  ]) {
    if (!['', 'true', 'false'].includes(asString(config[flag])))
      errors.push(`${flag} must be true or false`);
  }

  const staffSalarySchedulerEnabled =
    asString(config.STAFF_SALARY_SCHEDULER_ENABLED) || 'false';
  const staffSalarySchedulerSecret = asString(
    config.STAFF_SALARY_SCHEDULER_SECRET,
  );
  if (!['true', 'false'].includes(staffSalarySchedulerEnabled))
    errors.push('STAFF_SALARY_SCHEDULER_ENABLED must be true or false');
  if (
    staffSalarySchedulerEnabled === 'true' &&
    staffSalarySchedulerSecret.length < 32
  )
    errors.push(
      'STAFF_SALARY_SCHEDULER_SECRET must be at least 32 characters when salary processing is enabled',
    );

  const notificationsSchedulerEnabled =
    asString(config.NOTIFICATIONS_SCHEDULER_ENABLED) || 'false';
  const notificationsSchedulerSecret = asString(
    config.NOTIFICATIONS_SCHEDULER_SECRET,
  );
  if (!['true', 'false'].includes(notificationsSchedulerEnabled))
    errors.push('NOTIFICATIONS_SCHEDULER_ENABLED must be true or false');
  if (
    notificationsSchedulerEnabled === 'true' &&
    notificationsSchedulerSecret.length < 32
  )
    errors.push(
      'NOTIFICATIONS_SCHEDULER_SECRET must be at least 32 characters when notification evaluation is enabled',
    );

  const autoOrderSchedulerEnabled =
    asString(config.PACKAGING_AUTO_ORDER_SCHEDULER_ENABLED) || 'false';
  const autoOrderSchedulerSecret = asString(
    config.PACKAGING_AUTO_ORDER_SCHEDULER_SECRET,
  );
  if (!['true', 'false'].includes(autoOrderSchedulerEnabled))
    errors.push('PACKAGING_AUTO_ORDER_SCHEDULER_ENABLED must be true or false');
  if (
    autoOrderSchedulerEnabled === 'true' &&
    autoOrderSchedulerSecret.length < 32
  )
    errors.push(
      'PACKAGING_AUTO_ORDER_SCHEDULER_SECRET must be at least 32 characters when the Auto Order sweep is enabled',
    );

  const accountsSchedulerEnabled =
    asString(config.ACCOUNTS_SCHEDULER_ENABLED) || 'false';
  const accountsSchedulerSecret = asString(config.ACCOUNTS_SCHEDULER_SECRET);
  if (!['true', 'false'].includes(accountsSchedulerEnabled))
    errors.push('ACCOUNTS_SCHEDULER_ENABLED must be true or false');
  if (
    accountsSchedulerEnabled === 'true' &&
    accountsSchedulerSecret.length < 32
  )
    errors.push(
      'ACCOUNTS_SCHEDULER_SECRET must be at least 32 characters when account purging is enabled',
    );

  const googleAdsEnabled = asString(config.GOOGLE_ADS_ENABLED) || 'false';
  const snapchatAdsEnabled = asString(config.SNAPCHAT_ADS_ENABLED) || 'false';
  if (!['true', 'false'].includes(snapchatAdsEnabled))
    errors.push('SNAPCHAT_ADS_ENABLED must be true or false');
  if (snapchatAdsEnabled === 'true') {
    for (const name of [
      'SNAPCHAT_ADS_CLIENT_ID',
      'SNAPCHAT_ADS_CLIENT_SECRET',
    ]) {
      if (!asString(config[name]))
        errors.push(`${name} is required when Snapchat Ads is enabled`);
    }
    try {
      const callback = new URL(asString(config.SNAPCHAT_ADS_REDIRECT_URI));
      if (
        callback.protocol !== 'https:' ||
        callback.pathname !== '/auth/snapchat-ads/callback'
      )
        errors.push(
          'Snapchat redirect must be HTTPS at /auth/snapchat-ads/callback',
        );
    } catch {
      errors.push('SNAPCHAT_ADS_REDIRECT_URI must be a valid HTTPS callback');
    }
    if (
      Buffer.from(asString(config.ADS_TOKEN_ENCRYPTION_KEY), 'base64')
        .length !== 32
    )
      errors.push(
        'ADS_TOKEN_ENCRYPTION_KEY must contain 32 base64-encoded bytes when Snapchat Ads is enabled',
      );
  }
  for (const name of [
    'SNAPCHAT_ADS_AUTH_SUCCESS_REDIRECT_URL',
    'SNAPCHAT_ADS_AUTH_FAILURE_REDIRECT_URL',
  ]) {
    if (asString(config[name])) {
      try {
        const u = new URL(asString(config[name]));
        if (u.protocol !== 'https:') errors.push(`${name} must be HTTPS`);
      } catch {
        errors.push(`${name} must be a valid URL`);
      }
    }
  }
  for (const [name, maximum] of [
    ['SNAPCHAT_ADS_HTTP_TIMEOUT_MS', 60000],
    ['SNAPCHAT_ADS_OAUTH_STATE_TTL_SECONDS', 1800],
    ['OTP_SEND_MAX_PER_IP_PER_HOUR', 100000],
    ['OTP_SEND_MAX_PER_HOUR', 100000],
  ] as const) {
    const value = asString(config[name]);
    if (
      value &&
      (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > maximum)
    )
      errors.push(
        `${name} must be a positive integer no greater than ${maximum}`,
      );
  }
  if (!['true', 'false'].includes(googleAdsEnabled))
    errors.push('GOOGLE_ADS_ENABLED must be true or false');
  if (googleAdsEnabled === 'true') {
    for (const key of [
      'GOOGLE_ADS_CLIENT_ID',
      'GOOGLE_ADS_CLIENT_SECRET',
      'GOOGLE_ADS_REDIRECT_URI',
    ]) {
      if (!asString(config[key]))
        errors.push(`${key} is required when GOOGLE_ADS_ENABLED=true`);
    }
  }
  const googleAdsApiVersion = asString(config.GOOGLE_ADS_API_VERSION);
  if (googleAdsApiVersion && !/^v\d{2,3}$/.test(googleAdsApiVersion))
    errors.push('GOOGLE_ADS_API_VERSION must look like v25');

  const metaAdsEnabled = asString(config.META_ADS_ENABLED) || 'false';
  if (!['true', 'false'].includes(metaAdsEnabled))
    errors.push('META_ADS_ENABLED must be true or false');
  if (metaAdsEnabled === 'true') {
    if (!asString(config.META_ADS_APP_ID) && !asString(config.META_APP_ID))
      errors.push(
        'META_ADS_APP_ID (or META_APP_ID) is required when META_ADS_ENABLED=true',
      );
    if (
      !asString(config.META_ADS_APP_SECRET) &&
      !asString(config.META_APP_SECRET)
    )
      errors.push(
        'META_ADS_APP_SECRET (or META_APP_SECRET) is required when META_ADS_ENABLED=true',
      );
    if (!asString(config.META_ADS_REDIRECT_URI))
      errors.push(
        'META_ADS_REDIRECT_URI is required when META_ADS_ENABLED=true',
      );
  }
  const metaAdsApiVersion = asString(config.META_ADS_API_VERSION);
  if (metaAdsApiVersion && !/^v\d{2,3}\.\d$/.test(metaAdsApiVersion))
    errors.push('META_ADS_API_VERSION must look like v25.0');

  const whatsAppEnabled = asString(config.WHATSAPP_ENABLED) || 'false';
  if (!['true', 'false'].includes(whatsAppEnabled))
    errors.push('WHATSAPP_ENABLED must be true or false');
  if (whatsAppEnabled === 'true') {
    for (const key of [
      'META_APP_ID',
      'META_APP_SECRET',
      'META_WHATSAPP_CONFIG_ID',
      'META_WHATSAPP_WEBHOOK_VERIFY_TOKEN',
    ]) {
      if (!asString(config[key]))
        errors.push(`${key} is required when WHATSAPP_ENABLED=true`);
    }
    const whatsAppKey = asString(config.WHATSAPP_TOKEN_ENCRYPTION_KEY);
    if (Buffer.from(whatsAppKey, 'base64').length !== 32)
      errors.push(
        'WHATSAPP_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key when WHATSAPP_ENABLED=true',
      );
  }
  // TEMPORARY frontend preview mode — remove with src/whatsapp/mock/.
  const whatsAppMockData = asString(config.WHATSAPP_MOCK_DATA) || 'false';
  if (!['true', 'false'].includes(whatsAppMockData))
    errors.push('WHATSAPP_MOCK_DATA must be true or false');
  if (whatsAppMockData === 'true' && whatsAppEnabled === 'true')
    errors.push(
      'WHATSAPP_MOCK_DATA and WHATSAPP_ENABLED cannot both be true — turn mock data off when real WhatsApp is enabled',
    );
  const metaGraphApiVersion = asString(config.META_GRAPH_API_VERSION);
  if (metaGraphApiVersion && !/^v\d{2,3}\.\d$/.test(metaGraphApiVersion))
    errors.push('META_GRAPH_API_VERSION must look like v21.0');

  const whatsAppSchedulerEnabled =
    asString(config.WHATSAPP_SCHEDULER_ENABLED) || 'false';
  const whatsAppSchedulerSecret = asString(config.WHATSAPP_SCHEDULER_SECRET);
  if (!['true', 'false'].includes(whatsAppSchedulerEnabled))
    errors.push('WHATSAPP_SCHEDULER_ENABLED must be true or false');
  if (
    whatsAppSchedulerEnabled === 'true' &&
    whatsAppSchedulerSecret.length < 32
  )
    errors.push(
      'WHATSAPP_SCHEDULER_SECRET must be at least 32 characters when WhatsApp dispatch is enabled',
    );

  const billingCheckoutUrl = asString(config.BILLING_CHECKOUT_URL);
  if (billingCheckoutUrl && !/^https:\/\/\S+$/.test(billingCheckoutUrl))
    errors.push('BILLING_CHECKOUT_URL must be an https:// URL');

  for (const key of [
    'BILLING_CHECKOUT_SUCCESS_URL',
    'BILLING_CHECKOUT_CANCEL_URL',
  ]) {
    const target = asString(config[key]);
    if (
      target &&
      !isValidOAuthCompletionUrl(target, oauthMobileRedirectSchemes)
    )
      errors.push(oauthCompletionUrlError(key, oauthMobileRedirectSchemes));
  }

  const stripeBillingEnabled =
    asString(config.STRIPE_BILLING_ENABLED) || 'false';
  if (!['true', 'false'].includes(stripeBillingEnabled))
    errors.push('STRIPE_BILLING_ENABLED must be true or false');
  if (stripeBillingEnabled === 'true') {
    let isolatedDatabase = false;
    try {
      isolatedDatabase =
        new URL(asString(config.DATABASE_URL)).pathname ===
        '/zomaal_stripe_staging';
    } catch {
      /* invalid database URL */
    }
    if (!isolatedDatabase || config.STRIPE_BILLING_ENVIRONMENT !== 'staging')
      errors.push(
        'Stripe sandbox billing requires the isolated zomaal_stripe_staging database and staging environment',
      );
    if (!/^(sk|rk)_test_/.test(asString(config.STRIPE_SECRET_KEY)))
      errors.push('Stripe staging requires a sandbox secret key');
    if (!asString(config.STRIPE_WEBHOOK_SECRET).startsWith('whsec_'))
      errors.push('Stripe webhook signing secret is required');
    if (!/^https:\/\/\S+$/.test(asString(config.STRIPE_PUBLIC_BASE_URL)))
      errors.push('STRIPE_PUBLIC_BASE_URL must be HTTPS');
    for (const name of [
      'STRIPE_STARTER_MONTHLY_PRICE_ID',
      'STRIPE_PRO_MONTHLY_PRICE_ID',
    ]) {
      if (!asString(config[name]).startsWith('price_'))
        errors.push(`${name} is required`);
    }
  }

  const pushNotificationsEnabled =
    asString(config.PUSH_NOTIFICATIONS_ENABLED) || 'false';
  const fcmProjectId = asString(config.FCM_PROJECT_ID);
  if (!['true', 'false'].includes(pushNotificationsEnabled))
    errors.push('PUSH_NOTIFICATIONS_ENABLED must be true or false');
  if (pushNotificationsEnabled === 'true' && !fcmProjectId)
    errors.push(
      'FCM_PROJECT_ID is required when PUSH_NOTIFICATIONS_ENABLED is true',
    );

  const ecommerceSyncSchedulerEnabled =
    config.ECOMMERCE_SYNC_SCHEDULER_ENABLED === 'true';
  const ecommerceSyncSchedulerSecret = asString(
    config.ECOMMERCE_SYNC_SCHEDULER_SECRET,
  );
  const ecommerceSyncConcurrency = boundedPositiveInteger(
    'ECOMMERCE_SYNC_CONCURRENCY',
    config.ECOMMERCE_SYNC_CONCURRENCY,
    2,
    10,
    errors,
  );
  const ecommerceSyncMaxConnections = boundedPositiveInteger(
    'ECOMMERCE_SYNC_MAX_CONNECTIONS',
    config.ECOMMERCE_SYNC_MAX_CONNECTIONS,
    100,
    1000,
    errors,
  );
  const ecommerceSyncMinIntervalMinutes = boundedPositiveInteger(
    'ECOMMERCE_SYNC_MIN_INTERVAL_MINUTES',
    config.ECOMMERCE_SYNC_MIN_INTERVAL_MINUTES,
    15,
    1440,
    errors,
  );

  if (
    ecommerceSyncSchedulerEnabled &&
    ecommerceSyncSchedulerSecret.length < 32
  ) {
    errors.push(
      'ECOMMERCE_SYNC_SCHEDULER_SECRET must be at least 32 characters when scheduled synchronization is enabled',
    );
  }

  const adsSyncSchedulerEnabled =
    asString(config.ADS_SYNC_SCHEDULER_ENABLED) || 'false';
  const adsSyncSchedulerSecret = asString(config.ADS_SYNC_SCHEDULER_SECRET);
  if (!['true', 'false'].includes(adsSyncSchedulerEnabled)) {
    errors.push('ADS_SYNC_SCHEDULER_ENABLED must be true or false');
  }
  if (
    adsSyncSchedulerEnabled === 'true' &&
    adsSyncSchedulerSecret.length < 32
  ) {
    errors.push(
      'ADS_SYNC_SCHEDULER_SECRET must be at least 32 characters when scheduled ads synchronization is enabled',
    );
  }

  const quickLivraisonSyncSchedulerEnabled =
    config.QUICKLIVRAISON_SYNC_SCHEDULER_ENABLED === 'true';
  const quickLivraisonSyncSchedulerSecret = asString(
    config.QUICKLIVRAISON_SYNC_SCHEDULER_SECRET,
  );
  const quickLivraisonSyncConcurrency = boundedPositiveInteger(
    'QUICKLIVRAISON_SYNC_CONCURRENCY',
    config.QUICKLIVRAISON_SYNC_CONCURRENCY,
    2,
    10,
    errors,
  );
  const quickLivraisonSyncMaxConnections = boundedPositiveInteger(
    'QUICKLIVRAISON_SYNC_MAX_CONNECTIONS',
    config.QUICKLIVRAISON_SYNC_MAX_CONNECTIONS,
    100,
    1000,
    errors,
  );
  const quickLivraisonSyncMinIntervalMinutes = boundedPositiveInteger(
    'QUICKLIVRAISON_SYNC_MIN_INTERVAL_MINUTES',
    config.QUICKLIVRAISON_SYNC_MIN_INTERVAL_MINUTES,
    15,
    1440,
    errors,
  );
  if (
    quickLivraisonSyncSchedulerEnabled &&
    quickLivraisonSyncSchedulerSecret.length < 32
  ) {
    errors.push(
      'QUICKLIVRAISON_SYNC_SCHEDULER_SECRET must be at least 32 characters when scheduled synchronization is enabled',
    );
  }

  const courierSyncSchedulerEnabled =
    config.COURIER_SYNC_SCHEDULER_ENABLED === 'true';
  const courierSyncSchedulerSecret = asString(
    config.COURIER_SYNC_SCHEDULER_SECRET,
  );
  if (courierSyncSchedulerEnabled && courierSyncSchedulerSecret.length < 32) {
    errors.push(
      'COURIER_SYNC_SCHEDULER_SECRET must be at least 32 characters when scheduled synchronization is enabled',
    );
  }

  const shopifyApiKey = asString(config.SHOPIFY_API_KEY);
  const shopifyApiSecret = asString(config.SHOPIFY_API_SECRET);
  const shopifyEnabled =
    config.SHOPIFY_ENABLED === 'true' ||
    Boolean(shopifyApiKey || shopifyApiSecret);
  const cliAppUrl =
    normalizeUrl(asString(config.APP_URL)) ||
    normalizeUrl(asString(config.HOST));
  const shopifyAppUrl =
    cliAppUrl || normalizeUrl(asString(config.SHOPIFY_APP_URL));
  const configuredRedirectUri = asString(config.SHOPIFY_REDIRECT_URI);
  const shopifyRedirectUri =
    (cliAppUrl
      ? new URL(SHOPIFY_CALLBACK_PATH, cliAppUrl).toString()
      : normalizeUrl(configuredRedirectUri)) ||
    (shopifyAppUrl
      ? new URL(SHOPIFY_CALLBACK_PATH, shopifyAppUrl).toString()
      : '');
  const shopifyApiVersion = asString(config.SHOPIFY_API_VERSION) || '2026-07';
  const shopifyScopes = normalizeCsv(
    asString(config.SHOPIFY_SCOPES) ||
      asString(config.SCOPES) ||
      'read_products,read_orders,read_customers',
  );
  const shopifyTokenEncryptionKey = decodeBase64Key(
    asString(config.SHOPIFY_TOKEN_ENCRYPTION_KEY),
  );
  const oauthStateTtlSeconds = positiveInteger(
    config.SHOPIFY_OAUTH_STATE_TTL_SECONDS,
    600,
  );
  const refreshSkewSeconds = positiveInteger(
    config.SHOPIFY_TOKEN_REFRESH_SKEW_SECONDS,
    300,
  );
  const shopifyHttpTimeoutMs = positiveInteger(
    config.SHOPIFY_HTTP_TIMEOUT_MS,
    15000,
  );

  if (shopifyEnabled) {
    if (!shopifyApiKey) {
      errors.push('SHOPIFY_API_KEY is required when Shopify is enabled');
    }
    if (!shopifyApiSecret) {
      errors.push('SHOPIFY_API_SECRET is required when Shopify is enabled');
    }
    if (!shopifyAppUrl) {
      errors.push(
        'SHOPIFY_APP_URL, APP_URL, or HOST is required when Shopify is enabled',
      );
    }
    if (!shopifyRedirectUri) {
      errors.push(
        'SHOPIFY_REDIRECT_URI could not be derived when Shopify is enabled',
      );
    }
    if (shopifyTokenEncryptionKey.length !== 32) {
      errors.push(
        'SHOPIFY_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key',
      );
    }
    if (!/^(?:\d{4}-(?:01|04|07|10)|unstable)$/.test(shopifyApiVersion)) {
      errors.push(
        'SHOPIFY_API_VERSION must be a quarterly version such as 2026-07',
      );
    }
  }

  for (const [key, value] of [
    [
      'SHOPIFY_AUTH_SUCCESS_REDIRECT_URL',
      config.SHOPIFY_AUTH_SUCCESS_REDIRECT_URL,
    ],
    [
      'SHOPIFY_AUTH_FAILURE_REDIRECT_URL',
      config.SHOPIFY_AUTH_FAILURE_REDIRECT_URL,
    ],
  ] as const) {
    if (
      asString(value) &&
      !isValidOAuthCompletionUrl(asString(value), oauthMobileRedirectSchemes)
    ) {
      errors.push(oauthCompletionUrlError(key, oauthMobileRedirectSchemes));
    }
  }

  // CLIENT_ID and CLIENT_SECRET are retained as migration aliases because
  // early YouCan installations used those generic names. Namespaced values
  // always win and should be used for new deployments.
  const youCanClientId =
    asString(config.YOUCAN_CLIENT_ID) || asString(config.CLIENT_ID);
  const youCanClientSecret =
    asString(config.YOUCAN_CLIENT_SECRET) || asString(config.CLIENT_SECRET);
  const youCanEnabled =
    config.YOUCAN_ENABLED === 'true' ||
    Boolean(youCanClientId || youCanClientSecret);
  const youCanAppUrl =
    normalizeUrl(asString(config.YOUCAN_APP_URL)) ||
    normalizeUrl(asString(config.APP_URL)) ||
    normalizeUrl(asString(config.HOST));
  const youCanRedirectUri =
    normalizeUrl(asString(config.YOUCAN_REDIRECT_URI)) ||
    (youCanAppUrl
      ? new URL(YOUCAN_CALLBACK_PATH, youCanAppUrl).toString()
      : '');
  const youCanTokenEncryptionKey = decodeBase64Key(
    asString(config.YOUCAN_TOKEN_ENCRYPTION_KEY),
  );
  const youCanScopes = normalizeCsv(asString(config.YOUCAN_SCOPES) || '*');
  const youCanOauthStateTtlSeconds = positiveInteger(
    config.YOUCAN_OAUTH_STATE_TTL_SECONDS,
    600,
  );
  const youCanTokenRefreshSkewSeconds = positiveInteger(
    config.YOUCAN_TOKEN_REFRESH_SKEW_SECONDS,
    300,
  );
  const youCanHttpTimeoutMs = positiveInteger(
    config.YOUCAN_HTTP_TIMEOUT_MS,
    15000,
  );

  if (youCanEnabled) {
    if (!youCanClientId) {
      errors.push('YOUCAN_CLIENT_ID is required when YouCan is enabled');
    }
    if (!youCanClientSecret) {
      errors.push('YOUCAN_CLIENT_SECRET is required when YouCan is enabled');
    }
    if (!youCanRedirectUri) {
      errors.push(
        'YOUCAN_REDIRECT_URI or YOUCAN_APP_URL is required when YouCan is enabled',
      );
    }
    if (youCanTokenEncryptionKey.length !== 32) {
      errors.push(
        'YOUCAN_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key',
      );
    }
    if (youCanScopes.includes('*') && youCanScopes.length !== 1) {
      errors.push('YOUCAN_SCOPES must use * alone');
    } else if (
      !youCanScopes.includes('*') &&
      !youCanScopes.includes('view-store-info')
    ) {
      errors.push(
        'YOUCAN_SCOPES must be * or include view-store-info so the connected store can be identified',
      );
    }
  }

  for (const [key, value] of [
    [
      'YOUCAN_AUTH_SUCCESS_REDIRECT_URL',
      config.YOUCAN_AUTH_SUCCESS_REDIRECT_URL,
    ],
    [
      'YOUCAN_AUTH_FAILURE_REDIRECT_URL',
      config.YOUCAN_AUTH_FAILURE_REDIRECT_URL,
    ],
  ] as const) {
    if (
      asString(value) &&
      !isValidOAuthCompletionUrl(asString(value), oauthMobileRedirectSchemes)
    ) {
      errors.push(oauthCompletionUrlError(key, oauthMobileRedirectSchemes));
    }
  }

  const lightfunnelsClientId = asString(config.LIGHTFUNNELS_CLIENT_ID);
  const lightfunnelsClientSecret = asString(config.LIGHTFUNNELS_CLIENT_SECRET);
  const lightfunnelsEnabled =
    config.LIGHTFUNNELS_ENABLED === 'true' ||
    Boolean(lightfunnelsClientId || lightfunnelsClientSecret);
  const lightfunnelsAppUrl =
    normalizeUrl(asString(config.LIGHTFUNNELS_APP_URL)) ||
    normalizeUrl(asString(config.APP_URL)) ||
    normalizeUrl(asString(config.HOST));
  const lightfunnelsRedirectUri =
    normalizeUrl(asString(config.LIGHTFUNNELS_REDIRECT_URI)) ||
    (lightfunnelsAppUrl
      ? new URL(LIGHTFUNNELS_CALLBACK_PATH, lightfunnelsAppUrl).toString()
      : '');
  const lightfunnelsScopes = normalizeCsv(
    asString(config.LIGHTFUNNELS_SCOPES) || 'orders,funnels,products,customers',
  );
  const lightfunnelsTokenEncryptionKey = decodeBase64Key(
    asString(config.LIGHTFUNNELS_TOKEN_ENCRYPTION_KEY),
  );
  const lightfunnelsOauthStateTtlSeconds = positiveInteger(
    config.LIGHTFUNNELS_OAUTH_STATE_TTL_SECONDS,
    600,
  );
  const lightfunnelsHttpTimeoutMs = positiveInteger(
    config.LIGHTFUNNELS_HTTP_TIMEOUT_MS,
    15000,
  );

  if (lightfunnelsEnabled) {
    if (!lightfunnelsClientId) {
      errors.push(
        'LIGHTFUNNELS_CLIENT_ID is required when Lightfunnels is enabled',
      );
    }
    if (!lightfunnelsClientSecret) {
      errors.push(
        'LIGHTFUNNELS_CLIENT_SECRET is required when Lightfunnels is enabled',
      );
    }
    if (!lightfunnelsRedirectUri) {
      errors.push(
        'LIGHTFUNNELS_REDIRECT_URI or LIGHTFUNNELS_APP_URL is required when Lightfunnels is enabled',
      );
    }
    if (lightfunnelsTokenEncryptionKey.length !== 32) {
      errors.push(
        'LIGHTFUNNELS_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key',
      );
    }
    if (!lightfunnelsScopes.includes('orders')) {
      errors.push(
        'LIGHTFUNNELS_SCOPES must include orders for revenue synchronization',
      );
    }
    if (!lightfunnelsScopes.includes('funnels')) {
      errors.push(
        'LIGHTFUNNELS_SCOPES must include funnels so the connected account can be identified',
      );
    }
    if (!lightfunnelsScopes.includes('products')) {
      errors.push(
        'LIGHTFUNNELS_SCOPES must include products for catalog synchronization',
      );
    }
    if (!lightfunnelsScopes.includes('customers')) {
      errors.push(
        'LIGHTFUNNELS_SCOPES must include customers for customer metrics and data access',
      );
    }
  }

  for (const [key, value] of [
    [
      'LIGHTFUNNELS_AUTH_SUCCESS_REDIRECT_URL',
      config.LIGHTFUNNELS_AUTH_SUCCESS_REDIRECT_URL,
    ],
    [
      'LIGHTFUNNELS_AUTH_FAILURE_REDIRECT_URL',
      config.LIGHTFUNNELS_AUTH_FAILURE_REDIRECT_URL,
    ],
  ] as const) {
    if (
      asString(value) &&
      !isValidOAuthCompletionUrl(asString(value), oauthMobileRedirectSchemes)
    ) {
      errors.push(oauthCompletionUrlError(key, oauthMobileRedirectSchemes));
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration: ${errors.join(', ')}`);
  }

  return {
    ...config,
    STAFF_SALARY_SCHEDULER_ENABLED: staffSalarySchedulerEnabled,
    STAFF_SALARY_SCHEDULER_SECRET: staffSalarySchedulerSecret,
    NOTIFICATIONS_SCHEDULER_ENABLED: notificationsSchedulerEnabled,
    NOTIFICATIONS_SCHEDULER_SECRET: notificationsSchedulerSecret,
    ACCOUNTS_SCHEDULER_ENABLED: accountsSchedulerEnabled,
    ACCOUNTS_SCHEDULER_SECRET: accountsSchedulerSecret,
    BILLING_CHECKOUT_URL: billingCheckoutUrl,
    STRIPE_BILLING_ENABLED: stripeBillingEnabled,
    GOOGLE_ADS_ENABLED: googleAdsEnabled,
    SNAPCHAT_ADS_ENABLED: snapchatAdsEnabled,
    META_ADS_ENABLED: metaAdsEnabled,
    PUSH_NOTIFICATIONS_ENABLED: pushNotificationsEnabled,
    FCM_PROJECT_ID: fcmProjectId,
    PORT: port,
    PRODUCT_IMAGE_BUCKET: productImageBucket,
    OAUTH_MOBILE_REDIRECT_SCHEMES: oauthMobileRedirectSchemes.join(','),
    ECOMMERCE_SYNC_SCHEDULER_ENABLED: ecommerceSyncSchedulerEnabled,
    ECOMMERCE_SYNC_SCHEDULER_SECRET: ecommerceSyncSchedulerSecret,
    ECOMMERCE_SYNC_CONCURRENCY: ecommerceSyncConcurrency,
    ECOMMERCE_SYNC_MAX_CONNECTIONS: ecommerceSyncMaxConnections,
    ECOMMERCE_SYNC_MIN_INTERVAL_MINUTES: ecommerceSyncMinIntervalMinutes,
    ADS_SYNC_SCHEDULER_ENABLED: adsSyncSchedulerEnabled,
    ADS_SYNC_SCHEDULER_SECRET: adsSyncSchedulerSecret,
    QUICKLIVRAISON_SYNC_SCHEDULER_ENABLED: quickLivraisonSyncSchedulerEnabled,
    QUICKLIVRAISON_SYNC_SCHEDULER_SECRET: quickLivraisonSyncSchedulerSecret,
    QUICKLIVRAISON_SYNC_CONCURRENCY: quickLivraisonSyncConcurrency,
    QUICKLIVRAISON_SYNC_MAX_CONNECTIONS: quickLivraisonSyncMaxConnections,
    QUICKLIVRAISON_SYNC_MIN_INTERVAL_MINUTES:
      quickLivraisonSyncMinIntervalMinutes,
    COURIER_SYNC_SCHEDULER_ENABLED: courierSyncSchedulerEnabled,
    COURIER_SYNC_SCHEDULER_SECRET: courierSyncSchedulerSecret,
    SHOPIFY_ENABLED: shopifyEnabled,
    SHOPIFY_APP_URL: shopifyAppUrl,
    SHOPIFY_REDIRECT_URI: shopifyRedirectUri,
    SHOPIFY_API_VERSION: shopifyApiVersion,
    SHOPIFY_SCOPES: shopifyScopes.join(','),
    SHOPIFY_OAUTH_STATE_TTL_SECONDS: oauthStateTtlSeconds,
    SHOPIFY_TOKEN_REFRESH_SKEW_SECONDS: refreshSkewSeconds,
    SHOPIFY_HTTP_TIMEOUT_MS: shopifyHttpTimeoutMs,
    YOUCAN_ENABLED: youCanEnabled,
    YOUCAN_CLIENT_ID: youCanClientId,
    YOUCAN_CLIENT_SECRET: youCanClientSecret,
    YOUCAN_APP_URL: youCanAppUrl,
    YOUCAN_REDIRECT_URI: youCanRedirectUri,
    YOUCAN_SCOPES: youCanScopes.join(','),
    YOUCAN_OAUTH_STATE_TTL_SECONDS: youCanOauthStateTtlSeconds,
    YOUCAN_TOKEN_REFRESH_SKEW_SECONDS: youCanTokenRefreshSkewSeconds,
    YOUCAN_HTTP_TIMEOUT_MS: youCanHttpTimeoutMs,
    LIGHTFUNNELS_ENABLED: lightfunnelsEnabled,
    LIGHTFUNNELS_CLIENT_ID: lightfunnelsClientId,
    LIGHTFUNNELS_CLIENT_SECRET: lightfunnelsClientSecret,
    LIGHTFUNNELS_APP_URL: lightfunnelsAppUrl,
    LIGHTFUNNELS_REDIRECT_URI: lightfunnelsRedirectUri,
    LIGHTFUNNELS_SCOPES: lightfunnelsScopes.join(','),
    LIGHTFUNNELS_OAUTH_STATE_TTL_SECONDS: lightfunnelsOauthStateTtlSeconds,
    LIGHTFUNNELS_HTTP_TIMEOUT_MS: lightfunnelsHttpTimeoutMs,
    APP_NAME: asString(config.APP_NAME) || 'Zomaal',
    APP_VERSION: asString(config.APP_VERSION) || '1.0.0',
    PRIVACY_POLICY_URL:
      normalizeUrl(asString(config.PRIVACY_POLICY_URL)) || null,
    ABOUT_APP_URL: normalizeUrl(asString(config.ABOUT_APP_URL)) || null,
    TERMS_OF_SERVICE_URL:
      normalizeUrl(asString(config.TERMS_OF_SERVICE_URL)) || null,
    SUPPORT_EMAIL: asString(config.SUPPORT_EMAIL) || null,
  };
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeUrl(value: string): string {
  if (!value) {
    return '';
  }

  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function isValidOAuthCompletionUrl(
  value: string,
  allowedMobileSchemes: string[],
): boolean {
  try {
    const url = new URL(value);
    const scheme = url.protocol.replace(/:$/, '').toLowerCase();
    if (scheme === 'http' || scheme === 'https') {
      return Boolean(normalizeUrl(value));
    }
    return (
      allowedMobileSchemes.includes(scheme) &&
      Boolean(url.hostname || url.pathname)
    );
  } catch {
    return false;
  }
}

function oauthCompletionUrlError(
  key: string,
  allowedMobileSchemes: string[],
): string {
  const mobileHint =
    allowedMobileSchemes.length > 0
      ? ` or use an allowed mobile scheme (${allowedMobileSchemes
          .map((scheme) => `${scheme}://`)
          .join(', ')})`
      : '';
  return `${key} must be an absolute HTTP or HTTPS URL${mobileHint}`;
}

function decodeBase64Key(value: string): Buffer {
  try {
    return value ? Buffer.from(value, 'base64') : Buffer.alloc(0);
  } catch {
    return Buffer.alloc(0);
  }
}

function positiveInteger(value: unknown, fallback: number): number {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function boundedPositiveInteger(
  key: string,
  value: unknown,
  fallback: number,
  maximum: number,
  errors: string[],
): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    errors.push(`${key} must be an integer between 1 and ${maximum}`);
    return fallback;
  }

  return parsed;
}

function normalizeCsv(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ].sort();
}

function isValidBucketName(value: string): boolean {
  const components = value.split('.');
  return (
    value.length >= 3 &&
    value.length <= 222 &&
    components.every(
      (component) =>
        component.length >= 1 &&
        component.length <= 63 &&
        /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/.test(component),
    ) &&
    !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value) &&
    !value.startsWith('goog') &&
    !value.includes('google')
  );
}
