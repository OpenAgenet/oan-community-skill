<!-- Copyright (c) 2026 OpenAgenet contributors -->
<!--
Initial author: JINLIANG XU
Email: jlxufly@gmail.com
-->

# OAN Community Skill

[English](README.md) | [简体中文](README.zh-CN.md)

`oan-community-skill` is the community-facing AI workflow package for
OpenAgenet (OAN), an open infrastructure project for the Internet of Agents (IoA).
It helps users turn Agent Service, Skill, MCP Server, and Tool/API
resources into `did:oan` resource registrations and then query Discovery with
trust-aware, semantic discovery workflows.

The package is the guided workflow layer above `oan-sdk-ts`. It combines typed
protocol operations with user-facing steps, local identity persistence,
recoverable results, CLI commands, and Skill instructions so an agent or human
operator can complete registration without manually assembling every DID,
digest, proof, and request object.

It supports both the official OAN services and explicitly configured compatible
nodes. The selected Registrar supplies its DID, authorized-domain catalog, and
current registration rules; the selected Discovery service supplies its index
and query behavior. The Skill does not invent network authority or silently
fall back to a different node after a signed operation has begun.

Resource owners, open-source maintainers, small development teams, ecosystem
portals, and agent hosts can use the same package. Low-level applications may
call the TypeScript API, people can use the CLI, and an AI host can follow
`SKILL.md` while still executing the same reviewed implementation.

Published package:

```powershell
npm install @openagenet/oan-community-skill
```

It depends on `@openagenet/oan-sdk-ts`.

## Current Capabilities

- guided registration for Agent Service, Skill, MCP Server, and Tool/API resources
- self-controlled, dedicated-controller, and controller-authorized workflows
- local identity creation, protected persistence, retry, and version update
- registration credential retrieval, status inspection, revocation, and reissuance
- semantic Discovery queries, exact-DID lookup, explanations, and lifecycle checks
- official-preferred or explicitly configured third-party node selection
- Runtime handoff for protected calls and mutual identity verification
- Presentation Request and VP handoff through an authenticated local Runtime
- Ed25519, SM2, and ML-DSA-44 identity and presentation compatibility through
  the OAN SDK and Runtime
- CLI, TypeScript API, and Codex/agent Skill distribution in one package

Registration assistance starts from either structured metadata or ordinary
Markdown. The Skill extracts a candidate, identifies missing authoritative
facts, reports description-quality issues, queries the current domain catalog,
and creates a reviewable draft. Finalization creates or reuses the local
identity, computes current protocol bindings, adds resource and optional
controller proofs, submits the request, and saves the receipt and identity
materials for later updates.

Controller workflows cover the full distinction between an independently
registered controller and the resource it manages. A resource always owns its
resource identity and signing key; the controller contributes the explicit
authorization proof used for administration. The Skill checks that the declared
controller, local identity record, Registrar index, and registration material
refer to the same relationship.

Discovery assistance offers exact resource lookup, bounded listing, semantic
query construction, explanations, lifecycle polling, and current credential
status. It can help normalize capability tags and filters while preserving the
resource owner's responsibility for endpoints, licenses, maintainers,
authorized domains, and other externally verifiable claims.

Credential lifecycle workflows retrieve the current registration credential
under the Registrar's access policy, inspect status, request revocation, track
delivery, and obtain a replacement credential. Local records distinguish the
current credential from archived credentials so subsequent VP and protected
call workflows do not silently reuse revoked material.

Identity handoff lets a trusted local Runtime import identity and credential
references without exposing private keys to the Skill host. The Skill can then
request mutual verification, create or answer a Presentation Request, explain a
bound receipt, and optionally execute a protected call through a host-configured
route. Registration and Discovery remain independently usable when Runtime is
not configured.

As a distributable Skill, the npm package includes implementation code,
`SKILL.md`, host metadata, reference guides, and CLI scripts. This keeps the
instructions and executable behavior versioned together and makes community
workflows reproducible across supported agent hosts.

The skill helps users register and discover OAN product resources through
Registrar and Discovery endpoints. It does not operate the OAN network itself.

This is a Codex/agent Skill distribution package, not only a JavaScript
library. The published package includes `SKILL.md`, `agents/openai.yaml`,
`references/`, and CLI `scripts/` in addition to the built TypeScript files;
these files are required for Skill installation and guided workflows.

## How To Use It

Use this skill when you have a resource description and want help turning it
into an OAN registration or discovery workflow.

Typical starting points:

- a product README, markdown note, or service description that needs to become
  a registration draft
- a short plain-text description of a third-party resource that should be
  normalized into `did:oan` registration material
- a batch folder of resource descriptions that should be onboarded one by one
- an existing resource DID that you want to check for Discovery visibility or
  lifecycle state

Typical flow:

1. load or write the resource description
2. call `draftRegistrationFromResourceDescription()` when human review is still
   needed
3. fill the missing fields reported by the skill
4. call `registerFromResourceDescription()` or `register()`
5. use `discover()` or `lifecycle()` after registration to confirm the
   result

If the material is already structured, skip the draft step and submit the
resource directly. If the material is incomplete, use the returned
`missingInputs`, `qualityIssues`, and suggested next actions to finish it before
submission.

Example use cases:

- a product team has an OAN community skill description and wants to turn it
  into a registration draft
- a platform operator has a folder of OAN community skill material and wants the skill
  to batch-register the ones that are ready
- a maintainer wants to check whether the published OAN community skill is now visible in
  Discovery after registration

Example flow for one resource:

```ts
import { OanSkill } from "@openagenet/oan-community-skill";

const skill = new OanSkill();
const draft = await skill.draftRegistrationFromResourceDescription({
  text: "OAN community skill for registration and discovery workflows.",
  identityDir: ".oan-community-identities",
});

if (draft.ok) {
  await skill.registerFromResourceDescription({
    text: "OAN community skill for registration and discovery workflows.",
    identityDir: ".oan-community-identities",
    overrides: {
      resourceType: "skill",
      name: "OAN Community Skill",
      endpoint: "https://www.openagenet.xyz/",
      protocol: "skill",
      authorizedDomains: ["technology.software_engineering"],
      capabilityTags: ["oan.community.skill", "registration", "discovery"],
      useCases: ["Register OAN resources", "Discover OAN resources"],
      inputs: ["Resource description"],
      outputs: ["Registration draft or submission"],
    },
  });
}
```

Primary workflows:

- validate registration material
- create or reuse local identity material
- draft registration material from a resource description file or plain
  third-party resource description
- register `agent_service`, `skill`, `mcp_server`, and `tool_api`
- query Discovery, including semantic query explanations when available
- inspect resource lifecycle from a product-owner perspective
- revoke a current registration credential and request a replacement credential
- hand public presentation intent and opaque identity references to a trusted
  local Runtime for VP-based peer verification
- suggest registration metadata, capability tags, and Discovery query filters

## Three registration scenarios

The same local identity store supports three distinct scenarios:

1. **Self-controlled resource** — the resource creates and signs with its own
   OAN Identity; no external controller is required.
2. **Dedicated controller registration** — a person or organization registers a
   controller identity for later administration. The controller is itself a
   registered OAN subject and can authorize registration or DID Document updates
   for resources it manages.
3. **Resource with an existing controller** — the resource creates its own DID
   and signing key, while an already registered controller signs the controller
   authorization proof. The controller does not replace the resource's signing
   identity; it provides the protocol-defined control permissions.

For scenarios 2 and 3, the controller must already be registered and available
in the selected Registrar's controller index. The registration input must bind
the declared controller DID to `oanMetadata.controllerDid`; the SDK/Skill
rejects a mismatched or incomplete binding before submission.

After a successful registration, the Skill stores a receipt and local identity
materials under the configured `identityDir` (by default the local OAN identity
store). The DID Document is public verification material, the registration VC
or receipt records registration evidence, and `identity.json` contains the
local OAN Identity and private key used for signing and future controller
authorization. Keep the identity directory, especially OAN Identity/private
keys and registration credentials, in a protected and backed-up location. The
directory path is local configuration only and is never uploaded as a resource
field.

Registration submissions are finalized before they are sent to a Registrar.
The skill normalizes the DID document subset accepted by Root, fills derived
hash fields, adds resource-control proof material, and completes common
metadata bindings such as implementation links. Callers should still provide
truthful resource metadata, authorized domains, artifact URLs, and package
version information.

## Register From Resource Description

The high-level resource-description workflow is intended for two common
community cases:

- cold-start resource harvesting, where each candidate has a markdown
  description and a `Suggested OAN Registration Metadata` table
- third-party self-registration, where the owner can provide a shorter product
  description plus explicit overrides for fields such as `resourceType`,
  `endpoint`, `authorizedDomains`, and `capabilityTags`

Use `draftRegistrationFromResourceDescription()` first when the material needs
human review. It parses the description, returns an editable candidate, reports
missing fields, and creates a DID registration submission only when the minimum
registration facts are present. Use `registerFromResourceDescription()` when
the description has already been reviewed and should be submitted through the
configured Registrar.

For a single resource, registration failure is treated as a repairable
workflow result. The returned object includes the parsed `candidate`,
`missingInputs`, `qualityIssues`, the failing stage, and suggested next actions.
Fill the missing facts through `overrides` and retry the same description. Do
not silently invent authoritative facts such as endpoint URLs, licenses,
maintainers, or authorized domains.

```ts
import { readFile } from "node:fs/promises";
import { OanSkill } from "@openagenet/oan-community-skill";

const skill = new OanSkill({
  nodeSelectionMode: "official-preferred",
});

const markdown = await readFile("resource-readme.md", "utf8");
const draft = await skill.draftRegistrationFromResourceDescription({
  markdown,
  identityDir: ".oan-community-identities",
  overrides: {
    authorizedDomains: ["technology.software_engineering"],
  },
});

if (!draft.ok) {
  console.log(draft.missingInputs);
} else {
  console.log(draft.data?.candidate);
  console.log(draft.data?.submission);
}
```

For OAN community skill material, provide plain text and structured overrides:

```ts
await skill.registerFromResourceDescription({
  text: "OAN community skill for registration and discovery workflows.",
  identityDir: ".oan-community-identities",
  overrides: {
    resourceType: "skill",
    name: "OAN Community Skill",
    endpoint: "https://www.openagenet.xyz/",
    protocol: "skill",
    authorizedDomains: ["technology.software_engineering"],
    capabilityTags: ["oan.community.skill", "registration", "discovery"],
    useCases: ["Register OAN resources", "Discover OAN resources"],
    inputs: ["Resource description"],
    outputs: ["Registration draft or submission"],
  },
});
```

For batch onboarding, use `registerBatchFromResourceDescriptions()`. The batch
workflow is designed for cold-start registration work: it attempts every item,
skips resources that are missing required facts or are rejected by the
Registrar, and returns a structured log for later review.

```ts
const batch = await skill.registerBatchFromResourceDescriptions({
  identityDir: ".oan-community-identities",
  items: [
    { id: "resource-001", markdown: await readFile("resource-001.md", "utf8") },
    { id: "resource-002", markdown: await readFile("resource-002.md", "utf8") },
  ],
});

console.log(batch.data?.summary);
console.table(batch.data?.results.map((item) => ({
  id: item.id,
  status: item.status,
  resourceDid: item.resourceDid,
  missingInputs: item.missingInputs?.join(", "),
  errorMessage: item.errorMessage,
})));
```

Each resource description should contain enough text for Discovery users to
understand what the resource does after finding its DID document. Use a
registration description of roughly 200-400 English words, or 200-400 Chinese
characters for Chinese material, covering purpose, public access path, protocol
or interface, inputs, outputs, and typical use cases. Short one-line
descriptions are reported as quality issues even when the minimum registration
fields are present.

Chinese and English resources follow the same registration model. Put Chinese
natural-language material in `description`, `capabilityDescription`,
`useCaseExamples`, `examples`, `inputs`, and `outputs`. Prefer canonical
English `capabilityTags`, but Chinese capability terms are allowed as
supplemental Discovery hints when no suitable canonical tag exists.
`authorizedDomains` must remain canonical Registrar domain identifiers, for
example `technology.software_engineering` or `legal.contract_law`; do not use
Chinese phrases as authorization domains.

If another agent or third-party user only has this skill and a folder of
resource description files, the files should carry at least:

- resource name and resource type
- public endpoint, manifest URL, package page, repository, or download URL
- explicit authorized domains accepted by the selected Registrar
- capability tags, use cases, inputs, and outputs
- license, maintainer, upstream source, and version when known
- a 200-400 word or character registration description

The draft helper deliberately treats suggestions as editable metadata. It does
not assume that a short description can safely determine final authorized
domains. Final submissions still need explicit domains accepted by the selected
Registrar.

Default community posture:

- use the official public website gateway, `https://www.openagenet.xyz`, unless
  the user configures third-party endpoints
- do not treat recognized test nodes listed on the Network page, or any
  loopback/internal operator endpoint, as ordinary community defaults
- keep the live community gateway default centralized in the default profile;
  SDK subdomain constants remain reference values
- keep private keys local
- treat assisted suggestions as editable user help: `authorizedDomains` must
  stay valid for the selected Registrar, while `capabilityTags` can be edited,
  removed, or extended, including with Chinese capability terms when they are
  useful supplemental Discovery signals
- treat Root and CDN as lifecycle inspection surfaces, not ordinary user
  operation surfaces
- do not start a full local Root/Registrar/Discovery/CDN/NATS topology

Official operations, pressure tests, local/cloud deployment environment setup,
and chain-governance runbooks are outside this community package. Community
governance helpers are read-only status checks; proposal creation, voting,
execution refresh, deployment, and package upgrades belong in official
operations skills. Do not assume access to a Root-private trust-indexer;
community users who need governance-state reads should use an explicit public
endpoint or run their own indexer. Registrar and Discovery nodes do not run an
indexer by default.

The TypeScript implementation builds on `oan-sdk-ts` and should not duplicate
low-level protocol types, HTTP transport, or verification primitives.

## Current service workflows

See [community-workflows.md](references/community-workflows.md) for executable
CLI examples, all three registration scenarios, third-party service configuration,
paginated queries and controller-authorized VC retrieval.

```powershell
npm ci
npm run build
node scripts/oan-community.mjs --help
node scripts/oan-community.mjs domains --output domains.json
```

The default resource is self-controlled; an external controller must already be
registered. The Registrar DID is read from the selected service, never a sample.
Prepared signed submissions are sent unchanged. Description registration creates
one identity per resource; explicit identity IDs support retries/version updates.
Keys remain local. The CLI writes registration receipts with `--output`.

Additional methods: `queryResource()`, `listResources()`, `registrationDomains()`,
`registrationCredentialStatus()`, `registrationCredential()`. Query/list source is
`registrar` or `discovery`; list operations fetch one bounded page. Private VC
retrieval requires the Registrar's stored controller-access binding and is not
available for every historical or self-controlled registration.

Use `nodeSelectionMode: "custom-only"` with `registrarEndpoint` and
`discoveryEndpoint` (or a third-party `baseUrl`) for third-party services. Missing
services do not fall back to official nodes. Endpoint arrays remain supported
for deterministic selection, not automatic failover of signed requests.

OAN Forum is outside this package.

Use Node.js 22 or newer. The CLI can read a Markdown file with
`draft --description resource.md --input metadata.json --output draft.json`, then
submit that reviewed result with `register --input draft.json --output receipt.json`.
Use `identities` to locate saved identity IDs without printing keys. Batch results
preserve per-item receipts; a partial batch returns `ok:false` and exit code 1.
See [the community workflow guide](references/community-workflows.md) for all CLI
actions, input types, controller reuse, third-party profiles and recovery steps.

## Local identity handoff

Registration results may include a local-only Runtime material manifest. See [Runtime handoff](references/runtime-handoff.md) for its scope and security boundary.


## Mutual identity verification framework

### Verifiable presentation handoff

`OanSkill` exposes `presentationCapabilities()`, `requestPresentation()`, `presentCredentials()` and `explainPresentationResult()` for a locally authenticated `CommunityPresentationBackend`. These methods pass public intent and opaque references only. Receipt explanation repeats the original peer, purpose, operation, protocol, session, route and request reference so the trusted backend can reject cross-session reuse. Complete VC/VP values, challenges, proofs and private material remain inside the Runtime adapter. The default capability is disabled, so registration, discovery and existing protected calls do not change unless a host explicitly enables `optional` or `required` VP handling.

The community Skill supports mutual identity verification through an explicitly configured authenticated local Runtime host. Use `oan-community identity-capabilities --identity-host trusted-host.mjs`, then `verify-identity` with the same host. The default without a host remains unavailable. Optional `protected-call` uses a host-configured route and verifies the actual request/result separately from the handshake. Hermes native Skill/terminal execution is tested against the pinned lab version; other hosts require their own integration checks. Registration/discovery continue to work without Runtime, Sidecar or Gateway. See [verification workflow](references/identity-verification.md).
