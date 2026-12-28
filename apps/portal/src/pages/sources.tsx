import { CircleCheck, Clock, Pause, Plug, Plus, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { ago, type Data, number, t } from '../api.ts';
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
                  'Engram learns from the apps your company already uses. Two admins are needed to connect one.',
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
                <AiKey />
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

function AiKey() {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ key: '', why: '' });
  const send = useSend((r) => {
    setOpen(false);
    setF({ key: '', why: '' });
    say(r.result === 'waiting' ? t('Saved. A second admin has to approve it.') : t('Saved'));
  });
  return (
    <Section
      title={t('AI model')}
      action={<Button onClick={() => setOpen(true)}>{t('Change the key')}</Button>}
    >
      <Load path="/admin/settings">
        {(settings) => {
          const has = !!settings.find((s: Data) => s.key === 'ai.key')?.value;
          return (
            <p className="border-y py-4 text-muted">
              {has
                ? t('Engram has a key and reads new messages.')
                : t('There is no key yet. Messages wait until there is one.')}
            </p>
          );
        }}
      </Load>
      <Drawer title={t('AI model')} open={open} onClose={() => setOpen(false)}>
        <Form
          send={send}
          ready={f.key.trim().length > 9}
          submit={() => send.mutate({ path: '/admin/ai-key', body: f })}
        >
          <p className="text-muted">
            {t(
              'Engram sends the text of messages in linked channels to Anthropic to find facts in it. Use a key with a spending limit.',
            )}
          </p>
          <Input
            label={t('Anthropic API key')}
            hint={t('Stored encrypted, outside the database.')}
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
      </Drawer>
    </Section>
  );
}

function Connect({ done }: { done: () => void }) {
  const say = useSay();
  const [f, setF] = useState({ name: 'Slack', secret: '', signing: '', why: '' });
  const send = useSend(() => {
    say(t('Saved. A second admin has to approve it.'));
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
          'Slack is the first app. Engram reads public channels, and private channels where a member adds it. It never reads direct messages, group messages or files.',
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
            'Engram only reads parts that are linked to a region. The most precise link wins, and a part can belong to more than one region.',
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
                    <Button
                      look="bad"
                      onClick={() => act.mutate({ method: 'DELETE', path: `/admin/bindings/${b.id}` })}
                    >
                      {t('Remove')}
                    </Button>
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
                  'A private channel is only here when someone added the app to it. Its members have to know that Engram reads along.',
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
