import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronRight, Layers, Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { ago, type Data, t } from '../api.ts';
import { useMe } from '../main.tsx';
import { Button, Drawer, Empty, Form, Input, Load, SearchBox, Select, useSay, useSend } from '../ui.tsx';

export function Explore() {
  return <Load path="/explore">{(d) => <Inner {...d} />}</Load>;
}

/** Regions as a list with their depth. A region whose parent is not visible stands at the top. */
export function tree(regions: Data[]): Data[] {
  const out: Data[] = [];
  const add = (parent: string | null, depth: number) => {
    for (const r of regions.filter((x) => (x.parent_id ?? null) === parent)) {
      out.push({ ...r, depth });
      add(r.id, depth + 1);
    }
  };
  add(null, 0);
  return out;
}

function Inner({ regions, schemas }: Data) {
  const { region } = useSearch({ strict: false }) as Data;
  const me = useMe();
  const go = useNavigate();
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<'schema' | 'ask' | null>(null);
  const list = tree(regions);
  const here = list.find((r) => r.id === region);
  const inside = new Set<string>();
  if (here) {
    inside.add(here.id);
    for (const r of list) if (inside.has(r.parent_id)) inside.add(r.id);
  }
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = schemas.filter(
    (s: Data) =>
      (!here || inside.has(s.region_id)) &&
      words.every((w) => `${s.name} ${s.applies_to ?? ''} ${s.use_when}`.toLowerCase().includes(w)),
  );
  const mayAdd = regions.filter((r: Data) => r.can_manage);
  const name = (id: string) => list.find((r) => r.id === id)?.name;
  const item =
    'flex w-full items-center gap-2.5 rounded-lg py-2 pr-3 text-left hover:bg-hover aria-[current=true]:bg-soft aria-[current=true]:text-primary';
  return (
    <div className="flex min-h-full max-lg:flex-col">
      <nav
        aria-label={t('Regions')}
        className="shrink-0 border-border p-3 max-lg:border-b lg:w-60 lg:border-r lg:pt-7"
      >
        <button
          type="button"
          aria-current={!here}
          className={`${item} pl-3 font-medium`}
          onClick={() => go({ to: '/explore', search: { region: undefined } })}
        >
          <Layers size={17} aria-hidden />
          {t('All knowledge')}
        </button>
        <div className="max-lg:max-h-44 max-lg:overflow-y-auto">
          {list.map((r) => (
            <button
              key={r.id}
              type="button"
              aria-current={r.id === region}
              className={item}
              style={{ paddingLeft: 12 + r.depth * 16 }}
              onClick={() => go({ to: '/explore', search: { region: r.id } })}
            >
              <span className="truncate">{r.name}</span>
              {r.is_sensitive && (
                <Lock size={14} aria-label={t('Sensitive')} className="shrink-0 text-muted" />
              )}
            </button>
          ))}
        </div>
      </nav>
      <div className="flex-1 px-4 pt-7 pb-20 md:px-9">
        <div className="max-w-4xl">
          <div className="mb-5 flex flex-wrap items-start gap-3">
            <div className="min-w-56 flex-1">
              <h1>{here?.name ?? t('All knowledge')}</h1>
              <p className="mt-1.5 text-muted">
                {here
                  ? here.has_owner
                    ? t('{name} owns this region', { name: here.owner ?? '' })
                    : t('This region has no owner yet')
                  : t('Everything you may read, by region')}
              </p>
            </div>
            {mayAdd.length > 0 && (
              <Button look="main" onClick={() => setOpen('schema')}>
                <Plus size={17} />
                {t('New schema')}
              </Button>
            )}
          </div>
          {here && !here.can_read ? (
            <Empty title={t('You can manage this region, but not read it')}>
              {t(
                me.super
                  ? 'You can give yourself access under People and access. That stays in the log.'
                  : 'Admins see the name of a region and who owns it. Only the owner gives access to what is in it.',
              )}
            </Empty>
          ) : schemas.length === 0 ? (
            <Empty title={t('There is nothing here for you yet')}>
              <p>
                {mayAdd.length
                  ? t('Make the first schema. It bundles what people must know about one activity.')
                  : t(
                      me.super
                        ? 'You see the knowledge of the regions you own or may read. Under People and access you can make regions and give yourself access.'
                        : 'You see the knowledge of the regions you may read. If you miss something, ask for it.',
                    )}
              </p>
              {!mayAdd.length && !me.super && (
                <Button className="mt-4" onClick={() => setOpen('ask')}>
                  {t('Ask for access')}
                </Button>
              )}
            </Empty>
          ) : (
            <>
              <SearchBox value={filter} onChange={setFilter} label={t('Filter by name')} />
              <ul className="mt-4 divide-y divide-border border-y">
                {shown.map((s: Data) => (
                  <li key={s.id}>
                    <Link
                      to="/schemas/$id"
                      params={{ id: s.id }}
                      className="flex items-center gap-4 px-2 py-3.5 hover:bg-hover"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{s.name}</span>
                        <span className="block truncate text-sm text-muted">
                          {[name(s.region_id), s.applies_to, s.use_when].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="text-sm text-muted max-sm:hidden">{s.owner}</span>
                      <span className="w-28 text-right text-sm text-muted max-md:hidden">
                        {s.changed_at ? ago(s.changed_at) : t('Empty')}
                      </span>
                      <ChevronRight size={17} aria-hidden className="text-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
              {shown.length === 0 && <p className="py-6 text-muted">{t('Nothing matches this filter.')}</p>}
              <p className="mt-6 text-sm text-muted" hidden={me.super}>
                {t('Do you miss something?')}{' '}
                <button
                  type="button"
                  className="font-medium text-primary underline"
                  onClick={() => setOpen('ask')}
                >
                  {t('Ask for access')}
                </button>
              </p>
            </>
          )}
        </div>
      </div>
      <Drawer title={t('New schema')} open={open === 'schema'} onClose={() => setOpen(null)}>
        <NewSchema regions={tree(mayAdd)} first={here?.can_manage ? here.id : mayAdd[0]?.id} />
      </Drawer>
      <Drawer title={t('Ask for access')} open={open === 'ask'} onClose={() => setOpen(null)}>
        <Ask done={() => setOpen(null)} />
      </Drawer>
    </div>
  );
}

function NewSchema({ regions, first }: { regions: Data[]; first: string }) {
  const go = useNavigate();
  const [f, setF] = useState({ region: first, name: '', useWhen: '', appliesTo: '' });
  const send = useSend((r) => go({ to: '/schemas/$id', params: { id: r.id } }));
  return (
    <Form
      send={send}
      ready={!!f.name.trim()}
      submit={() => send.mutate({ path: '/schemas', body: { ...f, appliesTo: f.appliesTo || null } })}
    >
      <Select
        label={t('Region')}
        value={f.region}
        onChange={(region) => setF({ ...f, region })}
        options={regions.map((r) => [r.id, `${'  '.repeat(r.depth)}${r.name}`])}
      />
      <Input
        label={t('Name')}
        hint={t('One activity, such as “Approving a discount”.')}
        value={f.name}
        onChange={(name) => setF({ ...f, name })}
        autoFocus
      />
      <Input
        label={t('When does someone need this?')}
        hint={t('One sentence. It helps people and AI to find the right schema.')}
        long
        value={f.useWhen}
        onChange={(useWhen) => setF({ ...f, useWhen })}
      />
      <Input
        label={t('Applies to (optional)')}
        hint={t('A country, client type or situation in which this works differently.')}
        value={f.appliesTo}
        onChange={(appliesTo) => setF({ ...f, appliesTo })}
      />
    </Form>
  );
}

export function Ask({ done }: { done: () => void }) {
  const say = useSay();
  const [words, setWords] = useState('');
  const send = useSend(() => {
    say(t('Your request is sent'));
    done();
  });
  return (
    <Form
      send={send}
      ready={words.trim().length > 2}
      submit={() => send.mutate({ path: '/requests', body: { words } })}
    >
      <Input
        long
        label={t('What do you want to know, and why?')}
        hint={t(
          'An admin finds the right owner, who decides. For safety, Mineness never says whether something exists.',
        )}
        value={words}
        onChange={setWords}
        autoFocus
      />
    </Form>
  );
}
