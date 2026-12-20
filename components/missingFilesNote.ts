// Card 265: when a preview is missing files, say so in plain words and offer
// to fetch them again.
//
// The user never sees a filename, a file count, or anything technical. The
// failed-file URLs stay internal: they are what the "Try fetching them again"
// button sends to the backend, and nothing more. The note copy below is the
// only user-facing text this module owns.
import type { PreviewIssueEvidence } from './previewIssueSummary';

export const MISSING_FILES_NOTE =
  'Your preview is missing some files, so parts of the page may look broken.';
export const MISSING_FILES_REFETCH_LABEL = 'Try fetching them again';
export const MISSING_FILES_REFETCHING_LABEL = 'Fetching the missing files...';
export const MISSING_FILES_BLANK_TITLE = 'Your preview could not load';
export const MISSING_FILES_BLANK_MESSAGE =
  'Some of the files it needs are missing. Try fetching them again, or ask the AI to fix it.';

export type MissingFilesState = {
  // Failed-file URLs, internal only. Never rendered to the user.
  urls: string[];
  confirmedBlank: boolean;
  // True when the preview is blank and every critical event is a failed
  // file (no exception, rejection, or other failure mixed in).
  missingFilesOnly: boolean;
};

const FAILED_FILE_KINDS = new Set(['http_error', 'request_failure', 'resource_error']);

// The failed-file URLs behind a preview-issue evidence object, deduped.
// Collects from critical and warning events: a 404 image is often a warning
// while a 404 stylesheet is critical, and both are files the preview lacks.
export function getMissingFileUrls(evidence: PreviewIssueEvidence | null | undefined): string[] {
  if (!evidence) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const event of [...evidence.criticalEvents, ...evidence.warningEvents]) {
    if (!FAILED_FILE_KINDS.has(String(event.kind || '').toLowerCase())) continue;
    const url = String(event.url || '').trim();
    if (!url || seen.has(url)) continue;
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

// True when the preview is confirmed blank and the only reason found is
// missing files. An exception, rejection, or any other critical event
// means the blank page may have another cause, so the missing-files note
// must not take over the error card.
export function isMissingFilesOnlyFailure(evidence: PreviewIssueEvidence | null | undefined): boolean {
  if (!evidence || !evidence.confirmedBlank) return false;
  if (evidence.criticalEvents.length === 0) return false;
  return evidence.criticalEvents.every((event) =>
    FAILED_FILE_KINDS.has(String(event.kind || '').toLowerCase()),
  );
}

export function missingFilesFromEvidence(evidence: PreviewIssueEvidence | null | undefined): MissingFilesState | null {
  if (!evidence) return null;
  const urls = getMissingFileUrls(evidence);
  if (urls.length === 0) return null;
  return {
    urls,
    confirmedBlank: Boolean(evidence.confirmedBlank),
    missingFilesOnly: isMissingFilesOnlyFailure(evidence),
  };
}

// The request body for the re-fetch endpoint. Internal only: the URLs are
// never shown to the user.
export function buildMissingFilesRequestBody(state: MissingFilesState | null | undefined): { urls: string[] } | null {
  if (!state || state.urls.length === 0) return null;
  return { urls: [...new Set(state.urls)] };
}
