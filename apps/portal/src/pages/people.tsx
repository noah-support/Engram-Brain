import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { ago, type Data, get, t } from '../api.ts';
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
  Sure,
  Tabs,
  useSay,
  useSend,
} from '../ui.tsx';
import { tree } from './explore.tsx';

export const adminNames: Record<string, [string, string]> = {
  super_admin: ['Super admin', 'Can do everything alone, without a second person'],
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
  const go = useNavigate();
  const { tab = 'regions' } = useSearch({ strict: false }) as { tab?: string };
  const setTab = (to: string) => go({ to: '/people', search: { tab: to } });
  return (
    <Page
      title={t('People and access')}
      intro={t(
        me.super
          ? 'The owner of a region decides who may read it. You are a super admin, so you can also do everything here yourself.'
          : 'The owner of a region decides who may read it. Admins manage regions, but never give themselves access.',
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
  const waits: Data[] = useQuery(get('/region-requests')).data ?? [];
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
                    {waits.some((w) => w.region_id === r.id) ? (
                      <Chip tone="warn">{t('Waits for approval')}</Chip>
                    ) : (
                      !r.has_owner && <Chip tone="warn">{t('Needs an owner')}</Chip>
                    )}
                  </Row>
                ))}
              </Rows>
            )}
            <Drawer title={now?.name ?? ''} open={!!now} onClose={() => setOpen(null)}>
              {now && (
                <Region key={now.id} r={now} waits={waits.filter((w: Data) => w.region_id === now.id)} />
              )}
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

const names = (list: string[]) =>
  list.length
    ? new Intl.ListFormat(document.documentElement.lang, { type: 'disjunction' }).format(list)
    : t('A super admin');
const waiting: Record<string, string> = {
  grant_access: 'Access for {person}',
  assign_owner: '{person} as owner',
  bind_region: 'A link to an app',
};
const sentTo = (x: Data) =>
  x.result === 'waiting'
    ? t('Not done yet: someone else has to approve it. You find it under Requests.')
    : t('Done');

function Region({ r, waits }: { r: Data; waits: Data[] }) {
  const me = useMe();
  const say = useSay();
  const tell = (x: Data) => say(sentTo(x));
  const present = r.has_owner && r.owner ? { id: r.owner_id, name: r.owner } : null;
  const presentDeputy = r.has_owner && r.deputy ? { id: r.deputy_id, name: r.deputy } : null;
  const give = useSend((x) => {
    tell(x);
    setPerson(null);
  });
  const own = useSend((x) => {
    tell(x);
    if (x.result !== 'waiting') return;
    setOwner(present);
    setDeputy(presentDeputy);
  });
  const [who, setWho] = useState('person');
  const [person, setPerson] = useState<Data>(null);
  const [group, setGroup] = useState('');
  const [permission, setPermission] = useState('read');
  const [until, setUntil] = useState('');
  const [owner, setOwner] = useState<Data>(present);
  const [deputy, setDeputy] = useState<Data>(presentDeputy);
  return (
    <div className="grid gap-9">
      <section>
        <h3 className="mb-2">{t('Owner')}</h3>
        <p className="mb-4 text-muted">
          {t('The owner decides who may read this region. The stand-in decides when the owner is away.')}
        </p>
        <Form
          send={own}
          ready={!!owner && (owner.id !== r.owner_id || (deputy?.id ?? null) !== (r.deputy_id ?? null))}
          submit={() =>
            own.mutate({
              path: `/regions/${r.id}/owner`,
              body: { owner: owner.id, deputy: deputy?.id ?? null },
            })
          }
        >
          <PersonPicker
            label={t('Owner')}
            value={owner}
            onChange={(p) => {
              setOwner(p);
              if (p && p.id === deputy?.id) setDeputy(null);
            }}
          />
          <PersonPicker
            label={t('Stand-in (optional)')}
            hint={t('Someone other than the owner.')}
            except={owner?.id}
            value={deputy}
            onChange={setDeputy}
          />
        </Form>
      </section>
      {waits.length > 0 && (
        <section>
          <h3 className="mb-2">{t('Waits for approval')}</h3>
          <Rows>
            {waits.map((w) => (
              <Row
                key={w.id}
                title={
                  <span className="whitespace-normal">
                    {t(waiting[w.action] ?? 'A change', { person: w.person ?? t('a group') })}
                  </span>
                }
                sub={t('{who} asked this {when}. {names} can approve it.', {
                  who: w.asked_by,
                  when: ago(w.created_at).toLowerCase(),
                  names: names(w.waits_for),
                })}
              >
                <Chip tone="warn">{t('Waits')}</Chip>
              </Row>
            ))}
          </Rows>
        </section>
      )}
      <section>
        <h3 className="mb-2">{t('Who has access')}</h3>
        <Rows>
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
                  <Sure
                    title={t('End this access?')}
                    text={
                      g.person_id === me.id
                        ? t('This is your own access. You can no longer see what is in {region}.', {
                            region: r.name,
                          })
                        : t('{name} can no longer see what is in {region}, starting now.', {
                            name: g.person ?? g.group,
                            region: r.name,
                          })
                    }
                    yes={t('End access')}
                    path={`/access/${g.id}`}
                  >
                    <Button look="bad">{t('End')}</Button>
                  </Sure>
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
    </div>
  );
}

const asks: Record<string, string> = {
  access_request: 'asks for access',
  grant_access: 'wants to give access to {region} to {person}',
  assign_owner: 'wants {person} to own {region}',
  make_admin: 'wants to make {person} an admin',
  change_setting: 'wants to change the setting {key}',
  connect_app: 'wants to connect an app',
  bind_region: 'wants to link {selector} to {region}',
  open_audit: 'wants to see what {person} read, for one day',
};
/** Each button has its own state, so that only the one you press shows that it works. */
function Decide({ id, approve = false }: { id: string; approve?: boolean }) {
  const say = useSay();
  const send = useSend(() => say(approve ? t('Approved') : t('Refused')));
  return (
    <>
      {send.error && <span className="text-sm text-bad">{t(send.error.message)}</span>}
      <Button
        look={approve ? 'main' : 'plain'}
        busy={send.isPending}
        onClick={() => send.mutate({ path: `/approvals/${id}`, body: { approve } })}
      >
        {approve ? t('Approve') : t('Refuse')}
      </Button>
    </>
  );
}

function Requests({ list }: { list: Data[] }) {
  const say = useSay();
  const me = useMe();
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
                    {me.super ? t('Give access') : t('Pass on to an owner')}
                  </Button>
                ) : (
                  <Decide id={a.id} approve />
                )}
                <Decide id={a.id} />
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
                sub={[
                  a.status === 'open'
                    ? t('{names} can approve this', { names: names(a.waits_for ?? []) })
                    : a.decided_by && t('Decided by {name}', { name: a.decided_by }),
                  a.reason,
                  ago(a.created_at),
                ]
                  .filter(Boolean)
                  .join(' · ')}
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
      <Drawer
        title={me.super ? t('Give access') : t('Pass on to an owner')}
        open={!!passing}
        onClose={() => setPassing(null)}
      >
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
                hint={me.super ? t('This person can then read it.') : t('The owner of this region decides.')}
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
  const me = useMe();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: '', email: '' });
  const say = useSay();
  const send = useSend(() => {
    say(t('Added'));
    setF({ name: '', email: '' });
    setAdding(false);
  });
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
              me.test_sign_in
                ? 'After this, the person opens Mineness, chooses “New here, or forgot your password?” and makes a password.'
                : 'People appear by themselves when they sign in, or through the company directory. Add someone only when you need them earlier.',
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
  const may = me.admin.includes('access_admin');
  /** The person whose roles are open. Without an ID it is somebody new. */
  const [open, setOpen] = useState<{ id?: string; name?: string } | null>(null);
  return (
    <Load path="/admins">
      {(list) => (
        <>
          {may && (
            <div className="mb-4">
              <Button look="main" onClick={() => setOpen({})}>
                <Plus size={17} />
                {t('Name an admin')}
              </Button>
            </div>
          )}
          <Rows>
            {list.map((a: Data) => (
              <Row key={a.person_id} icon={<Avatar name={a.name} />} title={a.name}>
                <div className="flex flex-wrap items-center gap-2">
                  {a.kinds.map((k: string) => (
                    <span
                      key={k}
                      className="inline-flex items-center gap-1 rounded-md bg-hover px-2 py-1 text-sm"
                    >
                      {t(adminNames[k]![0])}
                      {may && (me.super || k !== 'super_admin') && (
                        <Sure
                          title={t('End the role {role}?', { role: t(adminNames[k]![0]) })}
                          text={
                            a.person_id === me.id
                              ? t(
                                  'This is your own role. You lose these rights at once, and someone else has to give them back.',
                                )
                              : t('{name} loses these rights at once.', { name: a.name })
                          }
                          yes={t('End role')}
                          path={`/admin/admins/${a.person_id}/${k}`}
                        >
                          <button
                            type="button"
                            aria-label={t('End {role} for {name}', {
                              role: t(adminNames[k]![0]),
                              name: a.name,
                            })}
                            className="px-1 text-muted hover:text-bad"
                          >
                            ×
                          </button>
                        </Sure>
                      )}
                    </span>
                  ))}
                  {may && (me.super || a.person_id !== me.id) && !a.kinds.includes('super_admin') && (
                    <Button
                      onClick={() => setOpen({ id: a.person_id, name: a.name })}
                      aria-label={t('Add a role for {name}', { name: a.name })}
                    >
                      <Plus size={16} />
                      {t('Add a role')}
                    </Button>
                  )}
                </div>
              </Row>
            ))}
          </Rows>
          <Drawer
            title={open?.id ? t('Roles of {name}', { name: open.name! }) : t('Name an admin')}
            open={!!open}
            onClose={() => setOpen(null)}
          >
            {open && (
              <Roles
                key={open.id ?? ''}
                person={open.id ? (open as { id: string; name: string }) : null}
                list={list}
                done={() => setOpen(null)}
              />
            )}
          </Drawer>
        </>
      )}
    </Load>
  );
}

/** Adds roles to someone. What the person already has is shown, and ends with the × in the list. */
function Roles({
  person: fixed,
  list,
  done,
}: {
  person: { id: string; name: string } | null;
  list: Data[];
  done: () => void;
}) {
  const me = useMe();
  const say = useSay();
  const [person, setPerson] = useState<Data>(fixed);
  const [kinds, setKinds] = useState<string[]>([]);
  const has: string[] = list.find((a) => a.person_id === person?.id)?.kinds ?? [];
  const add = useSend((r) => {
    say(sentTo(r));
    done();
  });
  return (
    <Form
      send={add}
      ready={!!person && kinds.length > 0}
      submit={() => add.mutate({ path: '/admin/admins', body: { person: person.id, kinds } })}
    >
      {!fixed && (
        <PersonPicker
          label={t('Person')}
          hint={t('For someone in the list, choose “Add a role” there.')}
          except={list.map((a) => a.person_id).join(',')}
          value={person}
          onChange={setPerson}
        />
      )}
      <fieldset className="grid gap-3">
        <legend className="mb-2 font-medium">{t('Roles')}</legend>
        {Object.entries(adminNames)
          .filter(([k]) => me.super || k !== 'super_admin')
          .map(([k, [n, h]]) => (
            <Check
              key={k}
              label={t(n)}
              hint={has.includes(k) ? t('Already has this role') : t(h)}
              disabled={has.includes(k)}
              value={has.includes(k) || kinds.includes(k)}
              onChange={(on) => setKinds(on ? [...kinds, k] : kinds.filter((x) => x !== k))}
            />
          ))}
      </fieldset>
    </Form>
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
    if (me.super) setShown(person);
    else say(t('Sent. An access admin has to agree.'));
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
          label={me.super ? t('Show') : t('Ask')}
          ready={!!person && why.trim().length > 9}
          submit={() => ask.mutate({ path: '/admin/audit/people', body: { person: person.id, why } })}
        >
          <PersonPicker label={t('Person')} value={person} onChange={setPerson} />
          <Input
            long
            label={t('Reason')}
            hint={
              me.super
                ? t('Only for security. The reason stays in the log.')
                : t('Only for security. The reason is kept, and an access admin has to agree.')
            }
            value={why}
            onChange={setWhy}
          />
        </Form>
        {person && !me.super && (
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
