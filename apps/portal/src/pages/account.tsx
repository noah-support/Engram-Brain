import { LogOut } from 'lucide-react';
import { useState } from 'react';
import { ago, type Data, t } from '../api.ts';
import { setLook, useMe } from '../main.tsx';
import { Avatar, Button, Chip, Drawer, Load, Page, Row, Rows, Section, Select, useSend } from '../ui.tsx';
import { Ask } from './explore.tsx';
import { adminNames, permissions } from './people.tsx';

const links: Record<string, string> = {
  to_decide: '/people?tab=requests',
  approved: '/people?tab=requests',
  refused: '/people?tab=requests',
  got_access: '/explore',
  now_owner: '/people',
  now_admin: '/people',
};
const news: Record<string, string> = {
  to_decide: 'Something waits for your decision',
  approved: 'Your request is approved',
  refused: 'Your request is refused',
  got_access: 'You have new access',
  now_owner: 'You now own a region, and decide who may read it',
  now_admin: 'You are now an admin',
  suggestion: 'Someone suggested a change to a text of yours',
  paused: 'Mineness stopped reading, because an admin paused it',
  secret_found:
    'Someone posted a password, key or card number. Mineness did not keep it, but the app still shows it.',
};

export function Account() {
  const me = useMe();
  const [ask, setAsk] = useState(false);
  const act = useSend();
  const read = useSend();
  const out = useSend(() => location.assign('/sign-in'));
  const [look, choose] = useState<string>(me.preferences.look ?? 'system');
  return (
    <Page
      title={t('Your account')}
      actions={
        <Button busy={out.isPending} onClick={() => out.mutate({ path: '/sign-out' })}>
          <LogOut size={16} />
          {t('Sign out')}
        </Button>
      }
    >
      <div className="max-w-2xl">
        <div className="mb-9 flex items-center gap-4">
          <Avatar name={me.name} size={56} />
          <div>
            <p className="text-lg font-medium">{me.name}</p>
            <p className="text-muted">{me.email}</p>
            <p className="text-sm text-muted">{t('Your name and address come from the company login.')}</p>
          </div>
        </div>
        <Section
          title={t('News for you')}
          action={
            me.unread > 0 && (
              <Button busy={read.isPending} onClick={() => read.mutate({ path: '/notifications/read' })}>
                {t('Mark as read')}
              </Button>
            )
          }
        >
          <Load path="/notifications">
            {(list) =>
              list.length ? (
                <Rows>
                  {list.slice(0, 10).map((n: Data) => (
                    <Row
                      key={n.id}
                      title={
                        <span className={`whitespace-normal ${n.read_at ? 'font-normal text-muted' : ''}`}>
                          {t(news[n.kind] ?? n.kind)}
                        </span>
                      }
                      sub={ago(n.created_at)}
                    >
                      {!n.read_at && <Chip tone="good">{t('New')}</Chip>}
                      {links[n.kind] && (
                        <a href={links[n.kind]} className="text-primary underline">
                          {t('Open')}
                        </a>
                      )}
                      {/^https:\/\//.test(n.link ?? '') && (
                        <a href={n.link} target="_blank" rel="noreferrer" className="text-primary underline">
                          {t('Open in the app')}
                        </a>
                      )}
                    </Row>
                  ))}
                </Rows>
              ) : (
                <p className="border-y py-4 text-muted">{t('Nothing new.')}</p>
              )
            }
          </Load>
        </Section>
        <Section title={t('Look')}>
          <Select
            label={t('Colours')}
            value={look}
            onChange={(v) => {
              choose(v);
              setLook(v);
              act.mutate({ method: 'PATCH', path: '/me/preferences', body: { look: v } });
            }}
            options={[
              ['system', t('Same as my device')],
              ['light', t('Light')],
              ['dark', t('Dark')],
            ]}
          />
        </Section>
        <Section
          title={t('Your access')}
          action={!me.super && <Button onClick={() => setAsk(true)}>{t('Ask for access')}</Button>}
        >
          <Rows>
            {(me.super ? ['super_admin'] : me.admin).map((k: string) => (
              <Row key={k} title={t(adminNames[k]![0])} sub={t(adminNames[k]![1])} />
            ))}
            {me.owns.map((r: Data) => (
              <Row key={r.id} title={r.name} sub={t('You own this region')} />
            ))}
            <Load path="/me/access">
              {(list) =>
                list.length + me.owns.length + me.admin.length === 0 ? (
                  <Row title={t('You cannot read any region yet')} />
                ) : (
                  list.map((g: Data) => (
                    <Row
                      key={g.id}
                      title={g.region}
                      sub={t(permissions.find((p) => p[0] === g.permission)![1])}
                    >
                      {g.expires_at && (
                        <Chip>
                          {t('until {when}', { when: new Date(g.expires_at).toLocaleDateString() })}
                        </Chip>
                      )}
                    </Row>
                  ))
                )
              }
            </Load>
            {me.groups.length > 0 && <Row title={t('Groups')} sub={me.groups.join(', ')} />}
          </Rows>
        </Section>
        <Section title={t('Where you are signed in')}>
          <Load path="/me/sessions">
            {(list) => (
              <Rows>
                {list.map((s: Data) => (
                  <Row
                    key={s.id}
                    title={device(s.device)}
                    sub={t('Last used {when}', { when: ago(s.last_seen_at).toLowerCase() })}
                  >
                    {s.is_this ? (
                      <Chip tone="good">{t('This device')}</Chip>
                    ) : (
                      <Button
                        look="bad"
                        onClick={() => act.mutate({ method: 'DELETE', path: `/me/sessions/${s.id}` })}
                      >
                        {t('Sign out')}
                      </Button>
                    )}
                  </Row>
                ))}
              </Rows>
            )}
          </Load>
        </Section>
        <Section title={t('Privacy')}>
          <p className="max-w-[62ch] text-muted">
            {t(
              'Mineness records which knowledge you open and when, for security only. It is never used to judge you, and looking up one person needs a reason that stays in the log. Only the super admin can do that without a second person.',
            )}
          </p>
        </Section>
      </div>
      <Drawer title={t('Ask for access')} open={ask} onClose={() => setAsk(false)}>
        <Ask done={() => setAsk(false)} />
      </Drawer>
    </Page>
  );
}
function device(agent: string | null) {
  const a = agent ?? '';
  const browser = /Edg\//.test(a)
    ? 'Edge'
    : /Firefox\//.test(a)
      ? 'Firefox'
      : /Chrome\//.test(a)
        ? 'Chrome'
        : /Safari\//.test(a)
          ? 'Safari'
          : t('Unknown browser');
  const system = /iPhone|iPad/.test(a)
    ? 'iOS'
    : /Android/.test(a)
      ? 'Android'
      : /Mac OS/.test(a)
        ? 'Mac'
        : /Windows/.test(a)
          ? 'Windows'
          : /Linux/.test(a)
            ? 'Linux'
            : '';
  return [browser, system].filter(Boolean).join(', ');
}
