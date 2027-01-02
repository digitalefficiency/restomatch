import type { Page, Route } from '@playwright/test';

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
  let hadFonts = false;
  const look = () => {
    // Until its font is there a word is a few pixels narrower or wider: what stands beside it follows, and a sentence may
    // need one line more. That is no answer arriving, and no held answer comes before the font (see `hold`).
    const fonts = document.fonts.status === 'loaded';
    const settled = fonts && hadFonts;
    hadFonts = fonts;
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
        if (!was || !settled) continue;
        const by = Math.round(now.top - was.top);
        const aside = Math.round(now.left - was.left);
        // A pressed button is two pixels wider than before: its words are a little bolder.
        if (Math.abs(by) < 2 && Math.abs(aside) < 4) continue;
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
  /** From now on every answer the page asks for waits this long, and with `fails` it is an error. */
  hold(ms: number, answer?: { fails?: boolean }): void;
  /** Forgets what moved until now. */
  forget(): Promise<void>;
  /** What moved until now: how far down (or aside), how many parts, and the first of them. */
  soFar(): Promise<string[]>;
  /** The same, once every answer is there. */
  found(): Promise<string[]>;
}

/** The server's own error, once for every question of the batch. */
function refuse(route: Route) {
  const questions = new URL(route.request().url()).pathname.split(',');
  const error = { json: { message: 'e2e', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } };
  return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(questions.map(() => ({ error }))) });
}

/** To be called before the page opens. */
export async function watchMovement(page: Page): Promise<Movement> {
  let wait = 0;
  let fails = false;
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
    if (wait) {
      await new Promise((go) => setTimeout(go, wait));
      await page.evaluate(() => document.fonts.ready.then(() => null)).catch(() => {});
    }
    await (fails ? refuse(route) : route.continue()).catch(() => {});
  });
  await page.addInitScript(sampler);
  const soFar = async () => {
    const jumps = await page.evaluate(() => (window as unknown as { __watch: Watch }).__watch.jumps);
    return jumps
      .sort((a, b) => Math.abs(b.by) - Math.abs(a.by))
      .slice(0, 3)
      .map((j) => `${j.by > 0 ? '+' : ''}${j.by}px${j.aside ? ` aside ${j.aside}px` : ''}, ${j.count} parts from ${j.first}`);
  };
  return {
    hold(ms, answer) {
      wait = ms;
      fails = answer?.fails ?? false;
    },
    async forget() {
      await page.evaluate(() => (window as unknown as { __watch: Watch }).__watch.reset());
    },
    soFar,
    async found() {
      last = Date.now();
      // A second round of questions may follow the first answers (a price after the quantities), so the end is a quiet while.
      for (const end = Date.now() + 30_000; Date.now() < end; await page.waitForTimeout(50)) {
        if (open <= 0 && Date.now() - last > 800) break;
      }
      return soFar();
    },
  };
}
