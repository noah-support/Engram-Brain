import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

/** A company login for tests. In a browser it shows a list of people to sign in as. */
export async function companyLogin() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { asked: Record<string, string>; person: Record<string, unknown> }>();
  let nonceOverride: string | undefined;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, base);
    const send = (body: unknown) =>
      res.setHeader('content-type', 'application/json').end(JSON.stringify(body));
    if (url.pathname === '/.well-known/openid-configuration')
      return send({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    if (url.pathname === '/jwks') return send({ keys: [jwk] });
    if (url.pathname === '/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const found = codes.get(new URLSearchParams(body).get('code') ?? '');
      if (!found)
        return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"invalid_grant"}');
      const { asked, person } = found;
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({ nonce: nonceOverride ?? asked.nonce, auth_time: now, ...person })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(base)
        .setAudience(asked.client_id!)
        .setIssuedAt(now)
        .setExpirationTime(now + 300)
        .sign(privateKey);
      return send({ access_token: 'x', token_type: 'Bearer', expires_in: 300, id_token: idToken });
    }
    if (url.pathname === '/authorize') {
      const asked = Object.fromEntries(url.searchParams);
      const as = asked.as;
      if (!as) {
        const people = ['ann', 'bob', 'cas', 'eve'].map(
          (n) =>
            `<p><a href="${req.url!.replaceAll('&', '&amp;').replaceAll('"', '')}&amp;as=${n}">${n}</a></p>`,
        );
        return res
          .setHeader('content-type', 'text/html')
          .end(`<h1>Company login for tests</h1>${people.join('')}`);
      }
      const code = crypto.randomUUID();
      codes.set(code, {
        asked,
        person: {
          sub: `id-${as}`,
          email: `${as}@example.com`,
          email_verified: true,
          name: `${as[0]!.toUpperCase()}${as.slice(1)} Example`,
        },
      });
      return res
        .writeHead(302, { location: `${asked.redirect_uri}?code=${code}&state=${asked.state}` })
        .end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    /** What happens in the browser at the company login. Gives the address people come back to. */
    approve(address: string, person: Record<string, unknown>) {
      const asked = Object.fromEntries(new URL(address).searchParams);
      const code = crypto.randomUUID();
      codes.set(code, { asked, person });
      return `/auth/callback?code=${code}&state=${asked.state}`;
    },
    asked: (address: string) => Object.fromEntries(new URL(address).searchParams),
    useNonce: (value?: string) => {
      nonceOverride = value;
    },
    stop: () => new Promise((done) => server.close(done)),
  };
}
