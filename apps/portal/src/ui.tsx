import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, LoaderCircle, Search, X } from 'lucide-react';
import { AlertDialog, Dialog } from 'radix-ui';
import {
  type ButtonHTMLAttributes,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useState,
} from 'react';
import { ApiError, api, type Data, get, t } from './api.ts';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

export function Button({
  look = 'plain',
  busy,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { look?: 'main' | 'plain' | 'bare' | 'bad'; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={cx(
        'inline-flex h-10 shrink-0 items-center justify-center gap-2 caps rounded-lg border px-4 font-medium whitespace-nowrap transition active:scale-[.98] disabled:opacity-55',
        look === 'main' &&
          'border-foreground bg-foreground text-background hover:border-primary hover:bg-primary hover:text-on-primary',
        look === 'plain' && 'border-field hover:bg-hover',
        look === 'bare' && 'border-transparent hover:bg-hover',
        look === 'bad' && 'border-field text-bad hover:bg-hover',
        className,
      )}
    >
      {busy && <LoaderCircle size={16} className="animate-spin" />}
      {children}
    </button>
  );
}

const box = 'w-full rounded-lg border border-field bg-card px-3 placeholder:text-muted';
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {hint && <p className="text-sm text-muted">{hint}</p>}
      {children(id)}
    </div>
  );
}
type InputProps = {
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  long?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  autoComplete?: string;
};
export const Input = ({ label, hint, value, onChange, long, type = 'text', ...rest }: InputProps) => (
  <Field label={label} hint={hint}>
    {(id) =>
      long ? (
        <textarea
          id={id}
          rows={3}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cx(box, 'py-2')}
          {...rest}
        />
      ) : (
        <input
          id={id}
          type={type}
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cx(box, 'h-10')}
          {...rest}
        />
      )
    }
  </Field>
);
export const Select = ({
  label,
  hint,
  value,
  onChange,
  options,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) => (
  <Field label={label} hint={hint}>
    {(id) => (
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={cx(box, 'h-10')}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    )}
  </Field>
);
export const Check = ({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) => (
  <label className={cx('flex gap-3', !disabled && 'cursor-pointer')}>
    <input
      type="checkbox"
      checked={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-1 size-4 accent-primary"
    />
    <span>
      <span className="font-medium">{label}</span>
      {hint && <span className="block text-sm text-muted">{hint}</span>}
    </span>
  </label>
);
export const SearchBox = ({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
}) => (
  <div className="relative">
    <Search size={17} className="pointer-events-none absolute top-3 left-3 text-muted" />
    <input
      type="search"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cx(box, 'h-10 pl-10')}
    />
  </div>
);

export const Page = ({
  title,
  intro,
  actions,
  children,
}: {
  title: string;
  intro?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) => {
  useEffect(() => {
    document.title = `${title} · Mineness`;
  }, [title]);
  return (
    <div className="mx-auto max-w-5xl px-4 pt-7 pb-20 md:px-9">
      <header className="mb-7 flex flex-wrap items-start gap-4">
        <div className="min-w-60 flex-1">
          <h1>{title}</h1>
          {intro && <p className="mt-1.5 max-w-[62ch] text-muted">{intro}</p>}
        </div>
        {actions}
      </header>
      {children}
    </div>
  );
};
export const Section = ({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <section className="mb-10">
    <div className="mb-2 flex min-h-10 items-center gap-3">
      <h2 className="flex-1">{title}</h2>
      {action}
    </div>
    {children}
  </section>
);
export const Rows = ({ children }: { children: ReactNode }) => (
  <ul className="divide-y divide-border border-y">{children}</ul>
);
export const Row = ({
  icon,
  title,
  sub,
  children,
  onClick,
}: {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
}) => {
  const text = (
    <>
      <span className="block truncate font-medium">{title}</span>
      {sub && <span className="block text-sm text-muted">{sub}</span>}
    </>
  );
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      {icon}
      {onClick ? (
        <button type="button" onClick={onClick} className="min-w-44 flex-1 text-left hover:text-primary">
          {text}
        </button>
      ) : (
        <div className="min-w-44 flex-1">{text}</div>
      )}
      {children}
    </li>
  );
};
export const Chip = ({
  tone = 'muted',
  children,
}: {
  tone?: 'good' | 'warn' | 'bad' | 'muted';
  children: ReactNode;
}) => (
  <span
    className={cx(
      'inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap',
      { good: 'text-good', warn: 'text-warn', bad: 'text-bad', muted: 'text-muted' }[tone],
    )}
  >
    {children}
  </span>
);
export const Avatar = ({ name, size = 34 }: { name: string; size?: number }) => (
  <span
    aria-hidden
    className="grid shrink-0 place-items-center rounded-full border border-foreground font-tech text-xs font-semibold"
    style={{ width: size, height: size }}
  >
    {name
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join('')}
  </span>
);
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="border-y py-10">
    <p className="font-medium">{title}</p>
    {children && <div className="mt-1 max-w-[60ch] text-muted">{children}</div>}
  </div>
);
export const Tabs = ({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) => (
  <div className="mb-6 flex gap-6 overflow-x-auto border-b">
    {options.map(([v, text]) => (
      <button
        key={v}
        type="button"
        aria-current={v === value ? 'true' : undefined}
        onClick={() => onChange(v)}
        className={cx(
          'caps -mb-px border-b-2 py-2.5 font-medium whitespace-nowrap',
          v === value
            ? 'border-primary text-foreground'
            : 'border-transparent text-muted hover:text-foreground',
        )}
      >
        {text}
      </button>
    ))}
  </div>
);

/** Shows the waiting, the problem or the result of a request. */
export function Load({ path, children }: { path: string; children: (data: Data) => ReactNode }) {
  const q = useQuery(get(path));
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error) return <Problem error={q.error} again={() => q.refetch()} />;
  return (
    <div className="grid gap-3 py-3" role="status" aria-label={t('Loading')}>
      {[80, 60, 70].map((w) => (
        <div key={w} className="h-5 animate-pulse rounded bg-hover" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}
export function Problem({ error, again }: { error: Error; again?: () => void }) {
  if (error instanceof ApiError && error.strong) {
    return (
      <div className="border-y py-8">
        <p className="font-medium">{t('Sign in again for this part')}</p>
        <p className="mt-1 mb-4 max-w-[60ch] text-muted">
          {t('Admin pages need a fresh sign-in with your company account. It lasts 30 minutes.')}
        </p>
        <Button
          look="main"
          onClick={() =>
            location.assign(
              `/auth/start?strong=1&back=${encodeURIComponent(location.pathname + location.search)}`,
            )
          }
        >
          {t('Sign in again')}
        </Button>
      </div>
    );
  }
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 border-y py-5">
      <AlertTriangle size={18} className="text-bad" />
      <p className="flex-1">{error.message}</p>
      {again && <Button onClick={again}>{t('Try again')}</Button>}
    </div>
  );
}

/** Sends a change and refreshes what is on the screen. */
export function useSend(done?: (result: Data) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (r: { method?: string; path: string; body?: unknown }) =>
      api(r.method ?? 'POST', r.path, r.body),
    onSuccess: async (result) => {
      await client.invalidateQueries();
      done?.(result);
    },
  });
}
const Say = createContext<(text: string) => void>(() => {});
export const useSay = () => useContext(Say);
export function Toasts({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => setText(''), 5000);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <Say.Provider value={setText}>
      {children}
      <div
        role="status"
        className="pointer-events-none fixed inset-x-0 bottom-20 z-50 grid place-items-center px-4 md:bottom-8"
      >
        {text && (
          <div className="animate-[rise_.2s] rounded-lg bg-foreground px-4 py-2.5 font-medium text-background shadow-lg">
            {text}
          </div>
        )}
      </div>
    </Say.Provider>
  );
}

/** Asks "are you sure?" before something is taken away. Shows its own progress and problem. */
export function Sure({
  title,
  text,
  yes,
  path,
  done,
  children,
}: {
  title: string;
  text: string;
  /** What the button does, such as "End access". */
  yes: string;
  path: string;
  done?: (result: Data) => void;
  /** The button that asks. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const send = useSend((r) => {
    setOpen(false);
    done?.(r);
  });
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(o) => {
        send.reset();
        setOpen(o);
      }}
    >
      <AlertDialog.Trigger asChild>{children}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 grid w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-3 rounded-xl bg-card p-6 shadow-2xl">
          <AlertDialog.Title>{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-muted">{text}</AlertDialog.Description>
          {send.error && <Problem error={send.error} />}
          <div className="mt-3 flex flex-wrap justify-end gap-3">
            <AlertDialog.Cancel asChild>
              <Button>{t('Cancel')}</Button>
            </AlertDialog.Cancel>
            <Button look="bad" busy={send.isPending} onClick={() => send.mutate({ method: 'DELETE', path })}>
              {yes}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** A form beside the page. */
export function Drawer({
  title,
  open,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-black/35" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 right-0 z-40 flex w-full max-w-lg animate-[slide-in_.2s_ease-out] flex-col bg-card shadow-2xl"
        >
          <header className="flex items-center gap-3 border-b px-6 py-4">
            <Dialog.Title className="flex-1">{title}</Dialog.Title>
            <Dialog.Close className="rounded-lg p-2 hover:bg-hover" aria-label={t('Close')}>
              <X size={19} />
            </Dialog.Close>
          </header>
          <div className="flex-1 overflow-y-auto px-6 py-6">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function Form({
  send,
  submit,
  children,
  ready = true,
  label,
}: {
  label?: string;
  send: { isPending: boolean; error: Error | null };
  submit: () => void;
  children: ReactNode;
  ready?: boolean;
}) {
  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) submit();
      }}
    >
      {children}
      {send.error && <Problem error={send.error} />}
      <div>
        <Button type="submit" look="main" busy={send.isPending} disabled={!ready}>
          {label ?? t('Save')}
        </Button>
      </div>
    </form>
  );
}

/** Choose a person. Shows the five most likely people at once, and others while you type. */
export function PersonPicker({
  label,
  hint,
  value,
  onChange,
  except,
}: {
  label: string;
  hint?: string;
  /** Someone who cannot be chosen here. */
  except?: string | null;
  value: { id: string; name: string } | null;
  onChange: (p: { id: string; name: string } | null) => void;
}) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const found = useQuery({
    ...get(`/people/likely?search=${encodeURIComponent(search)}&except=${except ?? ''}`),
    enabled: open && !value,
    // The list stays while the next one loads, so that it does not jump.
    placeholderData: (before: Data) => before,
  });
  if (value)
    return (
      <Field label={label} hint={hint}>
        {(id) => (
          <div className="flex items-center gap-3">
            <Avatar name={value.name} />
            <span className="flex-1">{value.name}</span>
            <Button id={id} onClick={() => onChange(null)}>
              {t('Change')}
            </Button>
          </div>
        )}
      </Field>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only opens and closes the list with the field inside it
    <div
      className="relative"
      onFocus={() => setOpen(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
    >
      <Input label={label} hint={hint} value={search} onChange={setSearch} placeholder={t('Type a name')} />
      {open && found.data && (
        // Over the page, so that a button below it does not move away while you click it.
        <ul className="absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border bg-card shadow-lg">
          {found.data.length === 0 && <li className="px-3 py-2 text-muted">{t('Nobody with this name')}</li>}
          {found.data.map((p: Data) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover"
                // Safari does not focus a button on a click, and the list would close too early.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(p);
                  setSearch('');
                  setOpen(false);
                }}
              >
                <Avatar name={p.name} size={28} />
                <span className="truncate">
                  {p.name} <span className="text-muted">{p.email}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
