import { useQuery } from '@tanstack/react-query';
import { CircleCheck, Clock, Pause, Plug, Plus, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { ago, type Data, get, number, t } from '../api.ts';
import { useMe } from '../main.tsx';
import {
  Button,
  Chip,
  Drawer,
  Empty,
  Form,
  Input,
  Load,
  Page,
  Problem,
  Row,
  Rows,
  Section,
  Select,
  Sure,
  useSay,
  useSend,
} from '../ui.tsx';
import { tree } from './explore.tsx';

const states: Record<string, [Data, typeof Pause, string]> = {
  active: ['good', CircleCheck, 'Works'],
  paused: ['warn', Pause, 'Paused'],
  off: ['warn', Clock, 'Waits for a second admin'],
  failing: ['bad', TriangleAlert, 'Does not work'],
};
const parts: [string, string, string][] = [
  ['connection', 'The whole app', ''],
  ['space', 'A channel, folder or space', 'The ID in the app, such as C0123ABCD'],
  ['route', 'A part of its API', 'Such as /v2/contracts/*'],
  ['record_type', 'A kind of record', 'Such as deal'],
  ['field', 'One field', 'Such as contact.salary'],
];

export function Sources() {
  const me = useMe();
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <Page
      title={t('Sources')}
      intro={t(
        'Connect an app once, and it works for the whole company. Each person only sees what they may see in the app itself.',
      )}
      actions={
        <Button look="main" onClick={() => setAdding(true)}>
          <Plus size={17} />
          {t('Connect an app')}
        </Button>
      }
    >
      <Load path="/admin/connections">
        {(list) => (
          <>
            {list.length === 0 && (
              <Empty title={t('No apps yet')}>
                {t(
                  'Mineness learns from the apps your company already uses. An admin connects one, and a second admin or the super admin approves it.',
                )}
              </Empty>
            )}
            {list.length > 0 && (
              <Rows>
                {list.map((c: Data) => {
                  const [tone, Icon, text] = states[c.status]!;
                  return (
                    <Row
                      key={c.id}
                      icon={
                        <span className="grid size-9 place-items-center rounded-lg bg-soft text-primary">
                          <Plug size={18} aria-hidden />
                        </span>
                      }
                      title={c.name}
                      sub={
                        c.last_read_at
                          ? t('Last read {when}', { when: ago(c.last_read_at).toLowerCase() })
                          : t('Not read yet')
                      }
                      onClick={() => setOpen(c.id)}
                    >
                      {c.failed > 0 && <Chip tone="bad">{t('{n} failed', { n: number(c.failed) })}</Chip>}
                      {c.waiting > 0 && <Chip>{t('{n} waiting', { n: number(c.waiting) })}</Chip>}
                      <Chip tone={tone}>
                        <Icon size={16} aria-hidden />
                        {t(text)}
                      </Chip>
                    </Row>
                  );
                })}
              </Rows>
            )}
            {me.admin.includes('system_admin') && (
              <div className="mt-10">
                <Ai />
              </div>
            )}
            <Drawer
              title={list.find((c: Data) => c.id === open)?.name ?? ''}
              open={!!open}
              onClose={() => setOpen(null)}
            >
              {open && <Detail c={list.find((c: Data) => c.id === open)} />}
            </Drawer>
          </>
        )}
      </Load>
      <Drawer title={t('Connect an app')} open={adding} onClose={() => setAdding(false)}>
        <Connect done={() => setAdding(false)} />
      </Drawer>
    </Page>
  );
}

const providers: [string, string, string][] = [
  ['anthropic', 'Anthropic', ''],
  ['openai', 'OpenAI', ''],
  ['openrouter', 'OpenRouter', ''],
  ['xai', 'xAI', ''],
  ['groq', 'Groq', ''],
  ['own', 'Your own server', 'Such as http://10.0.0.5:8000/v1, for vLLM, Ollama and others'],
  ['other', 'Another provider', 'Such as https://api.example.com/v1. It must work like the API of OpenAI'],
];
const works: [string, string, string][] = [
  ['read', 'Read messages', 'Runs for every message. A small, cheap model fits best.'],
  ['choose', 'Choose between names', 'Runs when a name can mean more than one thing.'],
  ['judge', 'Compare facts', 'Runs when a new fact may repeat or replace an older one.'],
];

function Ai() {
  const [provider, setProvider] = useState<string | null>(null);
  const [work, setWork] = useState<string | null>(null);
  const asked: Data[] = useQuery(get('/approvals')).data ?? [];
  const waitsFor = (key: string) => asked.some((a) => a.status === 'open' && a.payload?.key === key);
  const nameOf = (id?: string) => providers.find(([p]) => p === id)?.[1] ?? '';
  return (
    <Section title={t('AI models')}>
      <Load path="/admin/settings">
        {(settings) => {
          const value = (key: string) => settings.find((s: Data) => s.key === key)?.value;
          const connected = (p: string) => !!value(`ai.provider.${p}`);
          const waits = works.some(([w]) => !connected(value(`ai.work.${w}`)?.provider));
          return (
            <>
              <p className="mb-4 max-w-prose text-muted">
                {t(
                  'Mineness sends the text of messages in linked channels to these models to find facts in it. With your own server, the text stays in the company.',
                )}
              </p>
              {waits && (
                <p className="mb-4 font-medium">
                  {t('Messages wait until every kind of work has a model with a connected provider.')}
                </p>
              )}
              <h3 className="mb-2">{t('Which model does what')}</h3>
              <Rows>
                {works.map(([w, title]) => (
                  <Row
                    key={w}
                    title={t(title)}
                    sub={`${t(nameOf(value(`ai.work.${w}`)?.provider))}: ${value(`ai.work.${w}`)?.model}`}
                    onClick={() => setWork(w)}
                  >
                    {waitsFor(`ai.work.${w}`) && <Chip tone="warn">{t('Waits for approval')}</Chip>}
                  </Row>
                ))}
              </Rows>
              <h3 className="mt-8 mb-2">{t('Providers')}</h3>
              <Rows>
                {providers.map(([p, title]) => (
                  <Row
                    key={p}
                    title={t(title)}
                    sub={value(`ai.provider.${p}`)?.url ?? ''}
                    onClick={() => setProvider(p)}
                  >
                    {waitsFor(`ai.provider.${p}`) && <Chip tone="warn">{t('Waits for approval')}</Chip>}
                    {connected(p) ? (
                      <Chip tone="good">
                        <CircleCheck size={16} aria-hidden />
                        {t('Connected')}
                      </Chip>
                    ) : (
                      <Chip>{t('Not connected')}</Chip>
                    )}
                  </Row>
                ))}
              </Rows>
              <Drawer
                title={t(nameOf(provider ?? undefined))}
                open={!!provider}
                onClose={() => setProvider(null)}
              >
                {provider && <Provider key={provider} id={provider} done={() => setProvider(null)} />}
              </Drawer>
              <Drawer
                title={t(works.find(([w]) => w === work)?.[1] ?? '')}
                open={!!work}
                onClose={() => setWork(null)}
              >
                {work && (
                  <WorkForm
                    id={work}
                    now={value(`ai.work.${work}`)}
                    connected={providers.filter(([p]) => connected(p))}
                    done={() => setWork(null)}
                  />
                )}
              </Drawer>
            </>
          );
        }}
      </Load>
    </Section>
  );
}

const useSaved = (done: () => void) => {
  const say = useSay();
  return useSend((r) => {
    say(r.result === 'waiting' ? t('Saved. A second admin has to approve it.') : t('Saved'));
    done();
  });
};

/** A connected provider only shows what is there. A new key starts the same steps again. */
function Provider({ id, done }: { id: string; done: () => void }) {
  const say = useSay();
  const [again, setAgain] = useState(false);
  if (again) return <ProviderForm id={id} done={done} />;
  return (
    <Load path={`/admin/ai/providers/${id}`}>
      {(p) =>
        !p.connected ? (
          <ProviderForm id={id} done={done} />
        ) : (
          <div className="grid gap-6">
            <Chip tone="good">
              <CircleCheck size={16} aria-hidden />
              {t('Connected')}
            </Chip>
            <dl className="grid gap-4">
              {(
                [
                  [t('Address'), p.url],
                  [t('API key'), p.key],
                  [t('Why the company needs this'), p.reason],
                  [
                    t('Connected by'),
                    p.changed_by && `${p.changed_by}, ${new Date(p.changed_at).toLocaleString()}`,
                  ],
                ] as [string, string | undefined][]
              )
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-sm text-muted">{k}</dt>
                    <dd className="break-words">{v}</dd>
                  </div>
                ))}
            </dl>
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => setAgain(true)}>{t('Connect again')}</Button>
              <Sure
                title={t('Disconnect this provider?')}
                text={t(
                  'Mineness deletes the key. Messages wait until every kind of work has a connected provider again. Facts stay.',
                )}
                yes={t('Disconnect')}
                path={`/admin/ai/providers/${id}`}
                done={() => {
                  say(t('Disconnected'));
                  done();
                }}
              >
                <Button look="bad">{t('Disconnect')}</Button>
              </Sure>
            </div>
          </div>
        )
      }
    </Load>
  );
}

function ProviderForm({ id, done }: { id: string; done: () => void }) {
  const [, , hint] = providers.find(([p]) => p === id)!;
  const [f, setF] = useState({ key: '', url: '', why: '' });
  const send = useSaved(done);
  return (
    <Form
      send={send}
      ready={!!(hint ? f.url.trim() : f.key.trim())}
      submit={() =>
        send.mutate({
          path: `/admin/ai/providers/${id}`,
          body: { key: f.key || undefined, url: f.url.trim() || undefined, why: f.why },
        })
      }
    >
      {id === 'openrouter' && (
        <p className="text-muted">
          {t(
            'OpenRouter passes text on to other companies that run the models. Mineness only allows those that do not keep it.',
          )}
        </p>
      )}
      {hint && (
        <Input label={t('Address')} hint={t(hint)} value={f.url} onChange={(url) => setF({ ...f, url })} />
      )}
      <Input
        label={hint ? t('API key, if it needs one') : t('API key')}
        hint={t('Stored encrypted, outside the database. Use a key with a spending limit.')}
        type="password"
        value={f.key}
        onChange={(key) => setF({ ...f, key })}
      />
      <Input
        label={t('Why does the company need this?')}
        long
        value={f.why}
        onChange={(why) => setF({ ...f, why })}
      />
    </Form>
  );
}

function WorkForm({
  id,
  now,
  connected,
  done,
}: {
  id: string;
  now: Data;
  connected: [string, string, string][];
  done: () => void;
}) {
  const [f, setF] = useState({
    provider: connected.some(([p]) => p === now?.provider) ? now.provider : (connected[0]?.[0] ?? ''),
    model: now?.model ?? '',
    input: now?.price ? String(now.price.input) : '',
    output: now?.price ? String(now.price.output) : '',
    why: '',
  });
  const send = useSaved(done);
  if (!connected.length) return <p className="text-muted">{t('Connect a provider first.')}</p>;
  const price = f.input.trim() && f.output.trim();
  return (
    <Form
      send={send}
      ready={!!(f.provider && f.model.trim())}
      submit={() =>
        send.mutate({
          path: `/admin/ai/work/${id}`,
          body: {
            provider: f.provider,
            model: f.model,
            price: price
              ? { input: Number(f.input.replace(',', '.')), output: Number(f.output.replace(',', '.')) }
              : undefined,
            why: f.why,
          },
        })
      }
    >
      <p className="text-muted">
        {t(works.find(([w]) => w === id)![2])}{' '}
        {t('Before saving, Mineness asks the model one small invented question to see whether it works.')}
      </p>
      <Select
        label={t('Provider')}
        value={f.provider}
        onChange={(provider) => setF({ ...f, provider })}
        options={connected.map(([p, title]) => [p, t(title)])}
      />
      <Input
        label={t('Model')}
        hint={
          f.provider === 'openrouter'
            ? t('The exact name at OpenRouter, such as anthropic/claude-haiku-5.5')
            : t('The exact name that the provider uses')
        }
        value={f.model}
        onChange={(model) => setF({ ...f, model })}
      />
      <Input
        label={t('Price of a million input tokens, in dollars')}
        hint={t(
          'For the monthly limit. Leave both prices empty for Claude Haiku 5.5, Sonnet 5.6 and Opus 5.6 at Anthropic. Fill in 0 for your own server.',
        )}
        value={f.input}
        onChange={(input) => setF({ ...f, input })}
      />
      <Input
        label={t('Price of a million output tokens, in dollars')}
        value={f.output}
        onChange={(output) => setF({ ...f, output })}
      />
      <Input
        label={t('Why does the company need this?')}
        long
        value={f.why}
        onChange={(why) => setF({ ...f, why })}
      />
    </Form>
  );
}

function Connect({ done }: { done: () => void }) {
  const say = useSay();
  const [f, setF] = useState({ name: 'Slack', secret: '', signing: '', why: '' });
  const send = useSend((r) => {
    say(r.result === 'waiting' ? t('Saved. A second admin has to approve it.') : t('Connected'));
    done();
  });
  return (
    <Form
      send={send}
      ready={!!(f.name.trim() && f.secret && f.signing)}
      submit={() =>
        send.mutate({
          path: '/admin/connections',
          body: {
            system: 'slack',
            name: f.name,
            mode: 'push',
            secret: JSON.stringify({ botToken: f.secret, signingSecret: f.signing }),
            why: f.why,
          },
        })
      }
    >
      <p className="text-muted">
        {t(
          'Slack is the first app. Mineness reads public channels, and private channels where a member adds it. It never reads direct messages, group messages or files.',
        )}
      </p>
      <Load path="/admin/apps/slack">
        {(app) => (
          <div className="min-w-0">
            <h3>{t('First make the app in Slack')}</h3>
            <ol className="mt-2 mb-4 list-decimal space-y-1 pl-5 text-muted">
              <li>
                {t('Copy the settings below.')}{' '}
                <button
                  type="button"
                  className="font-medium text-primary underline"
                  onClick={() => navigator.clipboard.writeText(app.manifest).then(() => say(t('Copied')))}
                >
                  {t('Copy')}
                </button>
              </li>
              <li>{t('In Slack, open api.slack.com/apps, choose Create New App and From a manifest.')}</li>
              <li>
                {t('Paste the settings and install the app. Slack must be able to reach {address}.', {
                  address: app.events,
                })}
              </li>
              <li>{t('Copy the bot token and the signing secret to the fields below.')}</li>
            </ol>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a part that scrolls must work with the keyboard
              tabIndex={0}
              className="max-h-40 overflow-auto rounded-lg border bg-background p-3 text-xs"
            >
              {app.manifest}
            </pre>
          </div>
        )}
      </Load>
      <Input label={t('Name')} value={f.name} onChange={(name) => setF({ ...f, name })} />
      <Input
        label={t('Bot token')}
        hint={t('Starts with xoxb. Stored encrypted, outside the database.')}
        type="password"
        value={f.secret}
        onChange={(secret) => setF({ ...f, secret })}
      />
      <Input
        label={t('Signing secret')}
        type="password"
        value={f.signing}
        onChange={(signing) => setF({ ...f, signing })}
      />
      <Input
        label={t('Why does the company need this?')}
        long
        value={f.why}
        onChange={(why) => setF({ ...f, why })}
      />
    </Form>
  );
}

function Detail({ c }: { c: Data }) {
  const say = useSay();
  const act = useSend((r) => r.result === 'waiting' && say(t('The owner of the region has to agree')));
  const [f, setF] = useState({ part: 'space', selector: '', region: '' });
  const part = parts.find((p) => p[0] === f.part)!;
  return (
    <div className="grid gap-8">
      {(c.status === 'active' || c.status === 'paused') && (
        <div>
          {c.failed > 0 && (
            <Button className="mr-3" onClick={() => act.mutate({ path: `/admin/connections/${c.id}/retry` })}>
              {t('Try the failed ones again')}
            </Button>
          )}
          <Button
            busy={act.isPending}
            onClick={() =>
              act.mutate({
                path: `/admin/connections/${c.id}/status`,
                body: { status: c.status === 'active' ? 'paused' : 'active' },
              })
            }
          >
            {c.status === 'active' ? t('Pause') : t('Start again')}
          </Button>
        </div>
      )}
      <section>
        <h3>{t('Which part belongs to which region')}</h3>
        <p className="mt-1 mb-4 text-muted">
          {t(
            'Mineness only reads parts that are linked to a region. The most precise link wins, and a part can belong to more than one region.',
          )}
        </p>
        <Load path={`/admin/connections/${c.id}`}>
          {(d) =>
            d.bindings.length ? (
              <Rows>
                {d.bindings.map((b: Data) => (
                  <Row
                    key={b.id}
                    title={
                      d.spaces.find((s: Data) => s.external_ref === b.selector)?.name ??
                      (b.selector || t('The whole app'))
                    }
                    sub={t(parts.find((p) => p[0] === b.part)![1])}
                  >
                    <span>{b.region}</span>
                    <Sure
                      title={t('Remove this link?')}
                      text={t(
                        'Mineness stops reading this part, and deletes the facts that only came from here.',
                      )}
                      yes={t('Remove link')}
                      path={`/admin/bindings/${b.id}`}
                    >
                      <Button look="bad">{t('Remove')}</Button>
                    </Sure>
                  </Row>
                ))}
              </Rows>
            ) : (
              <p className="border-y py-4 text-muted">{t('Nothing is linked, so nothing is read.')}</p>
            )
          }
        </Load>
      </section>
      <section>
        <h3 className="mb-4">{t('Link a part')}</h3>
        <Load path="/explore">
          {(d) => (
            <Form
              send={act}
              ready={!!f.region && (f.part === 'connection' || !!f.selector.trim())}
              submit={() =>
                act.mutate({
                  path: `/admin/connections/${c.id}/bindings`,
                  body: { ...f, selector: f.part === 'connection' ? '' : f.selector },
                })
              }
            >
              <Select
                label={t('What')}
                value={f.part}
                onChange={(v) => setF({ ...f, part: v })}
                options={parts.map(([k, v]) => [k, t(v)])}
              />
              {f.part === 'space' && (
                <Channels id={c.id} value={f.selector} onChange={(selector) => setF({ ...f, selector })} />
              )}
              {f.part !== 'connection' && f.part !== 'space' && (
                <Input
                  label={t('Which one')}
                  hint={t(part[2])}
                  value={f.selector}
                  onChange={(selector) => setF({ ...f, selector })}
                />
              )}
              <Select
                label={t('Region')}
                value={f.region}
                onChange={(region) => setF({ ...f, region })}
                options={[
                  ['', t('Choose')],
                  ...tree(d.regions).map((r): [string, string] => [r.id, `${'  '.repeat(r.depth)}${r.name}`]),
                ]}
              />
            </Form>
          )}
        </Load>
      </section>
      {act.error && <Problem error={act.error} />}
    </div>
  );
}

function Channels({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Load path={`/admin/connections/${id}`}>
      {(d) => (
        <Select
          label={t('Which one')}
          hint={
            d.spaces.length
              ? t(
                  'A private channel is only here when someone added the app to it. Its members have to know that Mineness reads along.',
                )
              : t('The list appears within a minute after the app is approved.')
          }
          value={value}
          onChange={onChange}
          options={[
            ['', t('Choose')],
            ...d.spaces.map((s: Data): [string, string] => [
              s.external_ref,
              s.is_private ? t('{name} (private)', { name: s.name }) : s.name,
            ]),
          ]}
        />
      )}
    </Load>
  );
}
