import { buildPreviewIssueEvidence, type PreviewIssueEvidence } from './previewIssueSummary';
import {
  buildMissingFilesRequestBody,
  getMissingFileUrls,
  isMissingFilesOnlyFailure,
  MISSING_FILES_BLANK_MESSAGE,
  MISSING_FILES_BLANK_TITLE,
  MISSING_FILES_NOTE,
  MISSING_FILES_REFETCH_LABEL,
  MISSING_FILES_REFETCHING_LABEL,
  missingFilesFromEvidence,
} from './missingFilesNote';

function evidenceWith(events: Array<Partial<PreviewIssueEvidence['criticalEvents'][number]>>, extra: Partial<PreviewIssueEvidence> = {}): PreviewIssueEvidence {
  return {
    counts: { critical: events.length, warnings: 0 },
    confirmedBlank: false,
    page: null,
    criticalEvents: events as PreviewIssueEvidence['criticalEvents'],
    warningEvents: [],
    criticalReasons: [],
    warningReasons: [],
    renders: [],
    omittedCriticalEvents: 0,
    omittedWarningEvents: 0,
    ...extra,
  };
}

describe('missingFilesNote', () => {
  it('shows the note when critical files fail, with no filenames or counts in the copy', () => {
    const evidence = evidenceWith([
      { kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://preview.kloner.app/_preview/abc123/custom.css' },
      { kind: 'http_error', status: 404, resourceType: 'image', url: 'https://preview.kloner.app/_preview/abc123/logo.png' },
    ]);
    const state = missingFilesFromEvidence(evidence);
    expect(state).not.toBeNull();
    expect(state!.urls).toEqual([
      'https://preview.kloner.app/_preview/abc123/custom.css',
      'https://preview.kloner.app/_preview/abc123/logo.png',
    ]);
    // The user-facing copy names no file and gives no count.
    for (const copy of [MISSING_FILES_NOTE, MISSING_FILES_REFETCH_LABEL, MISSING_FILES_REFETCHING_LABEL, MISSING_FILES_BLANK_TITLE, MISSING_FILES_BLANK_MESSAGE]) {
      expect(copy).not.toMatch(/custom\.css|logo\.png|\.css|\.png/);
      expect(copy).not.toMatch(/\b\d+\b/);
    }
  });

  it('collects failed files from warning events too and dedupes them', () => {
    const evidence = evidenceWith(
      [{ kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://site.test/a.css' }],
      {
        warningEvents: [
          { kind: 'http_error', status: 404, resourceType: 'image', url: 'https://site.test/b.png' },
          { kind: 'http_error', status: 404, resourceType: 'image', url: 'https://site.test/b.png' },
          { kind: 'exception', url: 'https://site.test/app.js', message: 'boom' },
        ],
      },
    );
    expect(getMissingFileUrls(evidence)).toEqual(['https://site.test/a.css', 'https://site.test/b.png']);
  });

  it('is missing-files-only only when blank and every critical event is a failed file', () => {
    const onlyFiles = evidenceWith(
      [{ kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://site.test/a.css' }],
      { confirmedBlank: true },
    );
    expect(isMissingFilesOnlyFailure(onlyFiles)).toBe(true);

    const withException = evidenceWith(
      [
        { kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://site.test/a.css' },
        { kind: 'exception', message: 'ReferenceError: x is not defined' },
      ],
      { confirmedBlank: true },
    );
    expect(isMissingFilesOnlyFailure(withException)).toBe(false);

    const notBlank = evidenceWith(
      [{ kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://site.test/a.css' }],
      { confirmedBlank: false },
    );
    expect(isMissingFilesOnlyFailure(notBlank)).toBe(false);

    const noCritical = evidenceWith([], { confirmedBlank: true });
    expect(isMissingFilesOnlyFailure(noCritical)).toBe(false);
  });

  it('returns null when no files failed', () => {
    const evidence = evidenceWith([{ kind: 'exception', message: 'boom' }]);
    expect(missingFilesFromEvidence(evidence)).toBeNull();
    expect(missingFilesFromEvidence(null)).toBeNull();
    expect(buildMissingFilesRequestBody(null)).toBeNull();
  });

  it('builds the re-fetch request body from the failed URLs, deduped', () => {
    const state = missingFilesFromEvidence(
      evidenceWith([
        { kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://site.test/a.css' },
        { kind: 'http_error', status: 404, resourceType: 'stylesheet', url: 'https://site.test/a.css' },
      ]),
    );
    expect(buildMissingFilesRequestBody(state)).toEqual({ urls: ['https://site.test/a.css'] });
  });

  it('reads real runtime diagnostics end to end: stylesheet + image 404s on a blank page', () => {
    const runtime = {
      version: 1,
      confirmedBlank: true,
      firstUsefulMs: 1000,
      page: { blank: true, bodyVisible: false, visibleElementCount: 0, bodyTextLength: 0, readyState: 'complete' },
      renders: [{ elapsedMs: 1000, blank: true, bodyVisible: false, visibleElementCount: 0, bodyTextLength: 0 }],
      httpErrors: [
        { status: 404, method: 'GET', resourceType: 'stylesheet', url: 'https://preview.kloner.app/_preview/abc123/custom.css', elapsedMs: 1000 },
        { status: 404, method: 'GET', resourceType: 'image', url: 'https://preview.kloner.app/_preview/abc123/logo.png', elapsedMs: 1000 },
      ],
      pageErrors: [],
      consoleErrors: [],
    };
    const evidence = buildPreviewIssueEvidence(JSON.stringify(runtime));
    expect(evidence).not.toBeNull();
    const state = missingFilesFromEvidence(evidence);
    expect(state).not.toBeNull();
    expect(state!.urls).toEqual([
      'https://preview.kloner.app/_preview/abc123/custom.css',
      'https://preview.kloner.app/_preview/abc123/logo.png',
    ]);
    expect(state!.confirmedBlank).toBe(true);
    expect(state!.missingFilesOnly).toBe(true);
  });
});
