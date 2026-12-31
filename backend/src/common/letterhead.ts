import { BRAND_LOGO } from './brand-logo';

/** The company's name as it stands on its official documents. */
export const COMPANY_NAME = 'ACEVA Technology (Private) Limited';

/**
 * The official head of a printable page: the logo on white at the left side, the given words at the right, a blue rule
 * under both. `right` is HTML that the caller has already escaped. The picture travels inside the page, so a page that
 * shows it must allow `img-src data:`.
 */
export function letterheadHtml(right: string): string {
  return (
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:24px;border-bottom:2px solid #1d4ed8;padding-bottom:12px;margin-bottom:20px">' +
    `<img src="data:image/png;base64,${BRAND_LOGO.png}" alt="Aceva Technology" width="150">` +
    `<div style="text-align:right">${right}</div></div>`
  );
}
