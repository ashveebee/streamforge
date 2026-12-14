import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { digestAuthorization, digestChallenge, parseChallenges } from '../server/lib/digestAuth.js';

const params = (h: string) => Object.fromEntries([...h.replace(/^Digest /, '').matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|[^,\s]*)/g)].map((m) => [m[1], m[2]!.replace(/^"|"$/g, '')]));

describe('digest auth', () => {
  const req = { method: 'GET', uri: '/dir/index.html', username: 'Mufasa', password: 'Circle of Life', nc: 1, cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ' };
  test('parses several challenges, quoted commas and escapes', () => {
    assert.deepEqual(parseChallenges('Basic realm="a, b", Digest realm="r\\"q", nonce=abc, qop="auth,auth-int", Negotiate xyz=='), [
      { scheme: 'basic', params: { realm: 'a, b' } },
      { scheme: 'digest', params: { realm: 'r"q', nonce: 'abc', qop: 'auth,auth-int' } },
      { scheme: 'negotiate', params: { xyz: '=' } },
    ]);
  });

  test('reads an unquoted qop list', () => {
    const c = digestChallenge('Digest realm="r", qop=auth-int,auth, nonce="abc", Basic realm="r"');
    assert.equal(c?.nonce, 'abc');
    assert.equal(c?.qop, 'auth');
  });

  test('keeps the -sess session key for the life of a nonce', () => {
    const c = digestChallenge('Digest realm="r", nonce="n", qop="auth", algorithm=MD5-sess')!;
    const a = params(digestAuthorization(c, { ...req, nc: 1, cnonce: 'x' }));
    const b = params(digestAuthorization(c, { ...req, nc: 2, cnonce: 'x' }));
    assert.equal(a.cnonce, b.cnonce);
    assert.notEqual(a.response, b.response);
  });

  test('sends a username outside Latin-1 in its extended form', () => {
    const h = digestAuthorization(digestChallenge('Digest realm="r", nonce="n"')!, { ...req, username: 'админ' });
    assert.match(h, /username\*=UTF-8''%D0%B0%D0%B4%D0%BC%D0%B8%D0%BD,/);
    assert.doesNotMatch(h, /username="/);
  });

  test('picks SHA-256 over MD5 and skips what it cannot answer', () => {
    const c = digestChallenge('Digest realm="r", nonce="1", algorithm=MD5, qop="auth", Digest realm="r", nonce="2", algorithm=SHA-256, qop="auth"');
    assert.equal(c?.algorithm, 'SHA-256');
    assert.equal(c?.nonce, '2');
    assert.equal(digestChallenge('Basic realm="r"'), undefined);
    assert.equal(digestChallenge('Digest realm="r", nonce="1", qop="auth-int"'), undefined);
    assert.equal(digestChallenge('Digest realm="r", nonce="1", algorithm=SHA-512-256'), undefined);
    assert.equal(digestChallenge(null), undefined);
    assert.equal(digestChallenge('Digest realm="r", nonce="1"')?.qop, undefined);
    assert.equal(digestChallenge('Digest realm="r", nonce="1", stale=TRUE')?.stale, true);
  });

  // The examples in RFC 7616 §3.9.1.
  const rfc = 'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=%ALG%, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"';

  test('answers the RFC 7616 MD5 example', () => {
    const h = digestAuthorization(digestChallenge(rfc.replace('%ALG%', 'MD5'))!, req);
    const p = params(h);
    assert.equal(p.response, '8ca523f5e9506fed4657c9700eebdbec');
    assert.equal(p.nc, '00000001');
    assert.equal(p.qop, 'auth');
    assert.equal(p.opaque, 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS');
  });

  test('answers the RFC 7616 SHA-256 example', () => {
    const p = params(digestAuthorization(digestChallenge(rfc.replace('%ALG%', 'SHA-256'))!, req));
    assert.equal(p.response, '753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1');
    assert.equal(p.algorithm, 'SHA-256');
  });

  test('answers an RFC 2069 server that offers no qop', () => {
    const p = params(digestAuthorization(digestChallenge('Digest realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093"')!, { ...req, username: 'Mufasa', password: 'Circle Of Life', uri: '/dir/index.html' }));
    assert.equal(p.response, '670fd8c2df070c60b045671b8b24ff02');
    assert.equal(p.nc, undefined);
    assert.equal(p.cnonce, undefined);
  });
});
