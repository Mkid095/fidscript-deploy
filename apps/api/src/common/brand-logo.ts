/**
 * The brand logo for outbound (system) mail.
 *
 * The mark is hotlinked from the platform's own logo asset — served through
 * webmail's next/image optimizer, the same address the webmail UI uses — so
 * the logo in the inbox and the logo in the app are always the same file,
 * kept in one place. If the logo asset or its address changes, update
 * BRAND_LOGO_URL here and every system-mail template follows.
 *
 * Note: some clients (Outlook desktop) hide remote images until the reader
 * expands "display images" — the alt text carries the brand name meanwhile.
 */
export const BRAND_LOGO_URL = "https://webmail.fidscript.com/_next/image?url=%2Flogo.png&w=32&q=75";

/**
 * The ready-made `<img>` for the dark system-mail card header — the 56 px
 * rounded mark every system-mail template shares.
 */
export const BRAND_LOGO_IMG_HTML =
  `<img src="${BRAND_LOGO_URL}" alt="FIDScript" width="56" height="56" style="display:block;margin:0 auto 8px;border-radius:8px;" />`;
