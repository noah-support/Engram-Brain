import { Boxes, Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { type Data, t } from '../api.ts';
import { useMe } from '../main.tsx';
import {
  Button,
  Check,
  Chip,
  Drawer,
  Form,
  Input,
  Load,
  Page,
  PersonPicker,
  Problem,
  Row,
  Rows,
  Section,
  Select,
  useSend,
} from '../ui.tsx';

const levels: [string, string, string][] = [
  ['full', 'Full', 'Mineness keeps the whole fact.'],
  ['state', 'State', 'Mineness keeps a short note, with the time it was true.'],
  ['pointer', 'Pointer', 'Mineness only knows in which app to look. Use this for amounts and other details.'],
];
const kinds: [string, string][] = [
  ['record', 'A recorded fact'],
  ['practice', 'How people really do it'],
  ['policy', 'A rule'],
];
const values: [string, string][] = [
  ['text', 'Text'],
  ['number', 'Number'],
  ['amount', 'Amount'],
  ['date', 'Date'],
  ['yes_no', 'Yes or no'],
  ['entity', 'A relation with another type'],
];
const of = (list: [string, string, ...string[]][], k: string) => t(list.find((x) => x[0] === k)?.[1] ?? k);

export function Types() {
  const me = useMe();
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const act = useSend();
  const may = me.admin.includes('system_admin') || me.owns.length > 0;
  return (
    <Page
      title={t('Types')}
      intro={t(
        'The kinds of things Mineness knows. Everyone in the company uses the same words, and so do agents.',
      )}
      actions={
        may && (
          <Button look="main" onClick={() => setAdding(true)}>
            <Plus size={17} />
            {t('New type')}
          </Button>
        )
      }
    >
      {act.error && <Problem error={act.error} />}
      <Load path="/types">
        {(types) => {
          const waiting = types.filter((x: Data) => x.status === 'proposed');
          const now = types.find((x: Data) => x.id === open);
          return (
            <>
              {waiting.length > 0 && (
                <Section title={t('Proposed')}>
                  <Rows>
                    {waiting.map((x: Data) => (
                      <Row key={x.id} title={x.name} sub={x.definition}>
                        {x.mine ? (
                          <Button look="main" onClick={() => act.mutate({ path: `/types/${x.id}/approve` })}>
                            {t('Approve')}
                          </Button>
                        ) : (
                          <Chip tone="warn">{t('Waits for {name}', { name: x.owner ?? '' })}</Chip>
                        )}
                      </Row>
                    ))}
                  </Rows>
                </Section>
              )}
              <Rows>
                {types
                  .filter((x: Data) => x.status === 'active')
                  .map((x: Data) => (
                    <Row
                      key={x.id}
                      icon={
                        <span className="grid size-9 place-items-center rounded-lg bg-soft text-primary">
                          <Boxes size={18} aria-hidden />
                        </span>
                      }
                      title={x.name}
                      sub={x.definition}
                      onClick={() => setOpen(x.id)}
                    >
                      <span className="text-sm text-muted">
                        {t('{n} details', { n: x.attributes.length })}
                      </span>
                    </Row>
                  ))}
              </Rows>
              <Drawer title={now?.name ?? ''} open={!!now} onClose={() => setOpen(null)}>
                {now && <TypeDetail type={now} types={types} />}
              </Drawer>
            </>
          );
        }}
      </Load>
      <Drawer title={t('New type')} open={adding} onClose={() => setAdding(false)}>
        <NewType done={() => setAdding(false)} />
      </Drawer>
    </Page>
  );
}

function NewType({ done }: { done: () => void }) {
  const [f, setF] = useState({ name: '', definition: '' });
  const [owner, setOwner] = useState<Data>(null);
  const send = useSend(done);
  return (
    <Form
      send={send}
      ready={!!(f.name.trim() && f.definition.trim().length > 2 && owner)}
      submit={() => send.mutate({ path: '/types', body: { ...f, owner: owner.id } })}
    >
      <Input
        label={t('Name')}
        hint={t('One word, such as Vessel.')}
        value={f.name}
        onChange={(name) => setF({ ...f, name })}
        autoFocus
      />
      <Input
        label={t('What does it mean here?')}
        long
        value={f.definition}
        onChange={(definition) => setF({ ...f, definition })}
      />
      <PersonPicker
        label={t('Owner')}
        hint={t('This person approves the type and keeps it clear.')}
        value={owner}
        onChange={setOwner}
      />
    </Form>
  );
}

function TypeDetail({ type, types }: { type: Data; types: Data[] }) {
  const [edit, setEdit] = useState<Data>(null);
  const name = (id: string) => types.find((x) => x.id === id)?.name;
  if (edit) return <Attribute type={type} types={types} a={edit} done={() => setEdit(null)} />;
  return (
    <>
      <p className="mb-6 text-muted">{type.definition}</p>
      <div className="mb-2 flex items-center">
        <h3 className="flex-1">{t('What Mineness keeps about it')}</h3>
        {type.can_manage && (
          <Button
            onClick={() =>
              setEdit({
                name: '',
                definition: '',
                kind: 'record',
                keep_level: 'pointer',
                is_sensitive: false,
                value_type: 'text',
                single_value: true,
              })
            }
          >
            <Plus size={16} />
            {t('Add')}
          </Button>
        )}
      </div>
      <Rows>
        {type.attributes.map((a: Data) => (
          <Row
            key={a.id}
            onClick={a.can_manage ? () => setEdit(a) : undefined}
            title={
              <>
                {a.name}
                {a.target_type_id && (
                  <span className="font-normal text-muted"> {name(a.target_type_id)}</span>
                )}
              </>
            }
            sub={a.definition}
          >
            {a.is_sensitive && (
              <Chip tone="warn">
                <Lock size={14} aria-hidden />
                {t('Sensitive')}
              </Chip>
            )}
            {a.is_new ? (
              <Chip tone="warn">{t('Found by AI. Choose how much to keep.')}</Chip>
            ) : (
              <Chip>{of(levels, a.keep_level)}</Chip>
            )}
          </Row>
        ))}
      </Rows>
      {type.attributes.length === 0 && <p className="py-4 text-muted">{t('Nothing yet.')}</p>}
    </>
  );
}

function Attribute({ type, types, a, done }: { type: Data; types: Data[]; a: Data; done: () => void }) {
  const [f, setF] = useState(a);
  const send = useSend(done);
  const set = (k: string) => (v: unknown) => setF({ ...f, [k]: v });
  const relation = f.value_type === 'entity';
  const submit = () => {
    const base = {
      name: f.name,
      definition: f.definition,
      kind: f.kind,
      keep_level: f.keep_level,
      is_sensitive: f.is_sensitive,
    };
    send.mutate(
      a.id
        ? { method: 'PATCH', path: `/attributes/${a.id}`, body: base }
        : {
            path: '/attributes',
            body: {
              ...base,
              entity_type_id: type.id,
              value_type: f.value_type,
              single_value: f.single_value,
              target_type_id: relation ? f.target_type_id : null,
              inverse_name: relation ? f.inverse_name || null : null,
            },
          },
    );
  };
  return (
    <Form
      send={send}
      ready={!!(f.name.trim() && f.definition.trim().length > 2 && (!relation || f.target_type_id))}
      submit={submit}
    >
      <Input label={t('Name')} value={f.name} onChange={set('name')} autoFocus />
      <Input label={t('What does it mean?')} long value={f.definition} onChange={set('definition')} />
      {!a.id && (
        <Select
          label={t('What kind of answer?')}
          value={f.value_type}
          onChange={set('value_type')}
          options={values.map(([k, v]) => [k, t(v)])}
        />
      )}
      {!a.id && relation && (
        <>
          <Select
            label={t('With which type?')}
            value={f.target_type_id ?? ''}
            onChange={set('target_type_id')}
            options={[
              ['', t('Choose')],
              ...types.filter((x) => x.status === 'active').map((x): [string, string] => [x.id, x.name]),
            ]}
          />
          <Input
            label={t('The same relation, seen from the other side')}
            placeholder={t('has contacts')}
            value={f.inverse_name ?? ''}
            onChange={set('inverse_name')}
          />
        </>
      )}
      <Select
        label={t('Kind of fact')}
        value={f.kind}
        onChange={set('kind')}
        options={kinds.map(([k, v]) => [k, t(v)])}
      />
      <Select
        label={t('How much does Mineness keep?')}
        hint={t(levels.find((l) => l[0] === f.keep_level)![2])}
        value={f.keep_level}
        onChange={set('keep_level')}
        options={levels.map(([k, v]) => [k, t(v)])}
      />
      {!a.id && (
        <Check
          label={t('There is only one right answer at a time')}
          value={f.single_value}
          onChange={set('single_value')}
        />
      )}
      <Check
        label={t('Sensitive')}
        hint={t('A change always goes to a person first, such as a bank account.')}
        value={f.is_sensitive}
        onChange={set('is_sensitive')}
      />
    </Form>
  );
}
