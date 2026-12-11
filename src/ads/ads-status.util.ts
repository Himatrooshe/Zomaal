/** TikTok ENABLE, Google ENABLED, Meta and Snapchat ACTIVE. */
export function isRunningStatus(status: string): boolean {
  return /ENABLE/i.test(status) || /^ACTIVE$/i.test(status);
}
