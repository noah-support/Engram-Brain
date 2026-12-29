import { Link, useBlocker, useParams } from '@tanstack/react-router';
import { ChevronRight, History, Lock, Pencil, Plus, UserRound } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import Markdown from 'react-markdown';
import { ago, type Data, t } from '../api.ts';
import { Button, Chip, Drawer, Empty, Form, Input, Load, Problem, Select, useSay, useSend } from '../ui.tsx';

const Editor = lazy(() => import('../editor.tsx'));
export const slotNames: Record<string, [string, string]> = {
  knowledge: ['Knowledge', 'Facts someone needs'],
  skill: ['Skill', 'The steps to do it well'],
  rule: ['Rule', 'What is allowed or required'],
  case: ['Case', 'An example of how it went'],
  people: ['People', 'Who knows or decides what'],
  goal: ['Goal', 'What good looks like'],
  vocabulary: ['Vocabulary', 'What words mean here'],
};
export const Text = ({ children }: { children: string }) => (
  <div className="prose">
    <Markdown
      disallowedElements={['img']}
      unwrapDisallowed
      components={{
        a: ({ href, children: c }) => (
          <a href={href} target="_blank" rel="noreferrer noopener">
            {c}
          </a>
        ),
      }}
    >
      {children}
    </Markdown>
  </div>
);

export function Schema() {
  const { id } = useParams({ strict: false }) as { id: string };
  return (
    <Load key={id} path={`/schemas/${id}`}>
      {(s) => <Inner s={s} />}
    </Load>
  );
}

function Inner({ s }: { s: Data }) {
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    document.title = `${s.name} · Mineness`;
  }, [s.name]);
  return (
    <div className="mx-auto flex max-w-5xl gap-12 px-4 pt-7 pb-24 md:px-9">
      <div className="min-w-0 flex-1">
        <nav aria-label={t('Path')} className="mb-3 flex flex-wrap items-center gap-1.5 text-sm text-muted">
          <Link to="/explore" search={{ region: undefined }} className="hover:text-primary">
            {t('All knowledge')}
          </Link>
          {s.region && (
            <>
              <ChevronRight size={14} aria-hidden />
              <Link to="/explore" search={{ region: s.region_id }} className="hover:text-primary">
                {s.region}
              </Link>
            </>
          )}
        </nav>
        <div className="mb-9 flex flex-wrap items-start gap-3">
          <div className="min-w-56 flex-1">
            <h1>{s.name}</h1>
            <p className="mt-2 text-muted">{[s.applies_to, s.use_when].filter(Boolean).join('. ')}</p>
            <p className="mt-1 text-sm text-muted">{s.owner && t('{name} owns this', { name: s.owner })}</p>
          </div>
          {s.can_edit && (
            <Button onClick={() => setAdding(true)}>
              <Plus size={17} />
              {t('Add a part')}
            </Button>
          )}
        </div>
        {s.slots.length === 0 && (
          <Empty title={t('This schema is empty')}>
            {t('Add a part, such as Knowledge for facts or Skill for steps.')}
          </Empty>
        )}
        {s.slots.map((slot: Data) => (
          <Slot
            key={slot.id}
            slot={slot}
            suggestions={s.suggestions.filter((x: Data) => x.slot_id === slot.id)}
          />
        ))}
      </div>
      {s.slots.length > 1 && (
        <aside className="w-44 shrink-0 pt-9 max-lg:hidden">
          <p className="mb-2 text-sm font-semibold">{t('In this schema')}</p>
          <ul className="grid gap-2 text-sm">
            {s.slots.map((x: Data) => (
              <li key={x.id}>
                <a href={`#s-${x.id}`} className="text-muted hover:text-primary">
                  {x.name}
                </a>
              </li>
            ))}
          </ul>
        </aside>
      )}
      <Drawer title={t('Add a part')} open={adding} onClose={() => setAdding(false)}>
        <NewSlot schema={s.id} done={() => setAdding(false)} />
      </Drawer>
    </div>
  );
}

function NewSlot({ schema, done }: { schema: string; done: () => void }) {
  const [type, setType] = useState('knowledge');
  const [name, setName] = useState('Knowledge');
  const send = useSend(done);
  return (
    <Form
      send={send}
      ready={!!name.trim()}
      submit={() => send.mutate({ path: `/schemas/${schema}/slots`, body: { type, name } })}
    >
      <Select
        label={t('Kind')}
        hint={t(slotNames[type]![1])}
        value={type}
        onChange={(v) => {
          if (name === slotNames[type]![0]) setName(slotNames[v]![0]);
          setType(v);
        }}
        options={Object.entries(slotNames).map(([k, v]) => [k, t(v[0])])}
      />
      <Input label={t('Name')} value={name} onChange={setName} />
    </Form>
  );
}

function Slot({ slot, suggestions }: { slot: Data; suggestions: Data[] }) {
  const say = useSay();
  // The version someone started from, so that a change by a colleague in the meantime is noticed.
  const [edit, setEdit] = useState<{ base: number; text: string; start: string } | null>(null);
  const [history, setHistory] = useState(false);
  const dirty = !!edit && edit.text !== edit.start;
  useBlocker({
    shouldBlockFn: () => dirty && !confirm(t('Your changes are not saved. Leave this page?')),
    enableBeforeUnload: () => dirty,
  });
  const save = useSend((r) => {
    setEdit(null);
    say(r.version ? t('Saved') : t('Your suggestion is sent to the owner'));
  });
  const act = useSend();
  const conflict = (save.error as Data)?.status === 409;
  const start = () => {
    save.reset();
    setEdit({ base: slot.version, text: slot.content_md, start: slot.content_md });
  };
  return (
    <section id={`s-${slot.id}`} className="mb-10 scroll-mt-6" aria-label={slot.name}>
      <div className="mb-2 flex flex-wrap items-center gap-1">
        <h2 className="flex-1">{slot.name}</h2>
        {!edit && (
          <>
            <Button look="bare" onClick={() => setHistory(true)}>
              <History size={16} />
              {t('History')}
            </Button>
            <Button look="bare" onClick={start}>
              <Pencil size={16} />
              {slot.can_edit ? t('Edit') : t('Suggest a change')}
            </Button>
          </>
        )}
      </div>
      {edit ? (
        <div className="grid gap-3">
          <Suspense fallback={<div className="h-52 animate-pulse rounded-lg bg-hover" />}>
            <Editor
              label={slot.name}
              value={edit.text}
              onChange={(text) => setEdit((e) => e && { ...e, text })}
            />
          </Suspense>
          {conflict ? (
            <div role="alert" className="border-y py-4">
              <p className="font-medium">{t('Someone changed this text while you were writing')}</p>
              <p className="mt-1 text-muted">
                {t(
                  'Your text is still here. Compare it with the new version below, and save again to replace that version.',
                )}
              </p>
              <div className="mt-3 rounded-lg bg-hover p-4">
                <Text>{slot.content_md}</Text>
              </div>
            </div>
          ) : (
            save.error && <Problem error={save.error} />
          )}
          <div className="flex gap-2">
            <Button
              look="main"
              busy={save.isPending}
              disabled={!dirty}
              onClick={() =>
                save.mutate(
                  slot.can_edit
                    ? {
                        method: 'PUT',
                        path: `/slots/${slot.id}`,
                        body: { baseVersion: conflict ? slot.version : edit.base, text: edit.text },
                      }
                    : { path: `/slots/${slot.id}/suggestions`, body: { text: edit.text } },
                  { onError: () => act.reset() },
                )
              }
            >
              {slot.can_edit ? t('Save') : t('Send suggestion')}
            </Button>
            <Button onClick={() => (!dirty || confirm(t('Throw away your changes?'))) && setEdit(null)}>
              {t('Cancel')}
            </Button>
          </div>
        </div>
      ) : slot.content_md ? (
        <Text>{slot.content_md}</Text>
      ) : (
        <p className="text-muted">{t('Nothing written yet.')}</p>
      )}
      {!edit && slot.locked_at && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
          <span className="inline-flex items-center gap-1.5">
            <Lock size={14} aria-hidden />
            {t('Written by {name}, {when}. Mineness does not change this text by itself.', {
              name: slot.locked_by ?? t('a colleague'),
              when: ago(slot.locked_at).toLowerCase(),
            })}
          </span>
          {slot.can_edit && (
            <button
              type="button"
              className="font-medium text-primary underline"
              onClick={() => act.mutate({ path: `/slots/${slot.id}/release` })}
            >
              {t('Let Mineness keep it up to date')}
            </button>
          )}
        </div>
      )}
      {suggestions.map((x) => (
        <div key={x.id} className="mt-5 rounded-lg border bg-card p-5">
          <div className="mb-3">
            <Chip>
              <UserRound size={15} aria-hidden />
              {x.mine
                ? t('Your suggestion, waiting for the owner')
                : t('{name} suggests this text', { name: x.by })}
            </Chip>
          </div>
          <Text>{x.proposed_content}</Text>
          {act.error && <Problem error={act.error} />}
          {slot.can_edit && !x.mine && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                look="main"
                busy={act.isPending}
                onClick={() =>
                  act.mutate(
                    { path: `/suggestions/${x.id}`, body: { accept: true } },
                    { onSuccess: () => say(t('Saved')) },
                  )
                }
              >
                {t('Accept')}
              </Button>
              <Button onClick={() => act.mutate({ path: `/suggestions/${x.id}`, body: { accept: false } })}>
                {t('Refuse')}
              </Button>
              {x.base_version !== slot.version && (
                <Chip tone="warn">{t('The text has changed since this suggestion')}</Chip>
              )}
            </div>
          )}
        </div>
      ))}
      <Drawer
        title={t('History of {name}', { name: slot.name })}
        open={history}
        onClose={() => setHistory(false)}
      >
        {history && (
          <Load path={`/slots/${slot.id}/history`}>
            {(rows) =>
              rows.map((v: Data) => (
                <article key={v.version} className="border-b py-5 first:pt-0">
                  <p className="mb-2 text-sm text-muted">
                    {t('Version {n}', { n: v.version })} · {v.by} · {ago(v.created_at)}
                  </p>
                  {v.content_md ? <Text>{v.content_md}</Text> : <p className="text-muted">{t('Empty')}</p>}
                  {slot.can_edit && v.version !== slot.version && (
                    <Button
                      className="mt-3"
                      onClick={() => {
                        setEdit({ base: slot.version, text: v.content_md, start: slot.content_md });
                        setHistory(false);
                      }}
                    >
                      {t('Edit from this version')}
                    </Button>
                  )}
                </article>
              ))
            }
          </Load>
        )}
      </Drawer>
    </section>
  );
}
