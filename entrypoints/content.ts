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

function isFileViewed(header: Element): boolean {
  const btn = header.querySelector(
    'button[class*="MarkAsViewedButton-module"]'
  );
  return btn?.getAttribute('aria-pressed') === 'true';
}

function calculateTotals(): { viewedLines: number; totalLines: number } {
  const headers = document.querySelectorAll(
    '[class*="DiffFileHeader-module__diff-file-header"]'
  );
  let viewedLines = 0;
  let totalLines = 0;

  for (const header of headers) {
    const lines = parseFileLineCount(header);
    totalLines += lines;
    if (isFileViewed(header)) {
      viewedLines += lines;
    }
  }

  return { viewedLines, totalLines };
}

function createOrUpdateCounter(): void {
  const progressContainer = document.querySelector(
    '[class*="ViewedFileProgress-module__ProgressContainer"]'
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
            (node.matches('[class*="DiffFileHeader-module"]') ||
              node.querySelector('[class*="DiffFileHeader-module"]'))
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
    '[class*="ViewedFileProgress-module__ProgressContainer"]'
  );
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, timeoutMs);

    const observer = new MutationObserver(() => {
      const el = document.querySelector(
        '[class*="ViewedFileProgress-module__ProgressContainer"]'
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

  createOrUpdateCounter();
  currentObserver = setupObserver();
}

function main() {
  init();

  document.addEventListener('turbo:load', () => init());
  window.addEventListener('popstate', () => init());
}
