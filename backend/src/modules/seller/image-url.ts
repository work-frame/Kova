import { AppError } from '../../shared/errors.js';

/**
 * Image URL rule (seller portal 6.3a). The checks on the raw text run before any parsing, so nothing can be normalised
 * away first; then the text must equal the parser's own form, and its origin must be exactly one of the allowed ones.
 * The server never opens the URL. Returns why the URL is refused, or null.
 */
export function imageUrlProblem(input: string, origins: readonly string[]): string | null {
  if (input.length > 2_048) return 'The image address is longer than 2,048 characters.';                         // 1
  if (!/^[\x21-\x7e]+$/.test(input)) return 'The image address may contain only plain characters, with no spaces.'; // 1
  if (!input.startsWith('https://')) return 'The image address must start with https://.';                       // 2
  if (input.includes('\\')) return 'The image address may not contain a backslash.';                             // 3
  if (/[?#]/.test(input)) return 'The image address may not contain ? or #.';                                    // 6
  const rest = input.slice('https://'.length);
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? '' : rest.slice(slash);
  if (authority.includes('@')) return 'The image address may not contain a user name.';                          // 7
  const pathProblem = checkPath(path);                                                                           // 4, 5
  if (pathProblem) return pathProblem;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return 'The image address is not a valid URL.';                                                              // 8
  }
  if (url.protocol !== 'https:' || url.username || url.password) return 'The image address must be a plain https URL.'; // 8
  if (url.href !== input) return 'The image address is not in its normal form.';                                 // 9
  if (!origins.includes(url.origin)) return 'Images must come from an approved KOVA image host.';                // 10
  const parsedProblem = checkPath(url.pathname);                                                                 // 11
  if (parsedProblem) return parsedProblem;
  if (!/\.(jpg|jpeg|png|webp|avif)$/i.test(url.pathname)) return 'The image must be a .jpg, .jpeg, .png, .webp or .avif file.'; // 12
  return null;
}

/** Rules 4 and 5: allowed characters only (no %), no `.` or `..` segment, no empty segment */
function checkPath(path: string): string | null {
  if (!path.startsWith('/')) return 'The image address needs a file path.';
  if (!/^[A-Za-z0-9\-_.~/]*$/.test(path)) return 'The image path may use only letters, digits and - _ . ~ /.';
  const segments = path.slice(1).split('/');
  if (segments.some((p) => p === '' || p === '.' || p === '..')) return 'The image path has an empty or dot segment.';
  return null;
}

export const imageHostingNotConfigured = () =>
  new AppError(503, 'IMAGE_HOSTING_NOT_CONFIGURED', 'Image hosting is not set up yet, so images cannot be saved.');

/** Throws 503 when no image host is configured, 422 IMAGE_URL_NOT_ALLOWED when a rule fails */
export function assertImageUrl(url: string, origins: readonly string[], field = 'url'): void {
  if (!origins.length) throw imageHostingNotConfigured();
  const problem = imageUrlProblem(url, origins);
  if (problem) throw new AppError(422, 'IMAGE_URL_NOT_ALLOWED', problem, { [field]: problem });
}
