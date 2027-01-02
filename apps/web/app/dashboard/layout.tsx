import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { originalProps } from '@/lib/i18n/original';
import { auth, signOut } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { ToastProvider } from '@/lib/components';
import { getAppLocale, getT } from '@/lib/i18n/server';
import { PersistingLanguagePicker } from '@/lib/i18n/PersistingLanguagePicker';
import { LocaleSwitcher } from '@/lib/i18n/LocaleSwitcher';
import { nav } from '@/lib/i18n/messages/nav';
import { navShell } from '@/lib/i18n/messages/nav/shell';
import { isPlatformAdmin } from '@/lib/admin';
import { labelForRole } from '@/lib/roles';
import { NavProvider } from '@/lib/nav/NavProvider';
import { RouteTitle } from '@/lib/nav/RouteTitle';
import { RouteFocus } from '@/lib/nav/useRouteFocus';
import type { NavViewer } from '@/lib/nav';
import { RAIL_COOKIE } from '@/lib/nav/prefs';
import { PrefsRoot, readDeviceHints } from '@/lib/prefs/server';
import { shellAttrs } from '@/lib/prefs/schema';
import { LocaleSync } from './locale-sync';
import { BranchSwitcher } from './branch-switcher';
import { getWave1Access } from './contracts/access';
import { BottomBar, MoreSheet, ShellFrame, Sidebar, TopBar } from './nav';
import { WorkerStatusBanner, readWorkerStatus } from './worker-status';
import { TrpcProvider } from '@/lib/trpc/client';
import { Bell, NavBadgesProvider } from '@/lib/components/notifications';
import { enabledFeatures } from '@/lib/ingest/features';
import { PwaSessionGuard } from '@/lib/pwa/PwaSessionGuard';

/**
 * Chrome variables, published by the shell for sticky bars, toasts and
 * `scroll-padding` (the bottom bar sets `data-rm-bar="off"` on <html> on field
 * routes and while the on-screen keyboard is open).
 */
const CHROME_VARS =
  ':root{--rm-header-h:56px;--rm-bottomnav-h:calc(64px + env(safe-area-inset-bottom))}' +
  ':root[data-rm-bar=off]{--rm-bottomnav-h:0px}' +
  '@media (min-width:1024px){:root{--rm-bottomnav-h:0px}}';

/**
 * Dashboard app shell (DS3-02 · docs/ux/sidebar/SPEC.md, owner-approved 31.10.2026), driven by the
 * nav registry (lib/nav).
 * - Desktop (≥ 1024): the side menu `<aside aria-label="תפריט צד">` on the inline-start edge — the
 *   branch switcher, Ctrl K, the groups, help, the account menu and the collapse toggle — 248 px or a
 *   64 px rail (cookie `rm_nav_rail`, read here, so the server renders the final width); 1024–1279 is
 *   a rail whose panel opens over the page. Chef and receiver get a flat labelled rail. The 56 px top
 *   bar holds the crumbs, the favourite star, the page's slots and the bell. Fluid content to 1,600 px.
 * - Phone: a 56 px top bar (branch · search · bell), the role's bottom bar and the "עוד" sheet.
 * Tab order = DOM order: skip link → side menu → top bar → main. Logical properties throughout.
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user?.id) {
    redirect('/login');
  }
  const userId = session.user.id;
  const sessionRole = (session.user as { role?: string | null }).role ?? null;
  // The heartbeat read runs beside stages 1 and 2, so it adds no sequential stage
  // (perf-states-02). It is capped at HEARTBEAT_READ_DEADLINE_MS, and the banner
  // paints with the shell instead of streaming in above the page.
  const workerStatus = readWorkerStatus();

  const caller = await createServerCaller();
  // Stage 1: the membership check, plus everything that needs no membership.
  // Member-only procedures (recovery.flags…) throw for a user without one, so
  // they wait until the /onboarding redirect below has had its chance.
  const [memberships, t, ts, locale, platformAdmin, cookieStore, headerStore, deviceHints] = await Promise.all([
    caller.onboarding.myMemberships(),
    getT(nav),
    getT(navShell),
    getAppLocale(),
    isPlatformAdmin(userId).catch(() => false),
    cookies(),
    headers(),
    readDeviceHints(),
  ]);

  if (memberships.length === 0) {
    redirect('/onboarding');
  }

  // Stage 2: one parallel batch for every member-scoped read (perf-states-02).
  const [flags, enabled, receiverLangsOn, recipesFlag, inventoryFlag, askEnabled, wave1Access, chainBranches] =
    await Promise.all([
      caller.recovery.flags(),
      enabledFeatures(session.user.restaurantId),
      // Receiver languages (S14): the six-language picker replaces עב/EN when on.
      caller.receiverLangs
        .status()
        .then((r) => r.enabled)
        .catch(() => false),
      // Wave-1 flag (MASTER-PLAN §1.3): a disabled feature's nav link is invisible.
      caller.recipes.enabled().catch(() => ({ enabled: false })),
      caller.inventory.enabled().catch(() => ({ enabled: false })),
      // AI assistant (S14): owner/manager + flag on → nav item (role re-checked below).
      sessionRole === 'owner' || sessionRole === 'manager'
        ? caller.ask
            .status()
            .then((r) => r.enabled)
            .catch(() => false)
        : Promise.resolve(false),
      // Wave-1 contracts / price alerts: flag on + finance role, plus the open-alert count; fails silent.
      getWave1Access(),
      // Chain (S8): asked only for owners; the chain router re-checks in the DB.
      sessionRole === 'owner' ? caller.chain.branches().catch(() => null) : Promise.resolve(null),
    ]);

  const active =
    memberships.find((m) => m.restaurantId === session.user.restaurantId) ?? memberships[0]!;
  // Rare: no active restaurant on the session yet — read the flags of the one we fall back to.
  const activeFeatures =
    active.restaurantId === session.user.restaurantId ? enabled : await enabledFeatures(active.restaurantId);
  const askOn = (active.role === 'owner' || active.role === 'manager') && askEnabled;
  // Wave-1 flags that hide nav items when off (MASTER-PLAN §1.3). `aiAssistant`
  // comes only from the S14 role-aware check above.
  const features = [
    ...new Set<string>([
      ...activeFeatures.filter((f) => f !== 'aiAssistant'),
      ...Object.entries(flags)
        .filter(([, on]) => on)
        .map(([key]) => key),
      ...(askOn ? ['aiAssistant'] : []),
      ...(recipesFlag.enabled ? ['recipes'] : []),
      ...(inventoryFlag.enabled ? ['inventoryCount'] : []),
    ]),
  ].filter((f) => {
    // contracts / priceAlerts follow the role-aware wave-1 access check.
    if (f === 'contracts') return wave1Access.contracts;
    if (f === 'priceAlerts') return wave1Access.priceAlerts;
    return true;
  });
  const roleLabel = labelForRole(active.role, locale);
  const email = session.user.email ?? '';
  const userName = (session.user as { name?: string | null }).name?.trim() || email;
  // Branches (S8): the switcher lists every membership; the chain group is for
  // owners who run more than one branch (same rule as the chain router: owner
  // branches on the ACTIVE billing account).
  const ownedCount = memberships.filter((m) => m.role === 'owner').length;
  const showChain =
    active.role === 'owner' &&
    ownedCount > 1 &&
    Boolean(chainBranches?.chainEnabled && chainBranches.branches.length > 1);
  // Stable order in the switcher (the membership query has none): by name, so
  // "כפר הזיתים" comes before "כפר הזיתים — חיפה".
  const switcherBranches = memberships
    .map((m) => ({ restaurantId: m.restaurantId, restaurantName: m.restaurantName, role: m.role }))
    .sort((a, b) => a.restaurantName.localeCompare(b.restaurantName, 'he') || a.restaurantId.localeCompare(b.restaurantId));
  const multiBranch = memberships.length > 1;
  // "בעלים · 3 סניפים" under the restaurant name in the side menu's head (sidebar spec §1.1).
  const subline = multiBranch ? `${roleLabel} · ${ts('switcher.count', { count: memberships.length })}` : roleLabel;

  const viewer: NavViewer = { role: active.role, features, showChain };
  const rail = cookieStore.get(RAIL_COOKIE)?.value === '1';
  // DS3 "Personal preferences: one contract": #rm-app carries data-density ("compact" or none) and data-text
  // ("large" or none) from the first HTML, read from rm_density / rm_text; an absent cookie gives the role's
  // default (the bookkeeper starts compact) and a phone the regular density (DS3-06 lib/prefs/README.md).
  const display = shellAttrs(headerStore.get('cookie'), active.role, deviceHints);

  async function logout() {
    'use server';
    await signOut({ redirectTo: '/' });
  }

  // Two placements (top bar, "עוד" sheet); the class also keys the picker's menu id.
  const languageFor = (placement?: string) =>
    receiverLangsOn ? <PersistingLanguagePicker className={placement} /> : <LocaleSwitcher className={placement} />;

  return (
    <TrpcProvider identity={{ id: userId, email, restaurantId: session.user.restaurantId ?? null }}>
      <ToastProvider>
        <NavProvider value={{ ...viewer, branch: multiBranch ? active.restaurantName : null }}>
          <NavBadgesProvider>
            <style>{CHROME_VARS}</style>
            <a
              href="#main-content"
              data-rm-skip-link=""
              className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-skip-link focus:rounded-control focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-on-primary focus:shadow-e2"
            >
              {t('skipToContent')}
            </a>
            <RouteTitle />
            <RouteFocus />
            {/* DS3-06's display preferences (density, text size, single-key shortcuts): one store for the shell,
                the settings screen and the tables, applied from the first HTML. */}
            <PrefsRoot role={active.role}>
              <ShellFrame
                initialRail={rail}
                density={display.density}
                textSize={display.text}
                viewer={viewer}
                // Keyed: an element handed to a client component as a prop and placed among its children
                // otherwise reaches the browser flagged for a missing key (React's "unique key" warning in dev).
                sidebar={
                  <Sidebar
                    key="sidebar"
                    viewer={viewer}
                    restaurantName={active.restaurantName}
                    roleLabel={roleLabel}
                    subline={subline}
                    userName={userName}
                    email={email}
                    isPlatformAdmin={platformAdmin}
                    receiverLangs={receiverLangsOn}
                    logout={logout}
                    switcher={
                      multiBranch ? (
                        <BranchSwitcher variant="head" branches={switcherBranches} activeId={active.restaurantId} subline={subline} />
                      ) : undefined
                    }
                  />
                }
                overlays={
                  <MoreSheet
                    key="more-sheet"
                    viewer={viewer}
                    email={email}
                    isPlatformAdmin={platformAdmin}
                    // 44 px targets in the sheet (the picker's class lands on its wrapper, the toggle's on itself).
                    language={languageFor('rm-lang-sheet min-h-11 [&>button]:min-h-11')}
                    logout={logout}
                    branchList={
                      multiBranch ? (
                        <BranchSwitcher variant="list" branches={switcherBranches} activeId={active.restaurantId} />
                      ) : undefined
                    }
                  />
                }
              >
                <TopBar
                  viewer={viewer}
                  phoneBranch={
                    multiBranch ? (
                      // The chip names the branch; the role is in its list and in the "עוד" sheet.
                      <BranchSwitcher branches={switcherBranches} activeId={active.restaurantId} className="min-w-0" />
                    ) : (
                      <div className="min-w-0">
                        <p className="truncate text-base font-bold text-ink">
                          {/* Tenant data (usually Hebrew) inside a possibly-English UI: mark the
                              language and isolate its direction without changing alignment. */}
                          <span {...originalProps(active.restaurantName)}>{active.restaurantName}</span>
                        </p>
                        <p className="truncate text-xs text-subtle">{roleLabel}</p>
                      </div>
                    )
                  }
                  // The bell (W2-08): the same task spine as the home and the badges.
                  bell={<Bell activity={active.role === 'owner' || active.role === 'manager' || active.role === 'bookkeeper'} />}
                  // Phone: language lives in "עוד", except for the receiver with receiver languages on —
                  // that phone is often shared, so it stays one tap away. Desktop: the account menu.
                  phoneLanguage={receiverLangsOn && active.role === 'receiver' ? languageFor() : undefined}
                />
                <main
                  id="main-content"
                  tabIndex={-1}
                  className="pb-[calc(var(--rm-bottomnav-h)+var(--consent-h,0px)+1.5rem)] focus:outline-none lg:pb-[calc(var(--consent-h,0px)+2rem)] print:pb-0"
                >
                  {/* rm-text-zoom: large text enlarges the content beside the menu (DS3-00, data-text on #rm-app);
                      not <main> or the column, whose padding-start holds the fixed menu, and not the top bar. */}
                  <div className="rm-text-zoom mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8 print:pb-0">
                    {/* Awaited here, not left for React to wait on inside this <div>: an answer that came at the
                        wrong instant made React throw the server's page away ("Hydration failed") and draw it again. */}
                    {await WorkerStatusBanner({ status: workerStatus })}
                    <LocaleSync />
                    {/* Always mounted: it only touches an EXISTING receiver queue, so a sign-out from a branch
                        without receiverPwa still wipes photos queued on another branch. */}
                    <PwaSessionGuard userId={userId} restaurantId={active.restaurantId} role={active.role} sessionExpires={session.loginEndsAt ?? null} loginKey={session.loginKey ?? null} appPwa={features.includes('receiverPwa')} />
                    {children}
                  </div>
                </main>
                <BottomBar viewer={viewer} />
              </ShellFrame>
            </PrefsRoot>
          </NavBadgesProvider>
        </NavProvider>
      </ToastProvider>
    </TrpcProvider>
  );
}
