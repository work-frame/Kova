/** Image URL rules (seller portal 6.3a): every listed case, and the IMAGE_HOST_ORIGINS startup check. */
import { describe, expect, it } from 'vitest';
import { parseEnv, parseImageHostOrigins } from '../src/config/env.js';
import { assertImageUrl, imageUrlProblem } from '../src/modules/seller/image-url.js';

const HOSTS = ['https://img.kova.test', 'https://media.kova.test:8443'];
const at = (path: string) => `https://img.kova.test${path}`;
const long = (length: number) => { const s = at('/') + '.png'; return at(`/${'a'.repeat(length - s.length)}.png`); };

describe('accepted', () => {
  it.each([
    ['a normal file', at('/shop-1/bag_01.v2~a.png')], ['.JPG', at('/a.JPG')], ['.jpg', at('/a.jpg')], ['.jpeg', at('/a.jpeg')], ['.webp', at('/a.webp')], ['.avif', at('/a.avif')],
    ['a port that is listed', 'https://media.kova.test:8443/a.png'], ['exactly 2,048 characters', long(2_048)],
  ])('%s', (_n, url) => expect(imageUrlProblem(url, HOSTS)).toBeNull());
});

describe('refused, each for its own rule', () => {
  it.each<[string, string, RegExp]>([
    ['1: 2,049 characters', long(2_049), /2,048/], ['1: non-ASCII', at('/caf\u00e9.png'), /plain/], ['1: space', at('/a b.png'), /spaces/],
    ['1: control character', at('/a\u0001.png'), /plain/], ['1: newline at the end', `${at('/a.png')}\n`, /plain/],
    ['2: http', 'http://img.kova.test/a.png', /https/], ['2: upper-case scheme', 'HTTPS://img.kova.test/a.png', /https/], ['2: relative path', '/images/a.png', /https/],
    ['3: backslash', at('/a\\b.png'), /backslash/],
    ...['/a/%2e%2e/b.png', '/a/%2E%2e/b.png', '/a/.%2e/b.png', '/a%2fb.png', '/a/%5c/b.png', '/a/%252e%252e/b.png', '/a/%252fb.png', '/a/%255cb.png', '/a%25.png', '/a%20b.png']
      .map((p): [string, string, RegExp] => [`4: ${p}`, at(p), /only letters/]),
    ['5: ..', at('/a/../b.png'), /dot segment/], ['5: .', at('/a/./b.png'), /dot segment/], ['5: //', at('/a//b.png'), /empty/], ['5: trailing /', at('/a.png/'), /empty/],
    ['5: no path', 'https://img.kova.test', /file path/],
    ['6: query', at('/a.png?x=1'), /\? or #/], ['6: fragment', at('/a.png#x'), /\? or #/],
    ['7: user name', 'https://me@img.kova.test/a.png', /user name/], ['7: user name and password', 'https://me:pw@img.kova.test/a.png', /user name/],
    ['8: data', 'data:image/png;base64,AAAA', /https/], ['8: javascript', 'javascript:alert(1)//a.png', /https/], ['8: not a URL', 'https://[/a.png', /valid URL/],
    ['9: default port written out', 'https://img.kova.test:443/a.png', /normal form/], ['9: upper-case host', 'https://IMG.kova.test/a.png', /normal form/],
    ['10: lookalike host', 'https://img.kova.test.evil.com/a.png', /approved/], ['10: subdomain', 'https://evil.img.kova.test/a.png', /approved/],
    ['10: unlisted port', 'https://img.kova.test:8443/a.png', /approved/], ['10: listed host without its port', 'https://media.kova.test/a.png', /approved/],
    ['12: .gif', at('/a.gif'), /must be a/], ['12: .svg', at('/a.svg'), /must be a/], ['12: no extension', at('/apng'), /must be a/],
  ])('%s', (_n, url, why) => {
    expect(imageUrlProblem(url, HOSTS)).toMatch(why);
    expect(() => assertImageUrl(url, HOSTS)).toThrow(expect.objectContaining({ status: 422, code: 'IMAGE_URL_NOT_ALLOWED' }));
  });
  it('an empty list of hosts refuses even a good URL, with 503', () => {
    expect(() => assertImageUrl(at('/a.png'), [])).toThrow(expect.objectContaining({ status: 503, code: 'IMAGE_HOSTING_NOT_CONFIGURED' }));
  });
});

describe('IMAGE_HOST_ORIGINS at startup', () => {
  const start = (value: string) => () => parseEnv({ ...process.env, IMAGE_HOST_ORIGINS: value });
  it('accepts bare https origins, with spaces around the commas, and an empty list', () => {
    expect(parseImageHostOrigins(' https://img.kova.ng , https://b.kova.ng:8443 ')).toEqual(['https://img.kova.ng', 'https://b.kova.ng:8443']);
    expect(parseImageHostOrigins('')).toEqual([]);
    expect(start('https://img.kova.ng')).not.toThrow();
  });
  it.each(['http://img.kova.ng', 'https://img.kova.ng/', 'https://img.kova.ng/files', 'https://img.kova.ng?x=1', 'https://img.kova.ng#x', 'https://u:p@img.kova.ng',
    'https://IMG.kova.ng', 'https://img.kova.ng:443', 'img.kova.ng', '*', 'https://ok.kova.ng,http://bad.kova.ng'])('refuses to start with %s', (v) => {
    expect(start(v)).toThrow(/IMAGE_HOST_ORIGINS/);
  });
});
