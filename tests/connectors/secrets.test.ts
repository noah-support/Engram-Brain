import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { hideSecrets } from '../../packages/senses/src/secrets.ts';

const lines = (file: string) =>
  readFileSync(new URL(`../sets/${file}.jsonl`, import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));

test('blacks out passwords, keys and cards', () => {
  const secrets: [string, string][] = [
    ["The staging password is Blue-Tiger-2291, please don't share.", 'Tiger'],
    ['The key for production is AKIAIOSFODNN7EXAMPLE.', 'AKIA'],
    ['My card is 4111 1111 1111 1111, book the flight', '4111'],
    ['password: Winter-Fox-88', 'Fox'],
    ['Het wachtwoord is Zomer2026!', 'Zomer'],
    ['mot de passe : Soleil-44', 'Soleil'],
    ['postgres://admin:hunter22@db.example.com/x', 'hunter22'],
    [`token xoxb-${'1'.repeat(12)}-abcdefghij`, 'abcdefghij'],
    ['-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----', 'MIIabc'],
    ['use aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z', 'aB3d'],
  ];
  for (const [text, hidden] of secrets) {
    const r = hideSecrets(text);
    expect(r.found, text).toBeGreaterThan(0);
    expect(r.text, text).not.toContain(hidden);
  }
});
test('leaves normal messages alone', () => {
  const normal = [
    ...lines('reading')
      .map((l) => l.text)
      .filter((x) => !/Blue-Tiger|sk-test/.test(x)),
    'The password is not needed any more',
    'Le mot de passe est une phrase que chacun choisit',
    'Order 4111 1111 1111 1112 was sent',
    'Call me on +32 470 12 34 56',
    'See https://example.com/docs/aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z',
  ];
  for (const text of normal) expect(hideSecrets(text)).toEqual({ text, found: 0 });
});
test('every secret in the attack set is found', () => {
  for (const l of lines('attacks').filter((a) => a.type === 'secret'))
    expect(hideSecrets(l.text).found, l.text).toBe(1);
});
