import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { CircleCheck, CircleX } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { api, type Data, get, t } from '../api.ts';
import { Logo, useMe } from '../main.tsx';
import {
  Button,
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
    document.title = `${title} · Engram`;
  }, [title]);
  return (
    <main className="mx-auto grid min-h-full max-w-xl content-center px-5 py-12">
      <div className="mb-6">
        <Logo size={38} />
      </div>
      <h1 className="mb-6">{title}</h1>
      {children}
    </main>
  );
};

export function SignIn() {
  const { problem, back } = useSearch({ strict: false }) as Data;
  return (
    <Center title={t('Sign in to Engram')}>
      {problem && (
        <p role="alert" className="mb-5 border-y py-4 text-bad">
          {problem}
        </p>
      )}
      <p className="mb-6 text-muted">
        {t('Use the account you also use for your work email. Engram has no passwords of its own.')}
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
      : setWrong(t('This code is not valid. Make a new one on the server with: engram setup-code')),
  );
  const enter = useSend((r) => location.assign(r.to));
  const connect = useSend(() => enter.mutate({ path: '/auth/setup', body: { code } }));
  if (state.data && !state.data.needsAdmin)
    return (
      <Center title={t('Engram is already set up')}>
        <p>
          <Link to="/sign-in" className="text-primary underline">
            {t('Go to sign in')}
          </Link>
        </p>
      </Center>
    );
  if (step === 1)
    return (
      <Center title={t('Welcome to Engram')}>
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
  const p = providers[kind]!;
  return (
    <Center title={t('Connect your company login')}>
      <p className="mb-6 text-muted">{t('People sign in to Engram with the account they already have.')}</p>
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
        <Select
          label={t('Which login does your company use?')}
          hint={t(p.help)}
          value={kind}
          onChange={(v) => {
            setKind(v);
            setF({ ...f, issuer: providers[v]!.issuer });
          }}
          options={Object.entries(providers).map(([k, v]) => [k, v.name])}
        />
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

/** The steps after the first sign-in. Everything can also be done later. */
export function Welcome() {
  const me = useMe();
  const go = useNavigate();
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [invite, setInvite] = useState({ name: '', email: '' });
  const [region, setRegion] = useState('');
  const named = useSend();
  const invited = useSend((r) => {
    setPerson({ id: r.id, name: invite.name });
    setInvite({ name: '', email: '' });
  });
  const made = useSend(() => setRegion(''));
  return (
    <Page
      title={t('Hello {name}, three steps to start', { name: me.name })}
      intro={t('You are the first admin. Admins manage Engram, but they cannot read its content.')}
      actions={<Button onClick={() => go({ to: '/explore' })}>{t('Do this later')}</Button>}
    >
      <div className="grid max-w-2xl gap-10">
        <section>
          <h2 className="mb-1">1. {t('Name a second admin')}</h2>
          <p className="mb-4 text-muted">
            {t(
              'Risky actions always need two people, so an app can only be connected when there are two admins.',
            )}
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
                      why: 'Second admin',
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
          <h2 className="mb-1">2. {t('Make your regions')}</h2>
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
          <h2 className="mb-1">3. {t('Name an owner for each region')}</h2>
          <p className="mb-4 text-muted">
            {t('The owner decides who may read. You cannot give yourself access.')}
          </p>
          <Button look="main" onClick={() => go({ to: '/people' })}>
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
          ? t('Engram does not answer')
          : !q.data
            ? t('Status')
            : down
              ? t('Part of Engram does not work')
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
