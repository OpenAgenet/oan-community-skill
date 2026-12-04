// Copyright (c) 2026 OpenAgenet contributors
// Initial author: JINLIANG XU
// Email: jlxufly@gmail.com

export type CommunityVpMode = 'disabled' | 'optional' | 'required';
export type CommunityPresentationProtocol = 'a2a' | 'mcp' | 'hermes' | 'http';

export interface CommunityPresentationCapabilities {
  contractVersion: 1;
  profile: 'oan-vp';
  workflow: boolean;
  modes: readonly CommunityVpMode[];
  cryptosuites?: readonly ('eddsa-jcs-2022' | 'oan-sm2-sm3-jcs-2026' | 'mldsa44-jcs-2024')[];
}

export const COMMUNITY_PRESENTATION_CAPABILITIES: CommunityPresentationCapabilities = Object.freeze({
  contractVersion: 1,
  profile: 'oan-vp',
  workflow: false,
  modes: Object.freeze(['disabled'] as const),
});

export interface CommunityPresentationBackend {
  capabilities: CommunityPresentationCapabilities;
  call(name: string, input: unknown): Promise<unknown>;
}

export interface CommunityPresentationIntent {
  credentialTypes: string[];
  purpose: string;
  peerDid: string;
  operation: string;
  protocol: CommunityPresentationProtocol;
  sessionRef: string;
  routeRef?: string;
  vpMode?: CommunityVpMode;
  cryptosuite?: 'eddsa-jcs-2022' | 'oan-sm2-sm3-jcs-2026' | 'mldsa44-jcs-2024';
}

export interface CommunityPresentCredentialsIntent extends CommunityPresentationIntent {
  requestRef: string;
}

export interface CommunityPresentationExplanationInput {
  receiptRef: string;
  requestRef: string;
  purpose: string;
  peerDid: string;
  operation: string;
  protocol: CommunityPresentationProtocol;
  sessionRef: string;
  routeRef?: string;
  vpMode: Exclude<CommunityVpMode, 'disabled'>;
  cryptosuite?: 'eddsa-jcs-2022' | 'oan-sm2-sm3-jcs-2026' | 'mldsa44-jcs-2024';
}

type SafePresentationResult = {
  status: 'requested' | 'created' | 'sent' | 'verified' | 'rejected' | 'unsupported' | 'degraded';
  credentialTypes?: string[];
  issuers?: string[];
  claimsSummary?: Record<string, string | number | boolean | null>;
  errorCode?: string;
  receiptId?: string;
  requestRef?: string;
};

const intentKeys = new Set(['credentialTypes', 'purpose', 'peerDid', 'operation', 'protocol', 'sessionRef', 'routeRef', 'vpMode', 'cryptosuite']);
const forbiddenKey = /^(?:privateKey.*|secretKey|seed|proofValue|challenge|token|authorization|keyRef|identityDir|identityPath|callerId|tenantId|credential|credentials|verifiableCredential|presentation|verifiablePresentation)$/i;
const didPattern = /^did:[a-z0-9]+:[^\s]{1,240}$/i;
const refPattern = /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,255}$/;
const statuses = new Set<SafePresentationResult['status']>(['requested', 'created', 'sent', 'verified', 'rejected', 'unsupported', 'degraded']);
const secretSummaryKey = /(?:private|secret|token|authorization|challenge|proof|credential|presentation|keyref)/i;
const secretSummaryValue = /^(?:bearer\s+|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const publicErrors = new Set([
  'presentation_backend_unavailable', 'presentation_unsupported', 'presentation_mode_disabled',
  'presentation_policy_denied', 'presentation_consent_denied', 'presentation_request_expired',
  'presentation_request_invalid', 'presentation_verification_failed', 'credential_unavailable',
  'credential_revoked', 'credential_expired', 'delegation_scope_denied', 'runtime_timeout',
  'vp_profile_unsupported', 'vp_policy_denied', 'vp_consent_required', 'vp_request_expired',
  'vp_credential_missing', 'vp_credential_invalid', 'vp_credential_revoked', 'vp_credential_expired',
  'vp_credential_status_unknown', 'vp_issuer_untrusted', 'vp_governance_rejected',
  'vp_holder_relationship_invalid', 'vp_request_binding_mismatch', 'vp_receipt_binding_mismatch',
  'vp_receipt_expired', 'vp_receipt_unknown', 'vp_replay_detected', 'vp_malformed', 'vp_too_large',
  'vp_trust_freshness_invalid', 'vp_trust_http_error', 'vp_issuer_authorization_time_invalid',
]);

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateText(value: unknown, maximum = 256): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum;
}

function validateIntent(input: unknown, extraKeys: readonly string[] = []): input is CommunityPresentationIntent {
  if (!object(input)) return false;
  const allowed = new Set([...intentKeys, ...extraKeys]);
  if (Object.keys(input).some(key => !allowed.has(key) || forbiddenKey.test(key))) return false;
  if (!Array.isArray(input.credentialTypes) || input.credentialTypes.length < 1 || input.credentialTypes.length > 16
    || input.credentialTypes.some(type => !validateText(type, 128) || !/^[A-Za-z][A-Za-z0-9._:-]*$/.test(type))) return false;
  if (!validateText(input.purpose) || !validateText(input.operation) || !validateText(input.sessionRef)
    || !didPattern.test(String(input.peerDid))) return false;
  if (!['a2a', 'mcp', 'hermes', 'http'].includes(String(input.protocol))) return false;
  if (input.routeRef !== undefined && (!validateText(input.routeRef) || !refPattern.test(input.routeRef as string))) return false;
  if (input.vpMode !== undefined && !['disabled', 'optional', 'required'].includes(String(input.vpMode))) return false;
  if (input.cryptosuite !== undefined
    && !['eddsa-jcs-2022', 'oan-sm2-sm3-jcs-2026', 'mldsa44-jcs-2024'].includes(String(input.cryptosuite))) return false;
  return true;
}

function capabilityResult(mode: CommunityVpMode, backend?: CommunityPresentationBackend): SafePresentationResult | undefined {
  if (mode === 'disabled') return { status: 'degraded', errorCode: 'presentation_mode_disabled' };
  const capabilities = backend?.capabilities;
  const supported = capabilities?.contractVersion === 1 && capabilities.profile === 'oan-vp'
    && capabilities.workflow === true && capabilities.modes.includes(mode);
  if (supported) return undefined;
  return mode === 'optional'
    ? { status: 'degraded', errorCode: 'presentation_unsupported' }
    : { status: 'rejected', errorCode: 'presentation_unsupported' };
}

function safeError(error: unknown): string {
  const value = (error as { code?: unknown })?.code ?? (error as { message?: unknown })?.message;
  return typeof value === 'string' && publicErrors.has(value) ? value : 'presentation_verification_failed';
}

function safeStringArray(value: unknown, did = false): string[] | undefined {
  if (!Array.isArray(value) || value.length > 32 || value.some(item => !validateText(item, 256) || (did && !didPattern.test(item)))) return undefined;
  return [...value];
}

function safeCredentialTypes(value: unknown): string[] | undefined {
  const result = safeStringArray(value);
  return result?.every(item => /^[A-Za-z][A-Za-z0-9._:-]*$/.test(item)) ? result : undefined;
}

function sanitizeResult(value: unknown): SafePresentationResult {
  if (!object(value) || !statuses.has(value.status as SafePresentationResult['status'])) {
    return { status: 'rejected', errorCode: 'presentation_verification_failed' };
  }
  const output: SafePresentationResult = { status: value.status as SafePresentationResult['status'] };
  const credentialTypes = safeCredentialTypes(value.credentialTypes);
  const issuers = safeStringArray(value.issuers, true);
  if (credentialTypes) output.credentialTypes = credentialTypes;
  if (issuers) output.issuers = issuers;
  if (typeof value.errorCode === 'string' && publicErrors.has(value.errorCode)) output.errorCode = value.errorCode;
  if (validateText(value.receiptId) && refPattern.test(value.receiptId)) output.receiptId = value.receiptId;
  if (validateText(value.requestRef) && refPattern.test(value.requestRef)) output.requestRef = value.requestRef;
  if (object(value.claimsSummary)) {
    const entries = Object.entries(value.claimsSummary);
    if (entries.length <= 32 && entries.every(([key, child]) => /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/.test(key) && !secretSummaryKey.test(key)
      && (child === null || ['string', 'number', 'boolean'].includes(typeof child))
      && (typeof child !== 'string' || (child.length <= 256 && !secretSummaryValue.test(child))))) output.claimsSummary = structuredClone(value.claimsSummary) as SafePresentationResult['claimsSummary'];
  }
  return output;
}

async function callPresentation(name: string, input: CommunityPresentationIntent | CommunityPresentCredentialsIntent, backend?: CommunityPresentationBackend) {
  const mode = input.vpMode ?? 'required';
  const unavailable = capabilityResult(mode, backend);
  if (unavailable) return { ok: mode === 'optional', data: unavailable } as const;
  if (input.cryptosuite && !backend?.capabilities.cryptosuites?.includes(input.cryptosuite)) {
    return { ok: false as const, data: { status: 'rejected' as const, errorCode: 'vp_profile_unsupported' } };
  }
  try {
    return { ok: true as const, data: sanitizeResult(await backend!.call(name, structuredClone(input))) };
  } catch (error) {
    return { ok: false as const, data: { status: 'rejected' as const, errorCode: safeError(error) } };
  }
}

export function communityRequestPresentation(input: CommunityPresentationIntent, backend?: CommunityPresentationBackend) {
  if (!validateIntent(input)) return Promise.resolve({ ok: false as const, data: { status: 'rejected' as const, errorCode: 'presentation_request_invalid' } });
  return callPresentation('presentation.request', input, backend);
}

export function communityPresentCredentials(input: CommunityPresentCredentialsIntent, backend?: CommunityPresentationBackend) {
  if (!validateIntent(input, ['requestRef']) || !validateText(input.requestRef) || !refPattern.test(input.requestRef)) {
    return Promise.resolve({ ok: false as const, data: { status: 'rejected' as const, errorCode: 'presentation_request_invalid' } });
  }
  return callPresentation('presentation.present', input, backend);
}

export async function communityExplainPresentationResult(input: CommunityPresentationExplanationInput, backend?: CommunityPresentationBackend) {
  if (!object(input) || Object.keys(input).some(key => !['receiptRef', 'requestRef', 'purpose', 'peerDid', 'operation', 'protocol', 'sessionRef', 'routeRef', 'vpMode', 'cryptosuite'].includes(key))
    || !validateText(input.receiptRef) || !refPattern.test(input.receiptRef)
    || !validateText(input.requestRef) || !refPattern.test(input.requestRef)
    || !validateText(input.purpose) || !didPattern.test(String(input.peerDid))
    || !validateText(input.operation) || !['a2a', 'mcp', 'hermes', 'http'].includes(String(input.protocol))
    || !validateText(input.sessionRef) || (input.routeRef !== undefined && (!validateText(input.routeRef) || !refPattern.test(input.routeRef)))
    || !['optional', 'required'].includes(String(input.vpMode))
    || (input.cryptosuite !== undefined
      && !['eddsa-jcs-2022', 'oan-sm2-sm3-jcs-2026', 'mldsa44-jcs-2024'].includes(String(input.cryptosuite)))) {
    return { ok: false as const, data: { status: 'rejected' as const, errorCode: 'presentation_request_invalid' } };
  }
  const unavailable = capabilityResult(input.vpMode, backend);
  if (unavailable) return { ok: false as const, data: unavailable };
  if (input.cryptosuite && !backend?.capabilities.cryptosuites?.includes(input.cryptosuite)) {
    return { ok: false as const, data: { status: 'rejected' as const, errorCode: 'vp_profile_unsupported' } };
  }
  try {
    return { ok: true as const, data: sanitizeResult(await backend!.call('presentation.result.explain', structuredClone(input))) };
  } catch (error) {
    return { ok: false as const, data: { status: 'rejected' as const, errorCode: safeError(error) } };
  }
}
