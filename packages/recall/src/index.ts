import type { Tx } from '@engram/brainstem';

export const dashboard = (tx: Tx, region: string | null) => tx.value('select recall.dashboard($1)', [region]);
export const notifications = (tx: Tx) =>
  tx.rows(
    'select id, kind, subject_id, created_at, read_at from brainstem.notification order by created_at desc limit 50',
  );
export const markRead = (tx: Tx) =>
  tx.rows('update brainstem.notification set read_at = now() where read_at is null');
