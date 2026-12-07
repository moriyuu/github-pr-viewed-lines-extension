export default defineContentScript({
  matches: [
    '*://github.com/*/pull/*/files',
    '*://github.com/*/pull/*/files/*',
    '*://github.com/*/pull/*/changes',
    '*://github.com/*/pull/*/changes/*',
  ],
  main() {
    main();
  },
});

function parseFileLineCount(header: Element): number {
  const srOnly = header.querySelector('span.sr-only');
  if (srOnly?.textContent) {
    const match = srOnly.textContent.match(
      /Lines changed: (\d+) additions? & (\d+) deletions?/
    );
    if (match) {
      return Number(match[1]) + Number(match[2]);
    }
  }

  let additions = 0;
  let deletions = 0;

  const successEl = header.querySelector('.fgColor-success');
  if (successEl?.textContent) {
    const m = successEl.textContent.match(/\+(\d+)/);
    if (m) additions = Number(m[1]);
  }

  const dangerEl = header.querySelector('.fgColor-danger');
  if (dangerEl?.textContent) {
    const m = dangerEl.textContent.match(/-(\d+)/);
    if (m) deletions = Number(m[1]);
  }

  return additions + deletions;
}

// The rich/source diff SegmentedControl in the same header also uses aria-pressed.
const VIEWED_BUTTON = 'button[aria-pressed]:not([class*="SegmentedControl"])';

function isFileViewed(header: Element): boolean | null {
  const btn = header.querySelector(VIEWED_BUTTON);
  if (!btn) return null;
  return btn.getAttribute('aria-pressed') === 'true';
}

type FileEntry = { lines: number; viewed: boolean };

// Keyed by pathDigest. GitHub renders file headers progressively, so the DOM
// alone never holds every file; the embedded page data does.
let files = new Map<string, FileEntry>();

type DiffSummary = {
  pathDigest: string;
  linesChanged: number;
  markedAsViewed: boolean;
};

function readEmbeddedFiles(): Map<string, FileEntry> {
  const result = new Map<string, FileEntry>();
  const script = document.querySelector(
    'script[data-target="react-app.embeddedData"]'
  );
  if (!script?.textContent) return result;

  let route: { pullRequestUrl?: string; diffSummaries?: DiffSummary[] } | undefined;
  try {
    route = JSON.parse(script.textContent)?.payload?.pullRequestsChangesRoute;
  } catch {
    return result;
  }
  if (!route?.pullRequestUrl || !route.diffSummaries) return result;

  // After client-side navigation the embedded data can belong to another PR.
  const prPath = new URL(route.pullRequestUrl).pathname;
  if (!location.pathname.startsWith(`${prPath}/`)) return result;

  for (const s of route.diffSummaries) {
    result.set(s.pathDigest, { lines: s.linesChanged, viewed: s.markedAsViewed });
  }
  return result;
}

function syncRenderedFiles(): void {
  for (const header of document.querySelectorAll('[class*="diff-file-header"]')) {
    const digest = header.closest('[id^="diff-"]')?.id.slice('diff-'.length);
    if (!digest) continue;

    const viewed = isFileViewed(header);
    const entry = files.get(digest);
    if (entry) {
      if (viewed !== null) entry.viewed = viewed;
    } else {
      files.set(digest, { lines: parseFileLineCount(header), viewed: viewed ?? false });
    }
  }
}

function calculateTotals(): { viewedLines: number; totalLines: number } {
  syncRenderedFiles();

  let viewedLines = 0;
  let totalLines = 0;
  for (const { lines, viewed } of files.values()) {
    totalLines += lines;
    if (viewed) viewedLines += lines;
  }

  return { viewedLines, totalLines };
}

function createOrUpdateCounter(): void {
  const progressContainer = document.querySelector(
    '[class*="ProgressContainer"]'
  );
  if (!progressContainer) return;

  const { viewedLines, totalLines } = calculateTotals();

  let wrapper = document.querySelector(
    '[data-pr-lines-ext]'
  ) as HTMLSpanElement | null;

  const circumference = 2 * Math.PI * 6;
  const ratio = totalLines > 0 ? viewedLines / totalLines : 0;
  const offset = circumference * (1 - ratio);

  if (!wrapper) {
    wrapper = document.createElement('span');
    wrapper.setAttribute('data-pr-lines-ext', 'true');
    wrapper.style.marginLeft = '8px';
    wrapper.style.display = 'inline-flex';
    wrapper.style.alignItems = 'center';
    wrapper.style.gap = '4px';
    wrapper.innerHTML = `<svg width="16" height="16" style="transform: rotate(-90deg)"><circle cx="50%" cy="50%" r="6" stroke="var(--borderColor-default, var(--color-border-default))" stroke-width="2" fill="transparent"></circle><circle cx="50%" cy="50%" r="6" stroke="var(--fgColor-done, var(--color-done-fg))" stroke-width="2" fill="transparent" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" stroke-linecap="round" style="transition: stroke-dashoffset 0.35s"></circle></svg><span style="font-size: 12px; color: var(--fgColor-muted); font-weight: 400;"><span data-pr-lines-viewed style="color: var(--fgColor-default); font-weight: 500;"></span> / <span data-pr-lines-total style="color: var(--fgColor-default); font-weight: 500;"></span> lines viewed</span>`;
    progressContainer.parentElement?.insertBefore(
      wrapper,
      progressContainer.nextSibling
    );
  }

  const progressCircle = wrapper.querySelector('circle:last-child') as SVGCircleElement;
  progressCircle.setAttribute('stroke-dashoffset', String(offset));

  const viewedSpan = wrapper.querySelector('[data-pr-lines-viewed]') as HTMLSpanElement;
  viewedSpan.textContent = viewedLines.toLocaleString();

  const totalSpan = wrapper.querySelector('[data-pr-lines-total]') as HTMLSpanElement;
  totalSpan.textContent = totalLines.toLocaleString();
}

function setupObserver(): MutationObserver {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const debouncedUpdate = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      createOrUpdateCounter();
      paintSelection();
    }, 150);
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (
        mutation.type === 'attributes' &&
        mutation.attributeName === 'data-targeted'
      ) {
        const el = mutation.target as Element;
        if (el.getAttribute('data-targeted') === 'true') select(digestOf(el));
        continue;
      }

      if (
        mutation.type === 'attributes' &&
        mutation.attributeName === 'aria-pressed'
      ) {
        debouncedUpdate();
        continue;
      }

      if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (
            node instanceof HTMLElement &&
            (node.matches('[class*="diff-file-header"]') ||
              node.querySelector('[class*="diff-file-header"]'))
          ) {
            debouncedUpdate();
            break;
          }
        }
      }
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-pressed', 'data-targeted'],
  });

  return observer;
}

function isOnPRFilesPage(): boolean {
  return /\/pull\/\d+\/(files|changes)/.test(location.pathname);
}

function waitForProgressContainer(timeoutMs = 10000): Promise<Element | null> {
  const existing = document.querySelector(
    '[class*="ProgressContainer"]'
  );
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, timeoutMs);

    const observer = new MutationObserver(() => {
      const el = document.querySelector(
        '[class*="ProgressContainer"]'
      );
      if (el) {
        clearTimeout(timeout);
        observer.disconnect();
        resolve(el);
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  });
}

let currentObserver: MutationObserver | null = null;

async function init() {
  if (currentObserver) {
    currentObserver.disconnect();
    currentObserver = null;
  }

  if (!isOnPRFilesPage()) return;

  const container = await waitForProgressContainer();
  if (!container) return;

  files = readEmbeddedFiles();
  const targeted = document.querySelector('[data-targeted="true"]');
  select(targeted ? digestOf(targeted) : null);
  createOrUpdateCounter();
  currentObserver = setupObserver();
}

function isEditable(el: EventTarget | null): boolean {
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable || el.closest('input, textarea, select') !== null)
  );
}

// Each file's diff is wrapped in a [data-targeted] element with id `diff-<pathDigest>`.
const FILE_CONTAINER = '[data-targeted]';
const SELECTED_ATTR = 'data-pr-lines-selected';

let selectedDigest: string | null = null;

function digestOf(fileContainer: Element): string {
  return fileContainer.id.slice('diff-'.length);
}

function fileContainer(digest: string): Element | null {
  return document.getElementById(`diff-${digest}`);
}

function paintSelection(): void {
  for (const el of document.querySelectorAll(`[${SELECTED_ATTR}]`)) {
    if (digestOf(el) !== selectedDigest) el.removeAttribute(SELECTED_ATTR);
  }
  if (selectedDigest) fileContainer(selectedDigest)?.setAttribute(SELECTED_ATTR, '');
}

function select(digest: string | null): void {
  selectedDigest = digest;
  paintSelection();
}

function handleFileClick(e: MouseEvent): void {
  if (!(e.target instanceof Element)) return;
  const container = e.target.closest(FILE_CONTAINER);
  if (container) select(digestOf(container));
}

function nextUnviewedFile(digest: string): string | null {
  syncRenderedFiles();
  const order = [...files.keys()];
  const i = order.indexOf(digest);
  const candidates = i < 0 ? order : [...order.slice(i + 1), ...order.slice(0, i)];
  return candidates.find((d) => !files.get(d)?.viewed) ?? null;
}

function handleViewedShortcut(e: KeyboardEvent): void {
  if (e.key !== 'v' || e.repeat || e.isComposing) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (isEditable(e.target) || !isOnPRFilesPage() || !selectedDigest) return;

  const digest = selectedDigest;
  const btn = fileContainer(digest)?.querySelector<HTMLButtonElement>(
    `[class*="diff-file-header"] ${VIEWED_BUTTON}`
  );
  if (!btn) return;

  // Captured on window so the file tree's type-ahead never sees the key.
  e.preventDefault();
  e.stopPropagation();

  const markingViewed = btn.getAttribute('aria-pressed') !== 'true';
  btn.click();
  if (!markingViewed) return;

  const next = nextUnviewedFile(digest);
  select(next);
  // Same navigation as a file tree click, so files not rendered yet are reached too.
  if (next) location.hash = `diff-${next}`;
}

function injectSelectionStyle(): void {
  const style = document.createElement('style');
  style.textContent = `[${SELECTED_ATTR}] { outline: 2px solid var(--fgColor-accent, #0969da); outline-offset: 2px; border-radius: 6px; }`;
  document.head.append(style);
}

function main() {
  injectSelectionStyle();
  init();

  document.addEventListener('turbo:load', () => init());
  window.addEventListener('popstate', () => init());
  document.addEventListener('click', handleFileClick, { capture: true });
  window.addEventListener('keydown', handleViewedShortcut, { capture: true });
}
