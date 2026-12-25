# org-rbac-evaluator

Pure, zero-I/O deterministic TypeScript engine for HRIS relationship-based access control (ReBAC) and field-level masking.

## Zero-I/O Boundary

`src/domain/` is strictly isolated from all I/O, HTTP, database, filesystem, and schema-validation dependencies. Only `node:crypto` (for deterministic SHA-256 `decisionId` hashing) and internal `./` domain modules may be imported inside `src/domain/`.

This invariant is enforced automatically by [`test/zero-io-boundary.test.ts`](test/zero-io-boundary.test.ts). Fastify, Swagger, and AWS Lambda packages are declared under `optionalDependencies` so library consumers importing `org-rbac-evaluator` never pull in HTTP or serverless runtime code.

## Architecture

```mermaid
flowchart LR
  Inputs["Actor + OrgGraph + Policy"] --> Evaluator["Zero-I/O Evaluator\n(src/domain/)"]
  Evaluator --> Output["AccessDecision + Redacted Record"]

  subgraph Targets["Four Deployment Targets"]
    Lib["ESM Library\n(org-rbac-evaluator)"]
    Node["Node HTTP Server\n(src/server.ts)"]
    Docker["Node 22 Alpine Container\n(Dockerfile)"]
    Lambda["AWS Lambda Adapter\n(src/lambda.ts)"]
  end

  Evaluator --> Lib
  Evaluator --> Node
  Evaluator --> Docker
  Evaluator --> Lambda
```

### Relationships & Cycle Safety

An actor can hold several relationships to a target at once. `resolveRelationships()` returns all of them, closest first, and the decision reports them in `resolvedRelationships`:

`DIRECT_MANAGER`, `DOTTED_LINE_MANAGER`, `SKIP_LEVEL_MANAGER`, `DEPT_HRBP`

- A rule applies when the actor holds its `relationship`, whatever else they hold. An HRBP who is also a dotted-line manager gets both sets of `ALLOW` rules and is bound by both sets of `DENY` rules.
- Fields granted through any relationship are combined. When one relationship's rule masks a field that another's grants, [field precedence](#field-precedence) decides.
- `SELF` is always the only relationship, so an HRBP or manager gains no extra rights over their own record.
- `PEER` (same manager or department) applies only when none of the above do, and `NONE` only when `PEER` doesn't either. A `PEER` rule therefore never reaches a manager who shares the target's department.
- When a rule sets no `reasonCode`, the default comes from the rule's own relationship. A `*` rule uses the closest one.

Circular `managerId` chains (e.g., `A -> B -> A`) are detected via visited-set traversal, halted safely without stack overflow, and recorded in `auditTrail` under `stage: "CYCLE_DETECTION"`. Links inside a cycle never grant `DIRECT_MANAGER` or `SKIP_LEVEL_MANAGER`, and neither do managers reached through one. Links below the cycle still count.

### Explicit DENY Override

Matched `DENY` rules always override matched `ALLOW` rules at the same or lower `precedence` value, producing `allowed: false` and `reasonCode: "EXPLICIT_DENY_OVERRIDE"`. When a higher `ALLOW` outranks the `DENY`, the action is allowed, but `ALLOW` rules at or below the `DENY`'s precedence still grant no fields.

### Field Precedence

Each field is decided by the `precedence` of the rules that name it (default `0`):

- A field is visible when its highest grant (`allowedFields`) outranks its highest mask (`maskedFields` or `deniedFields`). The mask wins a tie. `*` and parent objects count as grants at their rule's precedence.
- `deniedFields` limits a `DENY` rule to the fields it lists. The action itself is unaffected, and the rule never grants it. A `DENY` rule without `deniedFields` or [`readOnlyFields`](#view-and-edit-rights) blocks the whole action, even if it has `maskedFields`.
- `defaultMaskedFields` have no precedence. Only an `ALLOW` rule that names the field exactly can lift one, and only if no rule's mask on that field ties or outranks it.

For example, an HRBP who is also the target's dotted-line manager sees `baseSalary` here, while other dotted-line managers don't:

```json
[
  {
    "id": "dotted-line-read",
    "effect": "ALLOW",
    "relationship": "DOTTED_LINE_MANAGER",
    "action": "READ_PROFILE",
    "precedence": 20,
    "allowedFields": ["name"],
    "maskedFields": ["baseSalary"]
  },
  {
    "id": "hrbp-read",
    "effect": "ALLOW",
    "relationship": "DEPT_HRBP",
    "action": "READ_PROFILE",
    "precedence": 30,
    "allowedFields": ["baseSalary"]
  }
]
```

To hide a field from someone whatever those rules grant, add a higher `DENY` with `"deniedFields": ["baseSalary"]`.

The decision lists the grants and masks it used in `fieldRules`, and `redactRecord()` applies them at every depth. If you redact records yourself, use `fieldRules` for nested values: `visibleFields` and `maskedFields` can't express a mask that applies under one object but not another. A mask without a `precedence` outranks every grant.

### View and Edit Rights

`allowedFields` lets an actor view fields. To let them change a field too, add it to `editableFields`:

```json
[
  {
    "id": "manager-edit-job",
    "effect": "ALLOW",
    "relationship": "DIRECT_MANAGER",
    "action": "EDIT_JOB_INFO",
    "precedence": 20,
    "allowedFields": ["name", "title", "baseSalary"],
    "editableFields": ["title"]
  },
  {
    "id": "no-executive-title-edits",
    "effect": "DENY",
    "relationship": "*",
    "action": "EDIT_JOB_INFO",
    "precedence": 50,
    "target": { "minLevel": 9 },
    "readOnlyFields": ["title"]
  }
]
```

A direct manager sees all three fields and can change `title`, unless the employee is at level 9 or up. The decision returns the fields they can change in `editableFields`.

- A field is editable only when it is also visible. The two grants can come from different rules.
- `readOnlyFields` blocks edits without hiding the field. On a `DENY` rule it limits the rule to those edits, as `deniedFields` does for viewing.
- [Field precedence](#field-precedence) applies to edits separately. The highest `editableFields` grant must outrank the highest `readOnlyFields`, `maskedFields` or `deniedFields` on that field, and loses a tie.
- A field in `defaultMaskedFields` is editable only when `editableFields` names it exactly, as well as `allowedFields`.
- Edit rights belong to the action being evaluated. `READ_*` actions never return editable fields, so evaluate the action that makes the change, such as `EDIT_JOB_INFO`.

`allowed: true` means the action is allowed, not that every field can be changed. Before saving, check the changes with `findRefusedEdits()`:

```ts
const refused = findRefusedEdits({ record: currentRecord, changes, decision });
if (refused.length > 0) {
  throw new Error(`Not allowed to edit: ${refused.join(', ')}`);
}
```

Pass the current, unredacted record and only the values to change. Nested objects in `changes` must be merged into the record, and any other value replaces what is there. Replacing or clearing an object or list is refused when it holds something the actor can't edit. Keys that contain a dot are always refused.

If you check edits yourself, a field must pass both `fieldRules` and `editRules`, which have the same format.

### Target Conditions

`relationship`, `role` and `actorStatuses` describe the actor. Add `target` to a rule to limit which employees it applies to:

| Condition | Holds when the target |
| --- | --- |
| `roles` | has at least one of these roles |
| `statuses` | has one of these statuses (no `status` counts as `ACTIVE`) |
| `locationIds` | has one of these `locationId` values |
| `minLevel`, `maxLevel` | has a `level` within these limits, inclusive |

Every condition that is set must hold. `level` is an optional integer on each employee, higher being more senior, so map your own grades to numbers.

This policy lets an HRBP read pay in their department, except for employees at level 9 and up:

```json
[
  {
    "id": "hrbp-read-pay",
    "effect": "ALLOW",
    "relationship": "DEPT_HRBP",
    "action": "READ_COMPENSATION",
    "precedence": 20,
    "allowedFields": ["baseSalary"]
  },
  {
    "id": "hrbp-no-executive-pay",
    "effect": "DENY",
    "relationship": "DEPT_HRBP",
    "action": "READ_COMPENSATION",
    "precedence": 50,
    "target": { "minLevel": 9 }
  }
]
```

When the target has no `level`, a rule with a level condition fails closed: an `ALLOW` is skipped and a `DENY` applies. Send `level` for every employee before you add a level `DENY`, or it blocks everyone without one. `maskedFields` on a skipped `ALLOW` don't apply either, so use a `DENY` with `deniedFields` for fields that must stay hidden.

### Fail-Closed Defaults

- An `ALLOW` rule without `allowedFields` grants the action but no fields. Use `["*"]` to grant every unmasked field.
- `allowedFields` never makes a field editable. Only `editableFields` does.
- An `ALLOW` rule applies to a `TERMINATED` actor only when its `actorStatuses` includes `TERMINATED`. `DENY` rules without `actorStatuses` apply to every status.
- `redactRecord()` returns only fields the decision grants. Fields it doesn't mention are redacted or omitted.

### Field Paths

- Grants are case-sensitive and start at the top of the record. `address` grants everything below it, and `address.city` grants only that child. Arrays are transparent, so `dependents.name` applies to every item.
- Masks ignore case and apply at any depth, so `ssn` also masks `SSN` and `dependents.ssn`.
- Naming a default-masked field exactly in `allowedFields` lifts its default mask at every depth that is granted, subject to [field precedence](#field-precedence). `*` or a parent object does not lift it.
- When a grant is `*` and no `requestedFields` are sent, `visibleFields` is `["*"]`, meaning every field that `maskedFields` doesn't cover.
- Dates are kept. Maps, class instances and other non-plain objects are hidden whole.

## Sample Request & Response

### `POST /v1/access/evaluate` Request

```json
{
  "orgChart": [
    {
      "employeeId": "emp-mgr",
      "departmentId": "engineering",
      "locationId": "us-sf",
      "managerId": null,
      "roles": ["EMPLOYEE", "MANAGER"],
      "status": "ACTIVE"
    },
    {
      "employeeId": "emp-ic",
      "departmentId": "engineering",
      "locationId": "us-sf",
      "managerId": "emp-mgr",
      "roles": ["EMPLOYEE"],
      "status": "ACTIVE"
    }
  ],
  "policy": {
    "policyId": "hris-core-rebac",
    "version": "2026.1",
    "defaultMaskedFields": ["ssn", "bankAccount", "baseSalary"],
    "rules": [
      {
        "id": "direct-mgr-approve-pto",
        "effect": "ALLOW",
        "relationship": "DIRECT_MANAGER",
        "role": "MANAGER",
        "action": "APPROVE_TIME_OFF",
        "precedence": 20,
        "allowedFields": ["employeeId", "ptoBalance"],
        "maskedFields": ["ssn", "baseSalary", "bankAccount"],
        "reasonCode": "DIRECT_REPORT_GRANT"
      }
    ]
  },
  "actorId": "emp-mgr",
  "targetId": "emp-ic",
  "action": "APPROVE_TIME_OFF",
  "requestedFields": ["employeeId", "ptoBalance", "ssn"]
}
```

### `200 OK` Response (`AccessDecision`)

```json
{
  "decisionId": "5a8f9b7e1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f",
  "allowed": true,
  "resolvedRelationships": ["DIRECT_MANAGER"],
  "reasonCode": "DIRECT_REPORT_GRANT",
  "visibleFields": ["employeeId", "ptoBalance"],
  "maskedFields": ["bankAccount", "baseSalary", "ssn"],
  "editableFields": [],
  "fieldRules": {
    "grants": [
      { "field": "employeeId", "precedence": 20 },
      { "field": "ptoBalance", "precedence": 20 }
    ],
    "masks": [{ "field": "bankAccount" }, { "field": "baseSalary" }, { "field": "ssn" }]
  },
  "editRules": {
    "grants": [],
    "masks": [{ "field": "bankAccount" }, { "field": "baseSalary" }, { "field": "ssn" }]
  },
  "auditTrail": [
    {
      "step": 1,
      "stage": "GRAPH_RESOLUTION",
      "matched": true,
      "reason": "Actor 'emp-mgr' is the direct managerId of 'emp-ic'; resolved relationship to DIRECT_MANAGER."
    },
    {
      "step": 2,
      "stage": "RULE_EVALUATION",
      "ruleId": "direct-mgr-approve-pto",
      "effect": "ALLOW",
      "matched": true,
      "reason": "Matched ALLOW rule 'direct-mgr-approve-pto' (precedence=20) for relationship='DIRECT_MANAGER', action='APPROVE_TIME_OFF'."
    },
    {
      "step": 3,
      "stage": "FIELD_RESOLUTION",
      "ruleId": "direct-mgr-approve-pto",
      "effect": "ALLOW",
      "matched": true,
      "reason": "Resolved 2 visible field(s) and 3 masked field(s), 0 of the visible field(s) editable."
    },
    {
      "step": 4,
      "stage": "FINAL_DECISION",
      "ruleId": "direct-mgr-approve-pto",
      "effect": "ALLOW",
      "matched": true,
      "reason": "Access granted by rule 'direct-mgr-approve-pto' with reasonCode='DIRECT_REPORT_GRANT'."
    }
  ]
}
```

## Upgrading from 1.x to 2.0

- `resolvedRelationship` in the decision is now `resolvedRelationships`, a list that is never empty. `resolveRelationship()` is now `resolveRelationships()` and returns `relationships`. The endpoint path is still `/v1/access/evaluate`.
- Actors who hold several relationships now match rules for all of them, so they can gain access or be denied where they weren't before. Check policies for `DEPT_HRBP` rules that also reach managers.
- `precedence` now applies to fields. A mask used to hide a field whatever its precedence, so a grant with a higher precedence, including `*`, can now show a field that a lower rule masks. Raise the mask's precedence, or use a `DENY` with `deniedFields`, where the field must stay hidden.
- `redactRecord()` reads `decision.fieldRules`, which is new in the response, instead of `visibleFields` and `maskedFields`. Editing those two lists no longer changes what it returns.
- `allowedFields` now grants viewing only. If you treated `visibleFields` as the fields an `EDIT_JOB_INFO` or other write decision lets someone change, add `editableFields` to those rules and read `editableFields` from the decision. `editableFields` and `editRules` are new in the response.
- Access now fails closed as described in [Fail-Closed Defaults](#fail-closed-defaults) and [Field Paths](#field-paths). `ALLOW` rules need `allowedFields` to show fields, and need `actorStatuses` to include `TERMINATED` to cover former employees.

## Four Deployment Targets

### 1. Importable ESM Library

```ts
import { evaluateAccess, findRefusedEdits, redactRecord } from 'org-rbac-evaluator';
import { EvaluateAccessRequestSchema } from 'org-rbac-evaluator/schemas';

const decision = evaluateAccess({ orgChart, policy, actorId, targetId, action, requestedFields });
const safeRecord = redactRecord({ record: employeeRecord, decision });
const refusedPaths = findRefusedEdits({ record: employeeRecord, changes, decision });
```

### 2. Standalone Node Server

```bash
npm run build
PORT=3000 ENABLE_DOCS=true npm start
```

Endpoints:
- `GET /health`
- `POST /v1/access/evaluate`
- `GET /docs` (Swagger UI) and `GET /docs/json` (OpenAPI 3.1.0), disabled when `ENABLE_DOCS=false`

#### Request limits

`MAX_EMPLOYEES` sets the most employees accepted in one request's `orgChart`. The default is 10,000. When calling `buildApp()` directly, pass `maxEmployees` instead.

| Limit | Default | How it follows `MAX_EMPLOYEES` |
| --- | --- | --- |
| Employees in `orgChart` | 10,000 | Equal to it |
| Request body | about 6.2 MB | 1 MiB plus 512 bytes per employee |
| Entries in any other list | 10,000 | Equal to it, never below 10,000 |
| Entries across all lists | 100,000 | 10 times the limit above |

Requests over the body limit get a `413`. Requests over the other limits get a `400`. The limits apply to the HTTP API only, not to the library or `EvaluateAccessRequestSchema`.

### 3. Docker Container (Node 22 Alpine)

```bash
docker build -t org-rbac-evaluator:latest .
docker run --rm -p 3000:3000 -e ENABLE_DOCS=true org-rbac-evaluator:latest
```

### 4. AWS Lambda Adapter

```bash
npm run build
# Configure Lambda handler to: dist/lambda.handler
```

`src/lambda.ts` lazily initializes and caches `awsLambdaFastify(buildApp({ logger: false, enableDocs: false }))` across warm invocations.

`MAX_EMPLOYEES` applies here too, but Lambda caps a synchronous request payload at 6 MB, so raising it doesn't let larger requests through.

## Local Development

```bash
npm ci
npm run typecheck
npm test
npm run build
```
