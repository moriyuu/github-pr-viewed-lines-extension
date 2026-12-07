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

function isFileViewed(header: Element): boolean | null {
  const btn = header.querySelector('button[aria-pressed]');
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
    }, 150);
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (
        mutation.type === 'attributes' &&
        mutation.attributeName === 'aria-pressed'
      ) {
        debouncedUpdate();
        return;
      }

      if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (
            node instanceof HTMLElement &&
            (node.matches('[class*="diff-file-header"]') ||
              node.querySelector('[class*="diff-file-header"]'))
          ) {
            debouncedUpdate();
            return;
          }
        }
      }
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-pressed'],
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
  createOrUpdateCounter();
  currentObserver = setupObserver();
}

function main() {
  init();

  document.addEventListener('turbo:load', () => init());
  window.addEventListener('popstate', () => init());
}
