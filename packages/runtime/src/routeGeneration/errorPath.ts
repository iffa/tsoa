import { hash } from 'node:crypto';

/** A path longer than this is shortened. 500 characters hold about 45 levels of `content.$0.`. */
const MAX_LENGTH = 500;
/** Leaves room for the names below a shortened path. */
export const KEPT_LENGTH = 250;

/**
 * The path itself, or its start and a hash of all of it when it is too long. The hash keeps two paths that start the same
 * apart, because a second error under the same path replaces the first. It reads UTF-16, since UTF-8 turns every lone
 * surrogate into the same character.
 */
export function shortenPath(path: string): string {
  if (path.length <= MAX_LENGTH) {
    return path;
  }
  return `${path.slice(0, KEPT_LENGTH)}...${hash('sha256', Buffer.from(path, 'utf16le'), 'base64url')}`;
}
