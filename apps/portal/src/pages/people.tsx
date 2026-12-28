import { Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { ago, type Data, t } from '../api.ts';
import { useMe } from '../main.tsx';
import {
  Avatar,
  Button,
  Check,
  Chip,
  Drawer,
  Empty,
  Form,
  Input,
  Load,
  Page,
  PersonPicker,
  Problem,
  Row,
  Rows,
  SearchBox,
  Section,
  Select,
  Tabs,
  useSay,
  useSend,
} from '../ui.tsx';
import { tree } from './explore.tsx';

export const adminNames: Record<string, [string, string]> = {
  system_admin: ['System admin', 'Updates, backups and settings'],
  access_admin: ['Access admin', 'People, regions and requests'],
  connection_admin: ['Connection admin', 'Connects apps'],
  security_officer: ['Security officer', 'Reads the audit log'],
  auditor: ['Auditor', 'Reads logs and reports, changes nothing'],
};
export const permissions: [string, string][] = [
  ['read', 'Can read'],
  ['edit', 'Can edit'],
  ['approve', 'Can approve'],
  ['manage', 'Can manage'],
];

export function People() {
  const me = useMe();
  const [tab, setTab] = useState('regions');
  return (
    <Page
      title={t('People and access')}
      intro={t(
        'The owner of a region decides who may read it. Admins manage regions, but never give themselves access.',
      )}
    >
      <Load path="/approvals">
        {(list) => {
          const mine = list.filter((a: Data) => a.can_decide).length;
          return (
            <>
              <Tabs
                value={tab}
                onChange={setTab}
                options={[
                  ['regions', t('Regions')],
                  ['requests', mine ? t('Requests ({n})', { n: mine }) : t('Requests')],
                  ['people', t('People')],
                  ['admins', t('Admins')],
                  ...(me.admin.some((k: string) => k === 'security_officer' || k === 'auditor')
                    ? [['log', t('Log')] as [string, string]]
                    : []),
                ]}
              />
              {tab === 'regions' && <Regions />}
              {tab === 'requests' && <Requests list={list} />}
              {tab === 'people' && <Everyone canInvite={me.admin.includes('access_admin')} />}
              {tab === 'admins' && <Admins />}
              {tab === 'log' && <Log />}
            </>
          );
        }}
      </Load>
    </Page>
  );
}

function Regions() {
  const me = useMe();
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const admin = me.admin.includes('access_admin');
  return (
    <Load path="/explore">
      {(d) => {
        const list = tree(d.regions);
        const now = list.find((r) => r.id === open);
        const parents = list.filter((r) => admin || r.can_manage);
        return (
          <>
            {parents.length + Number(admin) > 0 && (
              <div className="mb-4">
                <Button look="main" onClick={() => setAdding(true)}>
                  <Plus size={17} />
                  {t('New region')}
                </Button>
              </div>
            )}
            {list.length === 0 && (
              <Empty title={t('No regions yet')}>
                {admin
                  ? t('A region is a part of the company with its own owner, such as Sales.')
                  : t('You cannot read any region yet.')}
              </Empty>
            )}
            {list.length > 0 && (
              <Rows>
                {list.map((r) => (
                  <Row
                    key={r.id}
                    onClick={admin || r.can_manage ? () => setOpen(r.id) : undefined}
                    title={<span style={{ paddingLeft: r.depth * 18 }}>{r.name}</span>}
                    sub={
                      <span style={{ paddingLeft: r.depth * 18 }}>
                        {r.has_owner
                          ? [r.owner, r.deputy && t('stand-in {name}', { name: r.deputy })]
                              .filter(Boolean)
                              .join(', ')
                          : t('No owner yet')}
                      </span>
                    }
                  >
                    {r.is_sensitive && (
                      <Chip>
                        <Lock size={14} aria-hidden />
                        {t('Sensitive')}
                      </Chip>
                    )}
                    {!r.has_owner && <Chip tone="warn">{t('Needs an owner')}</Chip>}
                  </Row>
                ))}
              </Rows>
            )}
            <Drawer title={now?.name ?? ''} open={!!now} onClose={() => setOpen(null)}>
              {now && <Region r={now} />}
            </Drawer>
            <Drawer title={t('New region')} open={adding} onClose={() => setAdding(false)}>
              <NewRegion parents={parents} admin={admin} done={() => setAdding(false)} />
            </Drawer>
          </>
        );
      }}
    </Load>
  );
}

function NewRegion({ parents, admin, done }: { parents: Data[]; admin: boolean; done: () => void }) {
  const [f, setF] = useState({ name: '', parent: admin ? '' : parents[0]?.id, sensitive: false });
  const send = useSend(done);
  return (
    <Form
      send={send}
      ready={!!f.name.trim()}
      submit={() => send.mutate({ path: '/regions', body: { ...f, parent: f.parent || null } })}
    >
      <Input label={t('Name')} value={f.name} onChange={(name) => setF({ ...f, name })} autoFocus />
      <Select
        label={t('Inside')}
        hint={t('Access to a region also covers the regions inside it.')}
        value={f.parent}
        onChange={(parent) => setF({ ...f, parent })}
        options={[
          ...(admin ? [['', t('The whole company')] as [string, string]] : []),
          ...parents.map((r): [string, string] => [r.id, `${'  '.repeat(r.depth)}${r.name}`]),
        ]}
      />
      <Check
        label={t('Sensitive')}
        hint={t('Such as HR. Access never comes from the region above, and the owner approves each person.')}
        value={f.sensitive}
        onChange={(sensitive) => setF({ ...f, sensitive })}
      />
    </Form>
  );
}

function Region({ r }: { r: Data }) {
  const say = useSay();
  const tell = (x: Data) => say(x.result === 'waiting' ? t('Sent. Someone else has to agree.') : t('Done'));
  const act = useSend();
  const give = useSend((x) => {
    tell(x);
    setPerson(null);
  });
  const own = useSend((x) => {
    tell(x);
    setOwner(null);
    setDeputy(null);
  });
  const [who, setWho] = useState('person');
  const [person, setPerson] = useState<Data>(null);
  const [group, setGroup] = useState('');
  const [permission, setPermission] = useState('read');
  const [until, setUntil] = useState('');
  const [owner, setOwner] = useState<Data>(null);
  const [deputy, setDeputy] = useState<Data>(null);
  return (
    <div className="grid gap-9">
      <section>
        <h3 className="mb-2">{t('Who has access')}</h3>
        {act.error && <Problem error={act.error} />}
        <Rows>
          {r.has_owner && <Row title={r.owner} sub={t('Owner')} />}
          {r.deputy && <Row title={r.deputy} sub={t('Stand-in')} />}
          <Load path={`/regions/${r.id}/access`}>
            {(list) =>
              list.map((g: Data) => (
                <Row
                  key={g.id}
                  title={g.person ?? g.group}
                  sub={[
                    t(permissions.find((p) => p[0] === g.permission)![1]),
                    !g.person && t('Group'),
                    g.expires_at && t('until {when}', { when: new Date(g.expires_at).toLocaleDateString() }),
                  ]
                    .filter(Boolean)
                    .join(', ')}
                >
                  <Button
                    look="bad"
                    onClick={() => act.mutate({ method: 'DELETE', path: `/access/${g.id}` })}
                  >
                    {t('End')}
                  </Button>
                </Row>
              ))
            }
          </Load>
        </Rows>
      </section>
      <section>
        <h3 className="mb-4">{t('Give access')}</h3>
        <Form
          send={give}
          ready={who === 'person' ? !!person : !!group}
          submit={() =>
            give.mutate({
              path: `/regions/${r.id}/access`,
              body: {
                [who]: who === 'person' ? person.id : group,
                permission,
                until: until ? new Date(`${until}T23:59:59`).toISOString() : null,
              },
            })
          }
        >
          {!r.is_sensitive && (
            <Select
              label={t('To')}
              value={who}
              onChange={setWho}
              options={[
                ['person', t('One person')],
                ['group', t('A group from the company directory')],
              ]}
            />
          )}
          {who === 'person' ? (
            <PersonPicker label={t('Person')} value={person} onChange={setPerson} />
          ) : (
            <Load path="/groups">
              {(g) => (
                <Select
                  label={t('Group')}
                  hint={t('More than 50 people needs a second person.')}
                  value={group}
                  onChange={setGroup}
                  options={[
                    ['', t('Choose')],
                    ...g.map((x: Data): [string, string] => [x.id, `${x.name} (${x.people})`]),
                  ]}
                />
              )}
            </Load>
          )}
          <Select
            label={t('Permission')}
            value={permission}
            onChange={setPermission}
            options={permissions.map(([k, v]) => [k, t(v)])}
          />
          <Input label={t('Until (optional)')} type="date" value={until} onChange={setUntil} />
        </Form>
      </section>
      <section>
        <h3 className="mb-4">{r.has_owner ? t('Change the owner') : t('Name an owner')}</h3>
        <Form
          send={own}
          ready={!!owner}
          submit={() =>
            own.mutate({
              path: `/regions/${r.id}/owner`,
              body: { owner: owner.id, deputy: deputy?.id ?? null },
            })
          }
        >
          <PersonPicker
            label={t('Owner')}
            hint={t('This person has to accept first.')}
            value={owner}
            onChange={setOwner}
          />
          <PersonPicker
            label={t('Stand-in (optional)')}
            hint={t('Decides when the owner is away.')}
            value={deputy}
            onChange={setDeputy}
          />
        </Form>
      </section>
    </div>
  );
}

const asks: Record<string, string> = {
  access_request: 'asks for access',
  grant_access: 'wants to give access to {region} to {person}',
  assign_owner: 'wants {person} to own {region}',
  accept_ownership: 'asks {person} to own {region}',
  make_admin: 'wants to make {person} an admin',
  change_setting: 'wants to change the setting {key}',
  connect_app: 'wants to connect an app',
  bind_region: 'wants to link {selector} to {region}',
  open_audit: 'wants to see what {person} read, for one day',
};
function Requests({ list }: { list: Data[] }) {
  const say = useSay();
  const act = useSend(() => say(t('Done')));
  const [passing, setPassing] = useState<Data>(null);
  const [region, setRegion] = useState('');
  const line = (a: Data) =>
    `${a.mine ? t('You') : a.asked_by}: ${t(asks[a.action] ?? a.action, { region: a.region ?? '', person: a.person ?? t('a group'), key: a.payload.key ?? '', selector: a.payload.selector || t('an app') })}`;
  // Whoever approves an AI setting has to see where the text of messages will go.
  const detail = (a: Data) => {
    const v = a.payload.value;
    if (v?.model) return `${v.provider}: ${v.model}`;
    return v?.url ?? '';
  };
  const todo = list.filter((a) => a.can_decide);
  const rest = list.filter((a) => !a.can_decide);
  return (
    <>
      {act.error && <Problem error={act.error} />}
      <Section title={t('You decide')}>
        {todo.length ? (
          <Rows>
            {todo.map((a) => (
              <Row
                key={a.id}
                title={<span className="whitespace-normal">{line(a)}</span>}
                sub={[detail(a), a.reason, ago(a.created_at)].filter(Boolean).join(' · ')}
              >
                {a.action === 'access_request' ? (
                  <Button look="main" onClick={() => setPassing(a)}>
                    {t('Pass on to an owner')}
                  </Button>
                ) : (
                  <Button
                    look="main"
                    busy={act.isPending}
                    onClick={() => act.mutate({ path: `/approvals/${a.id}`, body: { approve: true } })}
                  >
                    {t('Approve')}
                  </Button>
                )}
                <Button onClick={() => act.mutate({ path: `/approvals/${a.id}`, body: { approve: false } })}>
                  {t('Refuse')}
                </Button>
              </Row>
            ))}
          </Rows>
        ) : (
          <p className="border-y py-5 text-muted">{t('Nothing waits for you.')}</p>
        )}
      </Section>
      {rest.length > 0 && (
        <Section title={t('Yours and earlier')}>
          <Rows>
            {rest.map((a) => (
              <Row
                key={a.id}
                title={<span className="whitespace-normal">{line(a)}</span>}
                sub={[a.reason, ago(a.created_at)].filter(Boolean).join(' · ')}
              >
                <Chip tone={a.status === 'approved' ? 'good' : a.status === 'open' ? 'warn' : 'muted'}>
                  {t(
                    { open: 'Waits', approved: 'Approved', refused: 'Refused', expired: 'Expired' }[
                      a.status as string
                    ]!,
                  )}
                </Chip>
              </Row>
            ))}
          </Rows>
        </Section>
      )}
      <Drawer title={t('Pass on to an owner')} open={!!passing} onClose={() => setPassing(null)}>
        <Load path="/explore">
          {(d) => (
            <Form
              send={act}
              ready={!!region}
              submit={() =>
                act.mutate(
                  { path: `/approvals/${passing.id}/pass-on`, body: { region } },
                  { onSuccess: () => setPassing(null) },
                )
              }
            >
              <blockquote className="border-l-2 pl-4 text-muted">{passing?.reason}</blockquote>
              <Select
                label={t('Which region fits?')}
                hint={t('The owner of this region decides.')}
                value={region}
                onChange={setRegion}
                options={[['', t('Choose')], ...tree(d.regions).map((r): [string, string] => [r.id, r.name])]}
              />
            </Form>
          )}
        </Load>
      </Drawer>
    </>
  );
}

function Everyone({ canInvite }: { canInvite: boolean }) {
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: '', email: '' });
  const send = useSend(() => setAdding(false));
  return (
    <>
      <div className="mb-4 flex gap-3">
        <div className="flex-1">
          <SearchBox value={search} onChange={setSearch} label={t('Search a person')} />
        </div>
        {canInvite && (
          <Button onClick={() => setAdding(true)}>
            <Plus size={17} />
            {t('Add')}
          </Button>
        )}
      </div>
      <Load path={`/people?search=${encodeURIComponent(search)}`}>
        {(list) => (
          <>
            <Rows>
              {list.map((p: Data) => (
                <Row key={p.id} icon={<Avatar name={p.name} />} title={p.name} sub={p.email}>
                  {p.status === 'disabled' && <Chip>{t('Blocked')}</Chip>}
                </Row>
              ))}
            </Rows>
            {list.length === 0 && <p className="py-5 text-muted">{t('Nobody with this name.')}</p>}
            {list.length === 50 && (
              <p className="py-4 text-sm text-muted">{t('Search to see more people.')}</p>
            )}
          </>
        )}
      </Load>
      <Drawer title={t('Add someone')} open={adding} onClose={() => setAdding(false)}>
        <Form
          send={send}
          ready={!!f.name.trim() && f.email.includes('@')}
          submit={() => send.mutate({ path: '/admin/people', body: f })}
        >
          <p className="text-muted">
            {t(
              'People appear by themselves when they sign in, or through the company directory. Add someone only when you need them earlier.',
            )}
          </p>
          <Input label={t('Name')} value={f.name} onChange={(name) => setF({ ...f, name })} />
          <Input
            label={t('Work email')}
            type="email"
            value={f.email}
            onChange={(email) => setF({ ...f, email })}
          />
        </Form>
      </Drawer>
    </>
  );
}

function Admins() {
  const me = useMe();
  const say = useSay();
  const may = me.admin.includes('access_admin');
  const [adding, setAdding] = useState(false);
  const [person, setPerson] = useState<Data>(null);
  const [kinds, setKinds] = useState<string[]>([]);
  const act = useSend();
  const add = useSend((r) => {
    say(r.result === 'waiting' ? t('Sent. A second admin has to agree.') : t('Done'));
    setAdding(false);
  });
  return (
    <>
      {may && (
        <div className="mb-4">
          <Button look="main" onClick={() => setAdding(true)}>
            <Plus size={17} />
            {t('Name an admin')}
          </Button>
        </div>
      )}
      {act.error && <Problem error={act.error} />}
      <Load path="/admins">
        {(list) => (
          <Rows>
            {list.map((a: Data) => (
              <Row key={a.person_id} icon={<Avatar name={a.name} />} title={a.name}>
                <div className="flex flex-wrap gap-2">
                  {a.kinds.map((k: string) => (
                    <span
                      key={k}
                      className="inline-flex items-center gap-1 rounded-md bg-hover px-2 py-1 text-sm"
                    >
                      {t(adminNames[k]![0])}
                      {may && (
                        <button
                          type="button"
                          aria-label={t('End {role} for {name}', { role: adminNames[k]![0], name: a.name })}
                          className="px-1 text-muted hover:text-bad"
                          onClick={() =>
                            act.mutate({ method: 'DELETE', path: `/admin/admins/${a.person_id}/${k}` })
                          }
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </Row>
            ))}
          </Rows>
        )}
      </Load>
      <Drawer title={t('Name an admin')} open={adding} onClose={() => setAdding(false)}>
        <Form
          send={add}
          ready={!!person && kinds.length > 0}
          submit={() => add.mutate({ path: '/admin/admins', body: { person: person.id, kinds } })}
        >
          <PersonPicker label={t('Person')} value={person} onChange={setPerson} />
          <fieldset className="grid gap-3">
            <legend className="mb-2 font-medium">{t('Roles')}</legend>
            {Object.entries(adminNames).map(([k, [n, h]]) => (
              <Check
                key={k}
                label={t(n)}
                hint={t(h)}
                value={kinds.includes(k)}
                onChange={(on) => setKinds(on ? [...kinds, k] : kinds.filter((x) => x !== k))}
              />
            ))}
          </fieldset>
        </Form>
      </Drawer>
    </>
  );
}

function Log() {
  const me = useMe();
  const say = useSay();
  const [asking, setAsking] = useState(false);
  const [person, setPerson] = useState<Data>(null);
  const [shown, setShown] = useState<Data>(null);
  const [why, setWhy] = useState('');
  const ask = useSend(() => {
    say(t('Sent. An access admin has to agree.'));
    setAsking(false);
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="min-w-60 flex-1 text-muted">
          {shown
            ? t('What {name} did', { name: shown.name })
            : t('What people changed, and which items were read. Not by whom they were read.')}
        </p>
        {shown && <Button onClick={() => setShown(null)}>{t('Show everyone')}</Button>}
        {me.admin.includes('security_officer') && (
          <Button onClick={() => setAsking(true)}>{t('Look up one person')}</Button>
        )}
      </div>
      <Load path={`/admin/audit${shown ? `?person=${shown.id}` : ''}`}>
        {(list) => (
          <Rows>
            {list.map((l: Data) => (
              <Row
                key={l.id}
                title={l.action.replaceAll('_', ' ').replace('.', ': ')}
                sub={[l.by, l.target_table, l.reason].filter(Boolean).join(' · ')}
              >
                <span className="text-sm text-muted">{ago(l.created_at)}</span>
              </Row>
            ))}
          </Rows>
        )}
      </Load>
      <Drawer title={t('Look up one person')} open={asking} onClose={() => setAsking(false)}>
        <Form
          send={ask}
          label={t('Ask')}
          ready={!!person && why.trim().length > 9}
          submit={() => ask.mutate({ path: '/admin/audit/people', body: { person: person.id, why } })}
        >
          <PersonPicker label={t('Person')} value={person} onChange={setPerson} />
          <Input
            long
            label={t('Reason')}
            hint={t('Only for security. The reason is kept, and an access admin has to agree.')}
            value={why}
            onChange={setWhy}
          />
        </Form>
        {person && (
          <div className="mt-6">
            <Button
              onClick={() => {
                setShown(person);
                setAsking(false);
              }}
            >
              {t('It is approved already, show it')}
            </Button>
          </div>
        )}
      </Drawer>
    </>
  );
}
