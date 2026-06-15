import assert from 'node:assert/strict'
import { test } from 'node:test'

import { roleInTeam, type Principal } from './principal.js'
import { StaticIdentityProvider } from './provider.js'
import {
  UoaIdentityProvider,
  UoaNotWiredError,
  principalFromClaims,
} from './uoa-identity-provider.js'

/** Build an unsigned JWT (header.payload.sig) with the given claims. */
const makeJwt = (claims: Record<string, unknown>): string => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${header}.${payload}.sig`
}

test('principalFromClaims maps SSO claims to a principal', () => {
  const principal = principalFromClaims({
    sub: 'user-42',
    email: 'Ada@Example.com',
    name: 'Ada Lovelace',
    org: 'org-7',
    team: 'team-3',
    roles: ['admin'],
  })
  assert.equal(principal.user, 'user-42')
  assert.equal(principal.email, 'ada@example.com')
  assert.equal(principal.organization, 'org-7')
  assert.equal(principal.team, 'team-3')
  assert.equal(principal.role, 'admin')
  assert.equal(principal.memberships.length, 1)
  assert.equal(roleInTeam(principal, 'team-3'), 'admin')
})

test('principalFromClaims reads an explicit memberships claim', () => {
  const principal = principalFromClaims({
    sub: 'user-1',
    memberships: [
      { team: 'team-a', role: 'owner', org: 'org-1' },
      { team: 'team-b', role: 'guest' },
    ],
  })
  assert.equal(principal.memberships.length, 2)
  assert.equal(roleInTeam(principal, 'team-a'), 'owner')
  assert.equal(roleInTeam(principal, 'team-b'), 'guest')
})

test('principalFromClaims rejects a token with no sub', () => {
  assert.throws(() => principalFromClaims({ email: 'x@y.z' }), /sub claim/)
})

test('UoaIdentityProvider.resolve decodes a token into a principal', async () => {
  const provider = new UoaIdentityProvider()
  const token = makeJwt({ sub: 'user-9', team: 'team-9', roles: ['member'] })
  const principal = await provider.resolve({ token })
  assert.equal(principal.user, 'user-9')
  assert.equal(principal.team, 'team-9')
  assert.equal(principal.role, 'member')
})

test('UoaIdentityProvider.exchangeCode is gated until wired', async () => {
  const provider = new UoaIdentityProvider()
  await assert.rejects(
    () =>
      provider.exchangeCode({
        code: 'c',
        codeVerifier: 'v',
        redirectUri: 'https://app.example.com/cb',
        configUrl: 'https://app.example.com/uoa-config',
      }),
    UoaNotWiredError,
  )
})

test('StaticIdentityProvider returns its fixed principal', async () => {
  const principal: Principal = { user: 'u', memberships: [] }
  const provider = new StaticIdentityProvider(principal)
  assert.deepEqual(await provider.resolve({ token: 'ignored' }), principal)
})
