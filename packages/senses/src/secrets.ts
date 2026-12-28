// Finds passwords, keys and card numbers before anything is saved, and blacks them out.
const known = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[abeoprs]-[\w-]{10,}/g,
  /\b(?:sk|pk|rk)[-_](?:[a-z]+[-_])*[\w-]{16,}/g,
  /\bgh[pousr]_\w{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{16,}/g,
  /\bnpm_\w{30,}/g,
  /\bAIza[\w-]{30,}/g,
  /\bya29\.[\w-]{20,}/g,
  /\bSG\.[\w-]{16,}\.[\w-]{16,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /https:\/\/hooks\.slack\.com\/services\/[\w/]+/g,
];
/** "password: x", "wachtwoord is x", "mot de passe : x". Only the value goes. */
const named =
  /\b(pass(?:word|phrase|wd|code)?|pwd|pin(?:code)?|wachtwoord|toegangscode|mot de passe|mdp|code d'accès|secret|api[ _-]?key|api[ _-]?sleutel|clé api|(?:access|auth|bearer)[ _-]?token|client[ _-]?secret)\b(\s*(?:[:=]|\bis\b(?!\s+(?:not|niet|pas|a|an|the|een|de|het)\b)|\best\b(?!\s+(?:pas|un|une|le|la)\b))\s*)(["'`]?)([^\s"'`]{3,}[^\s"'`.,;:)])\3/gi;
const inAddress = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi;
const card = /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-])/g;
/** Long and random: small and capital letters and digits mixed. */
const random = /(?<![\w/.=&?-])(?=[\w+/=-]*[a-z])(?=[\w+/=-]*[A-Z])(?=[\w+/=-]*\d)[\w+/=-]{32,}(?![\w/])/g;

const hidden = '[removed: secret]';

/** The check digit of a card number. Almost every other long number fails it. */
function isCard(text: string) {
  const digits = text.replace(/\D/g, '');
  if (!/^[2-6]/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

export function hideSecrets(text: string): { text: string; found: number } {
  let found = 0;
  const hide = () => {
    found++;
    return hidden;
  };
  let clean = text;
  for (const pattern of known) clean = clean.replace(pattern, hide);
  clean = clean.replace(inAddress, (_, before, _secret, after) => `${before}${hide()}${after}`);
  clean = clean.replace(named, (all, word, between, quote, value) =>
    value.startsWith('[removed') ? all : `${word}${between}${quote}${hide()}${quote}`,
  );
  clean = clean.replace(card, (n) => (isCard(n) ? hide() : n));
  clean = clean.replace(random, hide);
  return { text: clean, found };
}
