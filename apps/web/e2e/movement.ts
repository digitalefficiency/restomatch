import type { Page } from '@playwright/test';

/**
 * What moves on a screen after it was drawn. A part that arrives late has its room from the first frame, so nothing a
 * person reads or is about to press is pushed away by it.
 */

interface Jump {
  by: number;
  aside: number;
  count: number;
  first: string;
}
interface Watch {
  jumps: Jump[];
  reset(): void;
}

/** Runs in the page before its own code: on every frame, where does each part of <main> stand? */
function sampler() {
  const parts =
    'h1,h2,h3,h4,p,button,a,input,select,textarea,table,thead,tr,li,label,dl,dt,dd,section,form,summary,legend,fieldset,[data-testid]';
  let stood = new WeakMap<Element, { top: number; left: number }>();
  const watch: Watch = {
    jumps: [],
    reset() {
      stood = new WeakMap();
      watch.jumps.length = 0;
    },
  };
  (window as unknown as { __watch: Watch }).__watch = watch;
  const name = (el: Element) => {
    const id = el.getAttribute('data-testid') ?? el.id;
    return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''} "${(el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
  };
  const look = () => {
    const main = document.querySelector('main');
    if (main) {
      const groups = new Map<string, Jump & { top: number }>();
      for (const el of main.querySelectorAll(parts)) {
        const box = el.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) {
          stood.delete(el);
          continue;
        }
        const now = { top: box.top + window.scrollY, left: box.left + window.scrollX };
        const was = stood.get(el);
        stood.set(el, now);
        if (!was) continue;
        const by = Math.round(now.top - was.top);
        const aside = Math.round(now.left - was.left);
        // A word is a few pixels wider once its font is there. A part that is pushed aside goes further.
        if (Math.abs(by) < 2 && Math.abs(aside) < 8) continue;
        const key = `${by} ${aside}`;
        const group = groups.get(key) ?? { by, aside, count: 0, first: '', top: Infinity };
        group.count += 1;
        if (was.top < group.top) Object.assign(group, { top: was.top, first: name(el) });
        groups.set(key, group);
      }
      for (const { by, aside, count, first } of groups.values()) watch.jumps.push({ by, aside, count, first });
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

export interface Movement {
  /** From now on every answer the page asks for waits this long. */
  hold(ms: number): void;
  /** Forgets what moved until now. */
  forget(): Promise<void>;
  /** Waits until every answer is there, and lists what moved: how far down (or aside), how many parts, and the first of them. */
  found(): Promise<string[]>;
}

/** To be called before the page opens. */
export async function watchMovement(page: Page): Promise<Movement> {
  let wait = 0;
  let open = 0;
  let last = Date.now();
  const asked = (url: string) => /\/api\/trpc\/|[?&]_rsc=/.test(url);
  const done = (url: string) => {
    if (!asked(url)) return;
    open -= 1;
    last = Date.now();
  };
  page.on('request', (r) => {
    if (asked(r.url())) open += 1;
  });
  page.on('requestfinished', (r) => done(r.url()));
  page.on('requestfailed', (r) => done(r.url()));
  await page.route('**/api/trpc/**', async (route) => {
    if (wait) await new Promise((go) => setTimeout(go, wait));
    await route.continue().catch(() => {});
  });
  await page.addInitScript(sampler);
  return {
    hold(ms) {
      wait = ms;
    },
    async forget() {
      await page.evaluate(() => (window as unknown as { __watch: Watch }).__watch.reset());
    },
    async found() {
      last = Date.now();
      // A second round of questions may follow the first answers (a price after the quantities), so the end is a quiet while.
      for (const end = Date.now() + 30_000; Date.now() < end; await page.waitForTimeout(50)) {
        if (open <= 0 && Date.now() - last > 800) break;
      }
      const jumps = await page.evaluate(() => (window as unknown as { __watch: Watch }).__watch.jumps);
      return jumps
        .sort((a, b) => Math.abs(b.by) - Math.abs(a.by))
        .slice(0, 3)
        .map((j) => `${j.by > 0 ? '+' : ''}${j.by}px${j.aside ? ` aside ${j.aside}px` : ''}, ${j.count} parts from ${j.first}`);
    },
  };
}
