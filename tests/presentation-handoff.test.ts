// Copyright (c) 2026 OpenAgenet contributors
//
// Initial author: JINLIANG XU
// Email: jlxufly@gmail.com

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  COMMUNITY_PRESENTATION_CAPABILITIES, communityExplainPresentationResult,
  communityPresentCredentials, communityRequestPresentation, OanSkill
} from '../src/index.js';

const intent = {
  credentialTypes: ['OANResourceRegistrationCredential'], purpose: 'protected-resource-invocation',
  peerDid: 'did:oan:test:peer', operation: 'tasks/send', protocol: 'a2a' as const,
  sessionRef: 'session-1', routeRef: 'route-1', vpMode: 'required' as const,
};

test('presentation handoff sends only public intent and returns an allowlisted summary', async () => {
  const calls: Array<{ name: string; input: unknown }> = [];
  const backend = {
    capabilities: { ...COMMUNITY_PRESENTATION_CAPABILITIES, workflow: true, modes: ['disabled', 'optional', 'required'] as const },
    async call(name: string, input: unknown) {
      calls.push({ name, input });
      return {
        status: 'requested', requestRef: 'request-1', credentialTypes: intent.credentialTypes,
        issuers: ['did:oan:test:issuer'], claimsSummary: { role: 'registered-agent' },
        challenge: 'must-not-escape', proofValue: 'must-not-escape', verifiableCredential: [{ privateKey: 'must-not-escape' }],
      };
    },
  };
  const skill = new OanSkill({}, { presentationBackend: backend });
  const result = await skill.requestPresentation(intent);
  assert.equal(result.ok, true);
  assert.equal(result.data.status, 'requested');
  assert.equal(result.data.requestRef, 'request-1');
  assert(!JSON.stringify(result).includes('must-not-escape'));
  assert.deepEqual(calls, [{ name: 'presentation.request', input: intent }]);
});

test('explicit ML-DSA-44 selection is passed only to a capable trusted backend', async () => {
  const calls: unknown[] = [];
  const backend = {
    capabilities: {
      ...COMMUNITY_PRESENTATION_CAPABILITIES,
      workflow: true,
      modes: ['required'] as const,
      cryptosuites: ['eddsa-jcs-2022', 'mldsa44-jcs-2024'] as const,
    },
    async call(_name: string, input: unknown) { calls.push(input); return { status: 'requested' }; },
  };
  const selected = { ...intent, cryptosuite: 'mldsa44-jcs-2024' as const };
  assert.equal((await communityRequestPresentation(selected, backend)).ok, true);
  assert.deepEqual(calls, [selected]);

  const unsupported = {
    ...backend,
    capabilities: { ...backend.capabilities, cryptosuites: ['eddsa-jcs-2022'] as const },
  };
  const rejected = await communityRequestPresentation(selected, unsupported);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.data.errorCode, 'vp_profile_unsupported');

  const explained = await communityExplainPresentationResult({
    receiptRef: 'receipt-ml', requestRef: 'request-ml', purpose: intent.purpose,
    peerDid: intent.peerDid, operation: intent.operation, protocol: intent.protocol,
    sessionRef: intent.sessionRef, vpMode: 'required', cryptosuite: 'mldsa44-jcs-2024',
  }, backend);
  assert.equal(explained.ok, true);
  assert.equal((calls.at(-1) as { cryptosuite?: string }).cryptosuite, 'mldsa44-jcs-2024');
});

test('host-only material and complete credentials are rejected before signing', async () => {
  const calls: string[] = [];
  const backend = {
    capabilities: { ...COMMUNITY_PRESENTATION_CAPABILITIES, workflow: true, modes: ['required'] as const },
    async call(name: string) { calls.push(name); return { status: 'created' }; },
  };
  for (const injected of [
    { privateKey: 'x' }, { challenge: 'x' }, { proofValue: 'x' }, { keyRef: 'x' },
    { credential: { id: 'vc' } }, { presentation: { id: 'vp' } }, { callerId: 'forged' },
  ]) {
    const result = await communityRequestPresentation({ ...intent, ...injected } as any, backend);
    assert.equal(result.ok, false);
  }
  assert.deepEqual(calls, []);
});

test('policy refusal remains explicit and the trusted backend performs no signing', async () => {
  let handoffCalls = 0;
  let signingCalls = 0;
  const backend = {
    capabilities: { ...COMMUNITY_PRESENTATION_CAPABILITIES, workflow: true, modes: ['required'] as const },
    async call(name: string) {
      if (name === 'presentation.present') handoffCalls++;
      throw { code: 'presentation_consent_denied' };
    },
  };
  const result = await communityPresentCredentials({ ...intent, requestRef: 'request-1' }, backend);
  assert.equal(result.ok, false);
  assert.equal(result.data.errorCode, 'presentation_consent_denied');
  assert.equal(handoffCalls, 1);
  assert.equal(signingCalls, 0);
});

test('optional and required modes negotiate an old runtime without false verification', async () => {
  const optional = await communityRequestPresentation({ ...intent, vpMode: 'optional' });
  assert.equal(optional.ok, true);
  assert.deepEqual(optional.data, { status: 'degraded', errorCode: 'presentation_unsupported' });
  const required = await communityRequestPresentation(intent);
  assert.equal(required.ok, false);
  assert.deepEqual(required.data, { status: 'rejected', errorCode: 'presentation_unsupported' });
  assert.notEqual(optional.data.status, 'verified');
});

test('receipt explanation is bound to its request context and exposes no raw VP or proof material', async () => {
  const backend = {
    capabilities: { ...COMMUNITY_PRESENTATION_CAPABILITIES, workflow: true, modes: ['required'] as const },
    async call() { return { status: 'verified', receiptId: 'receipt-1', credentialTypes: ['RegistrationVC'], presentation: { proof: 'secret' } }; },
  };
  const explanation = { receiptRef: 'receipt-1', requestRef: 'request-1', purpose: intent.purpose, peerDid: intent.peerDid,
    operation: intent.operation, protocol: intent.protocol, sessionRef: intent.sessionRef, routeRef: intent.routeRef, vpMode: intent.vpMode };
  const result = await communityExplainPresentationResult(explanation, backend);
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { status: 'verified', receiptId: 'receipt-1', credentialTypes: ['RegistrationVC'] });
  assert.equal((await communityExplainPresentationResult({ ...explanation, sessionRef: '' }, backend)).ok, false);
});

test('backend summaries cannot smuggle credentials, bearer values or secret-shaped claims', async () => {
  const backend = {
    capabilities: { ...COMMUNITY_PRESENTATION_CAPABILITIES, workflow: true, modes: ['required'] as const },
    async call() { return { status: 'verified', receiptId: 'receipt-1', credentialTypes: ['RegistrationVC', '{raw-vc}'],
      claimsSummary: { role: 'agent', token: 'Bearer secret' } }; },
  };
  const explanation = { receiptRef: 'receipt-1', requestRef: 'request-1', purpose: intent.purpose, peerDid: intent.peerDid,
    operation: intent.operation, protocol: intent.protocol, sessionRef: intent.sessionRef, routeRef: intent.routeRef, vpMode: intent.vpMode };
  const result = await communityExplainPresentationResult(explanation, backend);
  assert.equal(result.ok, true);
  assert.equal(result.data.credentialTypes, undefined);
  assert.equal(result.data.claimsSummary, undefined);
  assert(!JSON.stringify(result).includes('Bearer secret'));
});

test('CLI capability probe is disabled by default and does not load identity material', () => {
  const result = spawnSync(process.execPath, ['scripts/oan-community.mjs', 'presentation-capabilities'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.workflow, false);
  assert.deepEqual(parsed.data.modes, ['disabled']);
});

test('CLI request, presentation and explanation use only the trusted presentation host contract', async t => {
  const root = await mkdtemp(join(tmpdir(), 'oan-community-vp-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = join(root, 'presentation-host.mjs');
  await writeFile(host, `
export function createPresentationBackend() {
  return {
    capabilities: { contractVersion: 1, profile: 'oan-vp', workflow: true, modes: ['required'] },
    async call(name, input) {
      if (name === 'presentation.request') return { status: 'requested', requestRef: 'request-cli' };
      if (name === 'presentation.present') return { status: 'sent', requestRef: input.requestRef, receiptId: 'receipt-cli' };
      if (name === 'presentation.result.explain') return { status: 'verified', receiptId: input.receiptRef, credentialTypes: ['RegistrationVC'] };
      throw { code: 'presentation_verification_failed' };
    }
  };
}
`, 'utf8');
  const base = { ...intent };
  const inputs = {
    'request-presentation': base,
    'present-credentials': { ...base, requestRef: 'request-cli' },
    'explain-presentation': { receiptRef: 'receipt-cli', requestRef: 'request-cli', purpose: base.purpose,
      peerDid: base.peerDid, operation: base.operation, protocol: base.protocol, sessionRef: base.sessionRef,
      routeRef: base.routeRef, vpMode: base.vpMode },
  };
  const expected = { 'request-presentation': 'requested', 'present-credentials': 'sent', 'explain-presentation': 'verified' };
  for (const [action, input] of Object.entries(inputs)) {
    const inputPath = join(root, `${action}.json`);
    await writeFile(inputPath, JSON.stringify(input), 'utf8');
    const result = spawnSync(process.execPath, ['scripts/oan-community.mjs', action, '--input', inputPath, '--presentation-host', host], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${action}: ${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.status, expected[action as keyof typeof expected]);
    assert(!JSON.stringify(parsed).match(/challenge|proofValue|privateKey|verifiableCredential/));
  }
});

test('CLI rejects forbidden presentation material before invoking a trusted host', async t => {
  const root = await mkdtemp(join(tmpdir(), 'oan-community-vp-cli-invalid-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputPath = join(root, 'invalid.json');
  await writeFile(inputPath, JSON.stringify({ ...intent, challenge: 'must-not-enter-host' }), 'utf8');
  const result = spawnSync(process.execPath, ['scripts/oan-community.mjs', 'request-presentation', '--input', inputPath], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.data.errorCode, 'presentation_request_invalid');
  assert(!result.stdout.includes('must-not-enter-host'));
});
