import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { CircleCheck, CircleX } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { api, type Data, get, t } from '../api.ts';
import { Logo, useMe } from '../main.tsx';
import {
  Button,
  Chip,
  Form,
  Input,
  Load,
  Page,
  PersonPicker,
  Problem,
  Row,
  Rows,
  Select,
  useSend,
} from '../ui.tsx';

const Center = ({ title, children }: { title: string; children: ReactNode }) => {
  useEffect(() => {
    document.title = `${title} · Mineness`;
  }, [title]);
  return (
    <main className="horizon mx-auto grid min-h-full max-w-xl content-center px-5 py-12">
      <div className="mb-6">
        <Logo size={56} />
      </div>
      <h1 className="mb-6">{title}</h1>
      {children}
    </main>
  );
};

export function SignIn() {
  const { problem, back } = useSearch({ strict: false }) as Data;
  const state = useQuery(get('/setup'));
  if (state.data?.password)
    return (
      <Center title={t('Sign in to Mineness')}>
        <PasswordSignIn mail={state.data.mail} back={back} />
      </Center>
    );
  return (
    <Center title={t('Sign in to Mineness')}>
      {problem && (
        <p role="alert" className="mb-5 border-y py-4 text-bad">
          {problem}
        </p>
      )}
      <p className="mb-6 text-muted">
        {t('Use the account you also use for your work email. Mineness has no passwords of its own.')}
      </p>
      <div>
        <Button
          look="main"
          onClick={() => location.assign(`/auth/start?back=${encodeURIComponent(back ?? '/explore')}`)}
        >
          {t('Sign in with your company account')}
        </Button>
      </div>
    </Center>
  );
}

/** For testing: an address and a password, then a code from the mail. With "setup", the first admin. */
function PasswordSignIn({ mail, back, setup }: { mail: boolean; back?: string; setup?: string }) {
  const [isNew, setNew] = useState(!!setup);
  const [sent, setSent] = useState(false);
  const [f, setF] = useState({ email: '', name: '', password: '', code: '' });
  const start = useSend(() => setSent(true));
  const finish = useSend((r) => location.assign(r.to));
  if (sent)
    return (
      <Form
        label={t('Sign in')}
        send={finish}
        ready={/^\d{6}$/.test(f.code.trim())}
        submit={() =>
          finish.mutate({
            path: '/auth/password/code',
            body: { code: f.code.trim(), back: back ?? '/explore', setup },
          })
        }
      >
        <p className="text-muted">
          {mail
            ? t('If {email} may sign in, it now gets a mail with a code. The code works for 10 minutes.', {
                email: f.email,
              })
            : t(
                'This installation does not send mail. Ask the person who runs the server for your code. They run: ./mineness sign-in-code {email}',
                { email: f.email },
              )}
        </p>
        <p className="text-muted">
          {t(
            'Is there no code for you? Then an admin has to add you first, under People and access, People.',
          )}
        </p>
        <Input
          label={t('Code of six digits')}
          autoComplete="one-time-code"
          value={f.code}
          onChange={(code) => setF({ ...f, code })}
          autoFocus
        />
        <div>
          <Button
            onClick={() => {
              setSent(false);
              setF({ ...f, code: '' });
            }}
          >
            {t('Back')}
          </Button>
        </div>
      </Form>
    );
  return (
    <>
      <Form
        label={t('Continue')}
        send={start}
        ready={!!(f.email.includes('@') && (isNew ? f.password.length >= 12 : f.password))}
        submit={() =>
          start.mutate(
            isNew
              ? {
                  path: '/auth/password/new',
                  body: { email: f.email, name: f.name, password: f.password },
                }
              : { path: '/auth/password', body: { email: f.email, password: f.password } },
          )
        }
      >
        {isNew && (
          <p className="text-muted">
            {t(
              'Choose a password that you use nowhere else. You also get a code, to prove that the address is yours.',
            )}
          </p>
        )}
        <Input
          label={t('Email address')}
          type="email"
          autoComplete="username"
          value={f.email}
          onChange={(email) => setF({ ...f, email })}
        />
        {isNew && (
          <Input
            label={t('Your name')}
            autoComplete="name"
            value={f.name}
            onChange={(name) => setF({ ...f, name })}
          />
        )}
        <Input
          label={isNew ? t('New password') : t('Password')}
          hint={isNew ? t('At least 12 characters') : undefined}
          type="password"
          autoComplete={isNew ? 'new-password' : 'current-password'}
          value={f.password}
          onChange={(password) => setF({ ...f, password })}
        />
      </Form>
      {!setup && (
        <p className="mt-6">
          <button
            type="button"
            className="cursor-pointer text-primary underline"
            onClick={() => {
              start.reset();
              setNew(!isNew);
            }}
          >
            {isNew ? t('I already have a password') : t('New here, or forgot your password?')}
          </button>
        </p>
      )}
    </>
  );
}

/** The setup of the test sign-in: who may come in, and which server sends the codes. */
function TestSignIn({ code, done }: { code: string; done: () => void }) {
  const [f, setF] = useState({ allowed: '', host: '', port: '587', user: '', password: '', from: '' });
  const send = useSend(done);
  return (
    <Form
      label={t('Continue')}
      send={send}
      ready={!!(f.allowed.trim() && (!f.host.trim() || (f.port && f.from.includes('@'))))}
      submit={() =>
        send.mutate({
          path: '/setup/password',
          body: {
            code,
            allowed: f.allowed.split(/[\s,]+/).filter(Boolean),
            mail: f.host.trim()
              ? { host: f.host, port: f.port, user: f.user, password: f.password, from: f.from }
              : undefined,
          },
        })
      }
    >
      <Input
        label={t('Who may sign in')}
        hint={t('Whole addresses, or the email domain of your company. Include your own address.')}
        long
        value={f.allowed}
        onChange={(allowed) => setF({ ...f, allowed })}
      />
      <Input
        label={t('Mail server')}
        hint={t('Sends the codes, such as smtp.example.com. Leave it empty to read codes on the server.')}
        value={f.host}
        onChange={(host) => setF({ ...f, host })}
      />
      {f.host.trim() && (
        <>
          <Input label={t('Port')} value={f.port} onChange={(port) => setF({ ...f, port })} />
          <Input label={t('User name')} value={f.user} onChange={(user) => setF({ ...f, user })} />
          <Input
            label={t('Password of the mail server')}
            hint={t('Stored encrypted, outside the database.')}
            type="password"
            value={f.password}
            onChange={(password) => setF({ ...f, password })}
          />
          <Input
            label={t('Address that sends the codes')}
            type="email"
            value={f.from}
            onChange={(from) => setF({ ...f, from })}
          />
        </>
      )}
    </Form>
  );
}

const providers: Record<string, { name: string; issuer: string; help: string }> = {
  google: {
    name: 'Google Workspace',
    issuer: 'https://accounts.google.com',
    help: 'In the Google Cloud console: APIs and services, Credentials, Create an OAuth client, Web application.',
  },
  microsoft: {
    name: 'Microsoft Entra ID',
    issuer: 'https://login.microsoftonline.com/<tenant ID>/v2.0',
    help: 'In the Entra admin center: App registrations, New registration, then Certificates and secrets.',
  },
  other: {
    name: 'Other (OpenID Connect)',
    issuer: '',
    help: 'Make a web application in your company login, such as Okta or Keycloak.',
  },
  test: {
    name: 'None yet: email, password and a code',
    issuer: '',
    help: 'Only for testing. Connect your company login before you use real data.',
  },
};

export function Setup() {
  const state = useQuery(get('/setup'));
  const [code, setCode] = useState('');
  const [step, setStep] = useState(1);
  const [kind, setKind] = useState('google');
  const [f, setF] = useState({
    issuer: providers.google!.issuer,
    clientId: '',
    clientSecret: '',
    domains: '',
  });
  const [wrong, setWrong] = useState('');
  const check = useSend((r) =>
    r.valid
      ? setStep(2)
      : setWrong(t('This code is not valid. Make a new one on the server with: mineness setup-code')),
  );
  const enter = useSend((r) => location.assign(r.to));
  const connect = useSend(() => enter.mutate({ path: '/auth/setup', body: { code } }));
  if (state.data && !state.data.needsAdmin)
    return (
      <Center title={t('Mineness is already set up')}>
        <p>
          <Link to="/sign-in" className="text-primary underline">
            {t('Go to sign in')}
          </Link>
        </p>
      </Center>
    );
  if (step === 1)
    return (
      <Center title={t('Welcome to Mineness')}>
        <p className="mb-6 text-muted">
          {t('The installation showed a one-time code. It proves that you manage this server.')}
        </p>
        <Form
          label={t('Continue')}
          send={check}
          ready={code.length > 7}
          submit={() => {
            setWrong('');
            check.mutate({ path: '/setup/check', body: { code } });
          }}
        >
          <Input
            label={t('One-time code')}
            value={code}
            onChange={(v) => setCode(v.toUpperCase())}
            autoFocus
          />
          {wrong && (
            <p role="alert" className="text-bad">
              {wrong}
            </p>
          )}
        </Form>
      </Center>
    );
  if (step === 3)
    return (
      <Center title={t('Make your account')}>
        <PasswordSignIn mail={!!state.data?.mail} setup={code} />
      </Center>
    );
  const p = providers[kind]!;
  const which = (
    <Select
      label={t('Which login does your company use?')}
      hint={t(p.help)}
      value={kind}
      onChange={(v) => {
        setKind(v);
        setF({ ...f, issuer: providers[v]!.issuer });
      }}
      options={Object.entries(providers).map(([k, v]) => [k, t(v.name)])}
    />
  );
  if (kind === 'test')
    return (
      <Center title={t('Connect your company login')}>
        <div className="mb-5">{which}</div>
        <TestSignIn code={code} done={() => state.refetch().then(() => setStep(3))} />
      </Center>
    );
  return (
    <Center title={t('Connect your company login')}>
      <p className="mb-6 text-muted">{t('People sign in to Mineness with the account they already have.')}</p>
      <Form
        label={t('Continue')}
        send={
          connect.error ? connect : { isPending: connect.isPending || enter.isPending, error: enter.error }
        }
        ready={!!(f.issuer && f.clientId && f.clientSecret && f.domains)}
        submit={() =>
          connect.mutate({
            path: '/setup/login',
            body: { ...f, code, domains: f.domains.split(/[\s,]+/).filter(Boolean) },
          })
        }
      >
        {which}
        <div>
          <p className="font-medium">{t('Address to come back to')}</p>
          <p className="text-sm text-muted">{t('Copy this into the company login.')}</p>
          <code className="mt-1.5 block rounded-lg bg-hover px-3 py-2.5 break-all select-all">
            {state.data?.returnAddress}
          </code>
        </div>
        {kind !== 'google' && (
          <Input
            label={t('Address of the login')}
            value={f.issuer}
            onChange={(issuer) => setF({ ...f, issuer })}
          />
        )}
        <Input label={t('Client ID')} value={f.clientId} onChange={(clientId) => setF({ ...f, clientId })} />
        <Input
          label={t('Client secret')}
          hint={t('Stored encrypted, outside the database.')}
          type="password"
          value={f.clientSecret}
          onChange={(clientSecret) => setF({ ...f, clientSecret })}
        />
        <Input
          label={t('Email domains of your company')}
          hint={t('Only people with an address in these domains can sign in.')}
          placeholder="example.com"
          value={f.domains}
          onChange={(domains) => setF({ ...f, domains })}
        />
      </Form>
      {connect.isSuccess && enter.isPending && (
        <p className="mt-4 text-muted">{t('Going to your company login…')}</p>
      )}
    </Center>
  );
}

const Step = ({ n, text, done }: { n: number; text: string; done: boolean }) => (
  <h2 className="mb-1 flex items-center gap-2.5">
    <span className="flex-1">
      {n}. {text}
    </span>
    {done && (
      <Chip tone="good">
        <CircleCheck size={17} aria-hidden />
        {t('Done')}
      </Chip>
    )}
  </h2>
);

/** Whether the first steps were shown since this page was loaded. */
export const greeted = { yet: false };
/** The steps after the first sign-in. Everything can also be done later. */
export function Welcome() {
  const me = useMe();
  const go = useNavigate();
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [invite, setInvite] = useState({ name: '', email: '' });
  const [region, setRegion] = useState('');
  const ready = me.steps.admin && me.steps.region && me.steps.owner;
  const named = useSend();
  const invited = useSend((r) => {
    setPerson({ id: r.id, name: invite.name });
    setInvite({ name: '', email: '' });
  });
  const made = useSend(() => setRegion(''));
  const end = useSend(() => go({ to: '/explore' }));
  useEffect(() => {
    greeted.yet = true;
  }, []);
  const close = (
    <Button
      busy={end.isPending}
      onClick={() => end.mutate({ method: 'PATCH', path: '/me/preferences', body: { welcomed: true } })}
    >
      {ready ? t('Go to Explore') : t('Close these steps')}
    </Button>
  );
  return (
    <Page
      title={
        ready
          ? t('Hello {name}, all steps are done', { name: me.name })
          : t('Hello {name}, three steps to start', { name: me.name })
      }
      intro={t(
        'You are the super admin: you can do everything alone. For other admins, risky actions need a second person.',
      )}
      actions={close}
    >
      <div className="grid max-w-2xl gap-10">
        <section>
          <Step n={1} text={t('Name another admin')} done={me.steps.admin} />
          <p className="mb-4 text-muted">
            {t('Not required, but someone else can then help when you are away.')}
          </p>
          <Load path="/admins">
            {(list) => (
              <Rows>
                {list.map((a: Data) => (
                  <Row key={a.person_id} title={a.name} sub={t('Admin')} />
                ))}
              </Rows>
            )}
          </Load>
          <div className="mt-5 grid gap-5">
            <Form
              send={named}
              ready={!!person}
              submit={() =>
                named.mutate(
                  {
                    path: '/admin/admins',
                    body: {
                      person: person!.id,
                      kinds: ['system_admin', 'access_admin', 'connection_admin'],
                      why: 'Named during the first steps',
                    },
                  },
                  { onSuccess: () => setPerson(null) },
                )
              }
            >
              <PersonPicker
                label={t('Someone who has signed in before')}
                value={person}
                onChange={setPerson}
              />
            </Form>
            {!person && (
              <details>
                <summary className="cursor-pointer font-medium text-primary">
                  {t('This person has not signed in yet')}
                </summary>
                <div className="mt-4">
                  <Form
                    send={invited}
                    ready={!!invite.name && invite.email.includes('@')}
                    submit={() => invited.mutate({ path: '/admin/people', body: invite })}
                  >
                    <Input
                      label={t('Name')}
                      value={invite.name}
                      onChange={(name) => setInvite({ ...invite, name })}
                    />
                    <Input
                      label={t('Work email')}
                      type="email"
                      value={invite.email}
                      onChange={(email) => setInvite({ ...invite, email })}
                    />
                  </Form>
                </div>
              </details>
            )}
          </div>
        </section>
        <section>
          <Step n={2} text={t('Make your regions')} done={me.steps.region} />
          <p className="mb-4 text-muted">
            {t(
              'A region is a part of the company with its own owner, such as Sales or Finance. You name the owner under People and access.',
            )}
          </p>
          <Load path="/explore">
            {(d) =>
              d.regions.length > 0 && (
                <Rows>
                  {d.regions.map((r: Data) => (
                    <Row key={r.id} title={r.name} sub={r.owner ?? t('No owner yet')} />
                  ))}
                </Rows>
              )
            }
          </Load>
          <div className="mt-5">
            <Form
              send={made}
              ready={!!region.trim()}
              submit={() => made.mutate({ path: '/regions', body: { name: region } })}
            >
              <Input label={t('Name of the region')} value={region} onChange={setRegion} />
            </Form>
          </div>
        </section>
        <section>
          <Step n={3} text={t('Name an owner for each region')} done={me.steps.owner} />
          <p className="mb-4 text-muted">{t('The owner decides who may read. This can also be you.')}</p>
          <Button look="main" onClick={() => go({ to: '/people', search: { tab: undefined } })}>
            {t('Go to People and access')}
          </Button>
        </section>
      </div>
    </Page>
  );
}

export function Status() {
  const q = useQuery({ queryKey: ['status'], queryFn: () => api('GET', '/status'), refetchInterval: 15_000 });
  const down = q.data?.parts.filter((p: Data) => !p.ok).length;
  return (
    <Center
      title={
        q.error
          ? t('Mineness does not answer')
          : !q.data
            ? t('Status')
            : down
              ? t('Part of Mineness does not work')
              : t('Everything works')
      }
    >
      {q.error && <Problem error={q.error} />}
      {q.data && (
        <Rows>
          {q.data.parts.map((p: Data) => (
            <Row
              key={p.name}
              icon={
                p.ok ? (
                  <CircleCheck size={19} className="text-good" />
                ) : (
                  <CircleX size={19} className="text-bad" />
                )
              }
              title={t(p.name)}
            >
              <span className="text-sm text-muted">
                {p.ok
                  ? (p.detail ?? t('Works'))
                  : p.name === 'Backup'
                    ? t('No backup in the last 26 hours')
                    : t('Does not work')}
              </span>
            </Row>
          ))}
        </Rows>
      )}
      {q.data && <p className="mt-4 text-sm text-muted">{t('Version {v}', { v: q.data.version })}</p>}
    </Center>
  );
}
