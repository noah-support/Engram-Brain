import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ExternalLink, MessageSquareQuote } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ago, type Data, get, t } from '../api.ts';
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
  SearchBox,
  Section,
  Select,
  useSay,
  useSend,
} from '../ui.tsx';

const states: Record<string, ['muted' | 'good' | 'warn', string]> = {
  proposed: ['muted', 'Not confirmed yet'],
  confirmed: ['good', 'Confirmed'],
  disputed: ['warn', 'Sources disagree'],
};
const stances: Record<string, string> = {
  supports: 'Says this',
  contradicts: 'Says something else',
  supersedes: 'Says that this changed',
};

export function Facts() {
  const { q = '' } = useSearch({ strict: false }) as Data;
  const go = useNavigate();
  const [words, setWords] = useState(q);
  // The old list stays until the new one is there, so that an open fact does not close.
  const found = useQuery({
    ...get(`/memories?search=${encodeURIComponent(q)}`),
    placeholderData: keepPreviousData,
  });
  useEffect(() => {
    const timer = setTimeout(
      () => words !== q && go({ to: '/facts', search: { q: words || undefined }, replace: true }),
      250,
    );
    return () => clearTimeout(timer);
  }, [words, q, go]);
  return (
    <Page
      title={t('Facts')}
      intro={t('What Mineness read in the apps of your company. Every fact shows who said it, and where.')}
    >
      <SearchBox value={words} onChange={setWords} label={t('Search by word, person, client or project')} />
      <div className="mt-5">
        {found.error && <Problem error={found.error} again={() => found.refetch()} />}
        {found.data &&
          (found.data.length ? (
            <List facts={found.data} />
          ) : (
            <Empty title={q ? t('Nothing found that you may read') : t('No facts yet')}>
              {q
                ? t('Try another word, or a name.')
                : t('Facts appear here after an admin connects an app and links a channel to your region.')}
            </Empty>
          ))}
      </div>
    </Page>
  );
}

function List({ facts }: { facts: Data[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <Rows>
        {facts.map((m) => (
          <Row
            key={m.id}
            title={<span className="whitespace-normal">{m.content}</span>}
            sub={[m.type, m.entity, m.attribute].join(' · ')}
            onClick={() => setOpen(m.id)}
          >
            <span className="text-sm text-muted max-sm:hidden">{ago(m.changed_at)}</span>
          </Row>
        ))}
      </Rows>
      <Drawer title={t('Fact')} open={!!open} onClose={() => setOpen(null)}>
        {open && <Fact id={open} moved={setOpen} />}
      </Drawer>
    </>
  );
}

function Fact({ id, moved }: { id: string; moved: (id: string) => void }) {
  const [wrong, setWrong] = useState(false);
  return (
    <Load path={`/memories/${id}`}>
      {(m) => {
        const [tone, text] = states[m.status] ?? states.proposed!;
        return (
          <div className="grid gap-7">
            <div>
              <p className="font-read text-xl">{m.content}</p>
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                <Link to="/about/$id" params={{ id: m.entity_id }} className="text-primary underline">
                  {t('Everything about {name}', { name: m.entity })}
                </Link>
                <Chip tone={tone}>{t(text)}</Chip>
                {m.warnings.includes('from_outside') && (
                  <Chip tone="warn">{t('Only said by someone outside the company')}</Chip>
                )}
              </p>
            </div>
            <section>
              <h3 className="mb-3">{t('Where this comes from')}</h3>
              <ul className="grid gap-4">
                {m.evidence.map((e: Data) => (
                  <li key={`${e.link}${e.quote}${e.stance}`} className="flex gap-3">
                    <MessageSquareQuote size={18} aria-hidden className="mt-1 shrink-0 text-muted" />
                    <div className="min-w-0">
                      <blockquote className="font-read break-words">“{e.quote}”</blockquote>
                      <p className="mt-1 text-sm text-muted">
                        {[
                          e.author ?? t('Someone unknown'),
                          e.space,
                          ago(e.said_at),
                          t(stances[e.stance] ?? ''),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      {/^https:\/\//.test(e.link ?? '') && (
                        <a
                          href={e.link}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-sm text-primary underline"
                        >
                          {t('Open in the app')}
                          <ExternalLink size={14} aria-hidden />
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            {m.can_correct &&
              (wrong ? (
                <Move m={m} moved={moved} />
              ) : (
                <div>
                  <Button onClick={() => setWrong(true)}>
                    {t('This is about someone or something else')}
                  </Button>
                </div>
              ))}
          </div>
        );
      }}
    </Load>
  );
}

function Move({ m, moved }: { m: Data; moved: (id: string) => void }) {
  const say = useSay();
  const [to, setTo] = useState('');
  const send = useSend((r) => {
    say(t('Moved, with its sources'));
    moved(r.id);
  });
  return (
    <Form
      send={send}
      label={t('Move')}
      ready={!!to.trim()}
      submit={() => send.mutate({ path: `/memories/${m.id}/move`, body: { to } })}
    >
      <Input
        label={t('What is it about?')}
        hint={t('The full name of the right {type}.', { type: m.type.toLowerCase() })}
        value={to}
        onChange={setTo}
        autoFocus
      />
    </Form>
  );
}

export function Entity() {
  const { id } = useParams({ strict: false }) as Data;
  const q = useQuery(get(`/entities/${id}`));
  const say = useSay();
  const act = useSend();
  const [into, setInto] = useState('');
  if (q.error)
    return (
      <Page title={t('Facts')}>
        <Problem error={q.error} />
      </Page>
    );
  if (!q.data) return null;
  const e = q.data;
  const merge = () =>
    act.mutate(
      { path: `/entities/${into}/merge`, body: { into: id } },
      {
        onSuccess: () => {
          setInto('');
          say(t('Joined. You can undo this here.'));
        },
      },
    );
  return (
    <Page title={e.name} intro={e.type}>
      {act.error && <Problem error={act.error} />}
      <div className="mb-10">
        <List facts={e.memories} />
      </div>
      {e.parts.length > 0 && (
        <Section title={t('Also known as')}>
          <Rows>
            {e.parts.map((p: Data) => (
              <Row key={p.id} title={p.name}>
                {p.can_split && (
                  <Button onClick={() => act.mutate({ path: `/entities/${p.id}/split` })}>
                    {t('Undo, these are different')}
                  </Button>
                )}
              </Row>
            ))}
          </Rows>
        </Section>
      )}
      {e.others.length > 0 && (
        <Section title={t('Is there a second name for the same?')}>
          <div className="flex max-w-lg flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1">
              <Select
                label={t('Name')}
                value={into}
                onChange={setInto}
                options={[['', t('Choose')], ...e.others.map((o: Data): [string, string] => [o.id, o.name])]}
              />
            </div>
            <Button busy={act.isPending} disabled={!into} onClick={merge}>
              {t('Join')}
            </Button>
          </div>
        </Section>
      )}
    </Page>
  );
}
