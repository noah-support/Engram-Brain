import pino from 'pino';
import { version } from './product.ts';

/**
 * The technical log. Never pass it text of messages, names or keys: give an ID instead.
 * The fields below are removed as a second line of defence.
 */
export const createLog = (level = 'info') =>
  pino({
    level,
    base: { version },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'text',
        'content',
        'token',
        'password',
        'secret',
        'email',
        'authorization',
        'cookie',
        '*.text',
        '*.content',
        '*.token',
        '*.password',
        '*.secret',
        '*.email',
        '*.authorization',
        '*.cookie',
      ],
      censor: '[removed]',
    },
  });
export type Log = ReturnType<typeof createLog>;
