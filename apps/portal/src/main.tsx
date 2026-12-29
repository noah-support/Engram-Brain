import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Navigate,
  Outlet,
  RouterProvider,
  useLocation,
} from '@tanstack/react-router';
import { Boxes, LayoutDashboard, Library, Lightbulb, Plug, Users } from 'lucide-react';
import { createContext, StrictMode, useContext, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, type Data, get, t } from './api.ts';
import { Account } from './pages/account.tsx';
import { Dashboard } from './pages/dashboard.tsx';
import { Explore } from './pages/explore.tsx';
import { Entity, Facts } from './pages/facts.tsx';
import { People } from './pages/people.tsx';
import { Schema } from './pages/schema.tsx';
import { Sources } from './pages/sources.tsx';
import { greeted, Setup, SignIn, Status, Welcome } from './pages/start.tsx';
import { Types } from './pages/types.tsx';
import './styles.css';
import { Avatar, Problem, Toasts, useSend } from './ui.tsx';

const Me = createContext<Data>(null);
export const useMe = () => useContext(Me);
export const Logo = ({ size = 27 }: { size?: number }) => (
  <svg
    viewBox="0 0 32 32"
    width={size}
    height={size}
    aria-hidden
    fill="none"
    stroke="var(--foreground)"
    strokeWidth="3.2"
    strokeMiterlimit="8"
  >
    <path d="M4.5 27V7L16 20 27.5 7V27" />
    <circle cx="16" cy="7.6" r="2.9" fill="var(--primary)" stroke="none" />
  </svg>
);

function Shell() {
  const at = useLocation({ select: (l) => l.pathname });
  const me = useQuery({ ...get('/me'), retry: false, staleTime: 15_000, refetchInterval: 30_000 });
  const setup = useQuery({
    ...get('/setup'),
    enabled: me.error instanceof ApiError && me.error.status === 401,
  });
  useEffect(() => {
    const look = me.data?.preferences?.look;
    if (look && look !== localStorage.getItem('look')) setLook(look);
  }, [me.data]);
  // Once every step is done, they never come back, also when a new region has no owner yet.
  const steps = me.data?.steps;
  const finished =
    me.data?.super && !me.data.preferences.welcomed && steps.admin && steps.region && steps.owner;
  const { mutate: finish } = useSend();
  useEffect(() => {
    if (finished) finish({ method: 'PATCH', path: '/me/preferences', body: { welcomed: true } });
  }, [finished, finish]);
  if (me.error instanceof ApiError && me.error.status === 401) {
    if (!setup.data) return null;
    return (
      <Navigate
        to={setup.data.needsAdmin ? '/setup' : '/sign-in'}
        search={setup.data.needsAdmin ? {} : { back: location.pathname }}
      />
    );
  }
  if (me.error)
    return (
      <div className="p-10">
        <Problem error={me.error} again={() => me.refetch()} />
      </div>
    );
  if (!me.data) return null;
  // The super admin starts with the first steps, until they are done or put off.
  if (me.data.super && !me.data.preferences.welcomed && !finished && !greeted.yet && at === '/explore')
    return <Navigate to="/welcome" />;
  const admin: string[] = me.data.admin;
  const leads = admin.length > 0 || me.data.owns.length > 0;
  const links = [
    { to: '/explore', text: t('Explore'), Icon: Library, show: true, n: 0 },
    { to: '/facts', text: t('Facts'), Icon: Lightbulb, show: true, n: 0 },
    { to: '/types', text: t('Types'), Icon: Boxes, show: true, n: 0 },
    { to: '/dashboard', text: t('Dashboard'), Icon: LayoutDashboard, show: leads, n: 0 },
    { to: '/sources', text: t('Sources'), Icon: Plug, show: admin.includes('connection_admin'), n: 0 },
    { to: '/people', text: t('People and access'), Icon: Users, show: true, n: me.data.to_decide },
  ] as const;
  const item =
    'relative flex items-center gap-3 rounded-lg px-3 font-medium text-muted transition-colors hover:bg-hover hover:text-foreground aria-[current=page]:bg-soft aria-[current=page]:text-foreground aria-[current=page]:[&_svg]:text-primary md:caps max-md:flex-1 max-md:flex-col max-md:justify-center max-md:gap-0.5 max-md:px-0 max-md:text-[11px] h-[42px] max-md:h-13';
  return (
    <Me.Provider value={me.data}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-card focus:p-3">
        {t('Go to the content')}
      </a>
      <div className="grid h-full max-md:grid-rows-[minmax(0,1fr)_auto] md:grid-cols-[224px_minmax(0,1fr)]">
        <nav
          aria-label={t('Main')}
          className="flex gap-0.5 border-border bg-background max-md:order-2 max-md:border-t max-md:p-1 md:flex-col md:border-r md:px-3 md:py-4"
        >
          <Link
            to="/explore"
            className="mb-4 flex items-center gap-3 px-2.5 py-1 font-tech text-lg font-semibold tracking-[.16em] uppercase max-md:hidden"
          >
            <Logo />
            Mineness
          </Link>
          {links
            .filter((l) => l.show)
            .map(({ to, text, Icon, n }) => (
              <Link key={to} to={to} className={item}>
                <span className="relative">
                  <Icon size={19} aria-hidden />
                  {n > 0 && <Count n={n} label={t('{n} to decide', { n })} on />}
                </span>
                <span className="max-w-full truncate">{text}</span>
              </Link>
            ))}
          <Link
            to="/account"
            className={`${item} md:mt-auto md:h-14 md:font-sans md:text-[15px] md:tracking-normal md:normal-case`}
          >
            <Avatar name={me.data.name} size={30} />
            <span className="max-w-full truncate max-md:hidden">{me.data.name}</span>
            <span className="md:hidden">{t('You')}</span>
            {me.data.unread > 0 && <Count n={me.data.unread} label={t('{n} new', { n: me.data.unread })} />}
          </Link>
        </nav>
        <main id="main" tabIndex={-1} className="overflow-y-auto outline-none">
          {me.data.test_sign_in && (
            <p className="border-b bg-soft px-5 py-2 text-center text-sm">
              {t('This is a test installation. Use invented data only.')}
            </p>
          )}
          <Outlet />
        </main>
      </div>
    </Me.Provider>
  );
}

const Count = ({ n, label, on = false }: { n: number; label: string; on?: boolean }) => (
  <span
    className={`grid h-[18px] min-w-[18px] place-items-center rounded-sm bg-primary px-1 text-[11px] text-on-primary ${on ? 'absolute -top-2 -right-2.5' : 'max-md:absolute max-md:top-0.5 max-md:right-0.5 md:ml-auto'}`}
  >
    <span aria-hidden>{n > 99 ? '99+' : n}</span>
    <span className="sr-only">{label}</span>
  </span>
);

export function setLook(look: string) {
  localStorage.setItem('look', look);
  const dark = look === 'dark' || (look === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

const root = createRootRoute({
  component: () => (
    <Toasts>
      <Outlet />
    </Toasts>
  ),
  notFoundComponent: () => (
    <div className="p-10">
      <h1>{t('This page does not exist')}</h1>
      <Link to="/explore" className="mt-4 inline-block text-primary underline">
        {t('Go to Explore')}
      </Link>
    </div>
  ),
});
const shell = createRoute({ getParentRoute: () => root, id: 'shell', component: Shell });
const inside = [
  createRoute({ getParentRoute: () => shell, path: '/', component: () => <Navigate to="/explore" /> }),
  createRoute({ getParentRoute: () => shell, path: '/welcome', component: Welcome }),
  createRoute({
    getParentRoute: () => shell,
    path: '/explore',
    component: Explore,
    validateSearch: (s: Data) => ({ region: s.region as string | undefined }),
  }),
  createRoute({ getParentRoute: () => shell, path: '/schemas/$id', component: Schema }),
  createRoute({
    getParentRoute: () => shell,
    path: '/facts',
    component: Facts,
    validateSearch: (s: Data) => ({ q: s.q as string | undefined }),
  }),
  createRoute({ getParentRoute: () => shell, path: '/about/$id', component: Entity }),
  createRoute({ getParentRoute: () => shell, path: '/types', component: Types }),
  createRoute({ getParentRoute: () => shell, path: '/sources', component: Sources }),
  createRoute({
    getParentRoute: () => shell,
    path: '/people',
    component: People,
    validateSearch: (s: Data) => ({ tab: s.tab as string | undefined }),
  }),
  createRoute({ getParentRoute: () => shell, path: '/dashboard', component: Dashboard }),
  createRoute({ getParentRoute: () => shell, path: '/account', component: Account }),
];
const outside = [
  createRoute({ getParentRoute: () => root, path: '/setup', component: Setup }),
  createRoute({
    getParentRoute: () => root,
    path: '/sign-in',
    component: SignIn,
    validateSearch: (s: Data) => ({
      problem: s.problem as string | undefined,
      back: s.back as string | undefined,
    }),
  }),
  createRoute({ getParentRoute: () => root, path: '/status', component: Status }),
];
const router = createRouter({ routeTree: root.addChildren([shell.addChildren(inside), ...outside]) });
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5000,
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
    },
  },
});
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
