const INTERNAL_TITLE_RE = /^(?:shell|intake)-[a-z0-9]+$/i;

export function couponHarnessRequiresAdminOnboarding(story) {
  return Boolean(story?.coupon) && (story?.steps || []).includes('collaborator');
}

export function assertAdminOnboardingCaptures(story, adminArtifacts) {
  if (!couponHarnessRequiresAdminOnboarding(story)) return '';
  const count = adminArtifacts?.onboardingCaptures?.length || 0;
  if (count > 0) return '';
  return 'admin-onboarding-captures-missing';
}

export function sanitizeInviteCaptureDetail(error) {
  return String(error?.message || error || '')
    .replace(/session=[^&\s]+/gi, 'session=[redacted]')
    .replace(/token=[^&\s]+/gi, 'token=[redacted]')
    .replace(/payment_intent=[^&\s]+/gi, 'payment_intent=[redacted]')
    .replace(/https?:\/\/\S+/gi, '[url-redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export function formatInviteCaptureError(role, screen, error) {
  const base = `${role}-${screen}-capture-or-upload-failed`;
  const detail = sanitizeInviteCaptureDetail(error);
  return detail ? `${base}: ${detail}` : base;
}

export function sharedLandingHeadingText(title) {
  const value = String(title || '').replace(/\s+/g, ' ').trim();
  if (!value || INTERNAL_TITLE_RE.test(value)) return '';
  return value;
}

export async function waitForSharedLanding(page, title, waitOptions = { timeout: 30000 }) {
  const expected = sharedLandingHeadingText(title);
  const heading = expected && typeof page?.getByRole === 'function'
    ? page.getByRole('heading', { name: expected, exact: false }).first()
    : page.locator('h1, [data-ts-shared-header]').first();
  try {
    await heading.waitFor(waitOptions);
  } catch (error) {
    const bootError = typeof page?.locator === 'function'
      ? await page.locator('[data-shared-boot-error]').first().textContent({ timeout: 500 }).catch(() => '')
      : '';
    if (String(bootError || '').trim()) {
      throw new Error(`shared landing boot error: ${String(bootError).trim()}`);
    }
    const visibleHeading = typeof page?.locator === 'function'
      ? await page.locator('h1').first().textContent({ timeout: 500 }).catch(() => '')
      : '';
    const found = String(visibleHeading || '').replace(/\s+/g, ' ').trim();
    if (expected && found) {
      throw new Error(`shared landing heading mismatch (expected "${expected}", found "${found}")`);
    }
    throw error;
  }
}
