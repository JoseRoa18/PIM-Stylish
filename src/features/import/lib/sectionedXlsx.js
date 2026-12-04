// The PIM's own Excel (user, 2026-10-15: "seccionalo"): the bulk-upload
// template, the PIM export and every report in that look.
//
// The writer itself lives in supabase/functions/_shared/sectionedXlsx.js, so
// the edge function that writes the retailers' product files every night
// builds its workbooks with the very same code (2026-12-03). This module is
// the app's door to it: it loads JSZip on demand (kept out of the first
// bundle) and hands it to the writer. Change the look over there, never here.
//
// sheets: [{ name, kind?, sections: [{ title, color, headers }], rows: [[value…]], formats? }]
// — see the writer's header for every option (widths, emptyText, cellColor,
// report pages with `blocks`).
import { buildWorkbook } from '../../../../supabase/functions/_shared/sectionedXlsx.js';

export { colLetter } from '../../../../supabase/functions/_shared/sectionedXlsx.js';

/**
 * The workbook as a Blob (.xlsx), its sheets in the given order (report pages
 * included). `validationFor(header, kind)` → what a column checks from row 3,
 * or null; `task` (a src/lib/taskProgress reporter, optional) moves through
 * the sheets written (first 60%) and the zipping (the rest).
 */
export async function buildSectionedWorkbook(sheets, { validationFor = null, task = null } = {}) {
  if (!sheets.length) throw new Error('Nothing to write.');
  const { default: JSZip } = await import('jszip');
  return buildWorkbook(JSZip, sheets, { validationFor, task });
}
