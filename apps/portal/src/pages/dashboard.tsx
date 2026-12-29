import { useState } from 'react';
import { type Data, number, t } from '../api.ts';
import { useMe } from '../main.tsx';
import { Load, Page, Row, Rows, Section, Select } from '../ui.tsx';
import { tree } from './explore.tsx';

export function Dashboard() {
  const me = useMe();
  const whole = me.admin.includes('system_admin');
  const [region, setRegion] = useState(whole ? '' : (me.owns[0]?.id ?? ''));
  return (
    <Page
      title={t('Dashboard')}
      intro={t('Numbers only. The dashboard never shows content.')}
      actions={
        <div className="w-56">
          <Load path="/explore">
            {(d) => (
              <Select
                label={t('For')}
                value={region}
                onChange={setRegion}
                options={[
                  ...(whole ? [['', t('The whole company')] as [string, string]] : []),
                  ...tree(d.regions)
                    .filter((r) => whole || r.can_manage)
                    .map((r): [string, string] => [r.id, `${'  '.repeat(r.depth)}${r.name}`]),
                ]}
              />
            )}
          </Load>
        </div>
      }
    >
      <Load path={`/dashboard${region ? `?region=${region}` : ''}`}>
        {(d) => (
          <>
            <dl className="mb-10 grid grid-cols-2 overflow-hidden rounded-xl border bg-card md:grid-cols-4">
              {(
                [
                  ['regions', 'Regions'],
                  ['schemas', 'Schemas'],
                  ['slots', 'Written parts'],
                  ['memories', 'Memories'],
                ] as const
              ).map(([k, name]) => (
                <div key={k} className="border-border p-5 not-last:border-r">
                  <dd className="text-[32px] leading-tight font-medium tabular-nums">{number(d[k])}</dd>
                  <dt className="text-muted">{t(name)}</dt>
                </div>
              ))}
            </dl>
            <Section title={t('Needs attention')}>
              {d.without_owner + d.open_suggestions + d.overdue_review === 0 ? (
                <p className="border-y py-5 text-muted">{t('Nothing at the moment.')}</p>
              ) : (
                <Rows>
                  {d.without_owner > 0 && (
                    <Row
                      title={t('{n} regions without an owner', { n: d.without_owner })}
                      sub={t('Nobody can give access to them')}
                    />
                  )}
                  {d.open_suggestions > 0 && (
                    <Row title={t('{n} suggestions wait for an owner', { n: d.open_suggestions })} />
                  )}
                  {d.overdue_review > 0 && (
                    <Row title={t('{n} texts are due for a check', { n: d.overdue_review })} />
                  )}
                </Rows>
              )}
            </Section>
            <Section title={t('What came in, last 30 days')}>
              <Bars days={d.received} />
            </Section>
          </>
        )}
      </Load>
    </Page>
  );
}

function Bars({ days }: { days: { day: string; n: number }[] }) {
  const found = new Map(days.map((d) => [d.day.slice(0, 10), d.n]));
  const all = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day, n: found.get(day) ?? 0 };
  });
  const max = Math.max(...all.map((d) => d.n));
  if (!max)
    return (
      <p className="border-y py-5 text-muted">
        {t('Nothing yet. Edits and messages from connected apps appear here.')}
      </p>
    );
  const show = (day: string) =>
    new Date(day).toLocaleDateString(document.documentElement.lang, { day: 'numeric', month: 'short' });
  return (
    <figure>
      <p className="mb-1 text-sm text-muted">{t('Highest day: {n}', { n: number(max) })}</p>
      <div className="flex h-40 items-end gap-1 border-b">
        {all.map((d) => (
          <div
            key={d.day}
            title={`${show(d.day)}: ${number(d.n)}`}
            className="group flex h-full flex-1 items-end"
          >
            <div
              className="w-full rounded-t bg-chart group-hover:brightness-90"
              style={{ height: d.n ? `max(2px, ${(d.n / max) * 100}%)` : 0 }}
            />
          </div>
        ))}
      </div>
      <figcaption className="mt-1 flex justify-between text-sm text-muted">
        <span>{show(all[0]!.day)}</span>
        <span>{show(all[29]!.day)}</span>
      </figcaption>
      <table className="sr-only">
        <caption>{t('What came in, last 30 days')}</caption>
        <tbody>
          {all.map((d: Data) => (
            <tr key={d.day}>
              <th>{show(d.day)}</th>
              <td>{d.n}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
