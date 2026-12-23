export type {
  JsonScalar,
  JsonValue,
  JsonObject,
  ComponentNode,
  ContentItem,
  DocumentModel,
} from "./core/types.ts";
export { isComponentNode } from "./core/types.ts";

export type { Diagnostic, DiagnosticCode, SourceSpan, Result } from "./core/diagnostics.ts";
export { DiagnosticError, ok, err } from "./core/diagnostics.ts";

export type {
  AdditionalPolicy,
  ComponentSchema,
  ContentMode,
  PropertySchema,
  SchemaProfile,
  ValueType,
} from "./core/schema.ts";
export { getComponentSchema } from "./core/schema.ts";
export type {
  ComponentDefinition,
  DocumentSchemaDefinition,
  JsonSchema,
} from "./core/schema-definition.ts";
export { SUPPORTED_KEYWORDS, SCHEMA_LIMITS } from "./core/schema-definition.ts";
export { defineDocumentSchema } from "./core/schema-document.ts";
export type {
  LegacyComponentSchema,
  LegacyPropertySchema,
  LegacySchemaProfile,
} from "./core/schema-legacy.ts";
export { migrateLegacySchema, registerSchema } from "./core/schema-legacy.ts";

export { normalizeComponentProps, deepEqual } from "./core/normalize.ts";
export type { EditableDocument, EditableNode, MutableJsonValue } from "./core/json-copy.ts";
export { editableCopy } from "./core/json-copy.ts";
export { attributeNameToProperty } from "./core/naming.ts";

export { parseDocument, parseFragment, parseMultiRoot } from "./core/parser.ts";
export { serializeDocument, serializeFragment } from "./core/serializer.ts";
export { parsePinnedSource, readPinnedSource, serializePinnedSource } from "./core/source-file.ts";

export {
  decodeDocumentJson,
  normalizeDocument,
  validateDocument,
  DOCUMENT_LIMITS,
} from "./core/document-check.ts";
export { validateTable } from "./core/validate.ts";
export type { Located } from "./core/address.ts";
export { findNodeById } from "./core/address.ts";

export type { Table, TableNode } from "./core/table.ts";
export {
  toTable,
  fromTable,
  createAllocator,
  children,
  textOf,
  ROOT_ID,
  TEXT_TAG,
} from "./core/table.ts";
export type { PropPath } from "./core/json-path.ts";

export type { Change, ChangeKind, Origin, SubtreeRecord } from "./core/change.ts";
export {
  CHANGE_KINDS,
  invertChange,
  invertChanges,
  compareOrigin,
  OPERATION_FORMAT,
} from "./core/change.ts";
export { canonicalJson, decodeChanges, DecodeError } from "./core/change-codec.ts";
export { applyChanges } from "./core/apply.ts";
export { ApplyError } from "./core/staging.ts";
export type { ApplyErrorCode } from "./core/staging.ts";
export type { TransformConflict, TransformConflictCode, Transformed } from "./core/transform.ts";
export { transformPair, rebase, isConflict, TransformLimitError } from "./core/transform.ts";
export { compose } from "./core/compose.ts";
export type { AuthoredBy, NodeSpec } from "./core/builder.ts";
export { ChangeBuilder } from "./core/builder.ts";
export type { OccurrenceLookup } from "./core/builder-rich.ts";
export {
  wrapText,
  wrapTextRange,
  unwrap,
  splitContainer,
  mergeContainers,
  findOccurrence,
} from "./core/builder-rich.ts";
export { diffToChanges, previewDiff } from "./core/diff.ts";
export { textHunks } from "./core/diff-text.ts";
export type { TextDiffFallback, TextHunk } from "./core/diff-text.ts";

export type { RequestId, AllocatorState, AllocatorStore } from "./core/identity.ts";
export {
  SequenceAllocator,
  IdentityError,
  isReplicaId,
  requestKey,
  MAX_SEQUENCE,
} from "./core/identity.ts";
export type {
  Outcome,
  RequestMeta,
  RequestEnvelope,
  TransitionEvent,
  ReceiptEvent,
  ServerEvent,
  ProtocolErrorCode,
} from "./core/protocol.ts";
export { CONTROL_PROFILE, ProtocolError, decodeRequest, fingerprint } from "./core/protocol.ts";
export type {
  AuthorityState,
  AuthorityOptions,
  Authorizer,
  Decision,
  DecisionRecord,
  Prepared,
  Principal,
} from "./core/authority.ts";
export { Authority, StaleDecisionError, recordOf } from "./core/authority.ts";
export type { CandidateDiagnostic, CandidateValidator } from "./core/invariants.ts";
export { previewCandidate, schemaValidator } from "./core/invariants.ts";
export type { CheckpointBundle } from "./core/checkpoint.ts";
export {
  exportCheckpoint,
  importCheckpoint,
  restoreAuthority,
  CHECKPOINT_FORMAT,
} from "./core/checkpoint.ts";
export { SnapshotError } from "./core/snapshot-rows.ts";
export type { Bootstrap, JoinOptions, SessionStore } from "./core/join.ts";
export {
  BOOTSTRAP_FORMAT,
  beginJoin,
  bootstrapFromCheckpoint,
  captureBootstrap,
  joinClient,
  readBootstrap,
} from "./core/join.ts";
export type { ParticipantViewArtifact } from "./core/participant-view.ts";
export { readParticipantView } from "./core/participant-view.ts";
export type {
  CheckpointPublication,
  DurableStore,
  HostedTransitionGap,
  StoredHistory,
} from "./core/host.ts";
export { AuthorityHost, StaleOwnerError } from "./core/host.ts";

export type { ClientOptions, ClientSession, ClientStatus, TransactResult } from "./core/client.ts";
export type { HistoryStatus, SchemaRef } from "./core/client-types.ts";
export { Client } from "./core/client.ts";
export type { PendingEntry, RetainedIntent, RetainedStatus } from "./core/client-queue.ts";
export { previewUndo } from "./core/client-undo.ts";
export type { UndoAvailability, UndoResult } from "./core/client-undo.ts";
export type { GroupRecord, Handle, HistoryExport } from "./core/history.ts";
export type {
  CoalescingPolicy,
  EditShape,
  GroupingContext,
  HistoryPolicy,
  UnsentCoalescingContext,
} from "./core/grouping.ts";
export { typingHistoryPolicy, conservativeCoalescing, noCoalescing } from "./core/grouping.ts";
export type {
  CommitCause,
  DocumentSnapshot,
  DocumentStore,
  ModelCommit,
  StatusEvent,
} from "./core/store.ts";
export type { ChangeSummary } from "./core/summary.ts";
export type {
  Anchor,
  AnchorResult,
  TextSegment,
  TextSelection,
  TextSelectionResult,
} from "./core/anchors.ts";
export {
  mapAnchor,
  mapAnchorFrom,
  anchoredContent,
  anchoredText,
  mapTextSelection,
} from "./core/anchors.ts";
export type {
  Proposal,
  ProposalRead,
  ProposalReadReview,
  ProposalRebase,
  TransitionSource,
} from "./core/proposal.ts";
export {
  captureProposalReads,
  proposeEdit,
  proposeScopedEdit,
  rebaseProposal,
  reviewProposal,
} from "./core/proposal.ts";

export type { AsyncState, DerivationContext, Scheduler } from "./runtime/derived.ts";
export { DerivedGraph, DependencyCycleError } from "./runtime/derived.ts";
export type { ProjectedInstance, ProjectionOptions } from "./runtime/projection.ts";
export { ClassProjection } from "./runtime/projection.ts";
export type { Selector } from "./runtime/selector.ts";
export { createSelector } from "./runtime/selector.ts";

export type { Budget, ProviderId, ProviderProfile } from "./core/provider-profiles.ts";
export { PROVIDER_PROFILES } from "./core/provider-profiles.ts";
export type { ProviderExport } from "./core/provider-export.ts";
export { exportComponentProperties, exportDocument } from "./core/provider-export.ts";
export type { ProviderResponse } from "./core/provider-decode.ts";
export { decodeProviderOutput, decodeProviderResponse } from "./core/provider-decode.ts";
export { encodeProviderOutput } from "./core/provider-encode.ts";

export {
  PUBLIC_REGION,
  regionOwner,
  projectTable,
  RestrictedAuthority,
} from "./core/visibility.ts";
export type { ActionHandler, RestrictedDecision } from "./core/visibility.ts";

export { compositionComponents, CompositionError } from "./composition/native.ts";
export type { CompositionDiagnostic } from "./composition/native.ts";
export { inferComposition } from "./composition/inference.ts";
export type { CompositionField, CompositionInterface } from "./composition/inference.ts";
export { projectComposition } from "./composition/project.ts";
export { compositionValidator } from "./composition/validator.ts";
export type {
  CompositionOptions,
  CompositionResult,
  ProjectedBinding,
} from "./composition/project.ts";
export { CompositionIndex } from "./composition/indexed.ts";
export { previewCompositionImpact } from "./composition/impact.ts";
export { copyCompositionFragment } from "./composition/fragments.ts";
export { captureActionGuards } from "./core/action-guards.ts";
export type { ActionRead, ActionGuard, GuardedAction } from "./core/action-guards.ts";
export { planSemanticAction, submitSemanticPlan } from "./composition/actions.ts";
export type { ActionChecks, ActionStep, SemanticPlan } from "./composition/actions.ts";
export { planCompositionRename } from "./composition/rename.ts";
export { compositionReviewKey, resolveCompositionPath } from "./composition/identity.ts";
export type { CompositionPath } from "./composition/identity.ts";

export { defineTemplateSchema, TemplateError } from "./template/format.ts";
export type { TemplateDiagnostic, TemplateSchema } from "./template/format.ts";
export { projectTemplate } from "./template/projection.ts";
export type { TemplateProjection, TemplateScope } from "./template/project.ts";
export { matchTemplates } from "./template/match.ts";
export type {
  Applicability,
  CapturedPart,
  ContentPosition,
  MatchCapture,
  MatchConflict,
  MatchOptions,
  MatchPlace,
  MatchedInput,
  SourceVariable,
  TemplateDefinition,
  TemplateMatch,
  TemplateMatches,
  TemplateMismatch,
} from "./template/match-types.ts";
export { proposeRepairs, repairMatch } from "./template/repair.ts";
export type * from "./template/repair-types.ts";
export { copyMatch, linkMatch } from "./template/link.ts";
export type { ConvertedMatch } from "./template/link.ts";
export { expandUse } from "./template/expand.ts";
export { contentReads } from "./template/recheck.ts";
export type {
  TemplateComputation,
  TemplateCondition,
  TemplateInput,
  TemplateInputAddress,
} from "./template/resolved.ts";
export { computeValue, evaluateCondition } from "./template/evaluator.ts";
export type { ComputedResult, ConditionInput, ConditionResult } from "./template/evaluator.ts";
export type { TemplateExpression, TemplateRead } from "./template/expression.ts";
export type { IsolationChoice } from "./template/isolate.ts";
export { TemplateAuthor } from "./template/author.ts";
export type { ChoiceUse, TemplateAlternative } from "./template/author-derive.ts";
export type { TextRange, VariableUse } from "./template/author.ts";
export { templateValidator } from "./template/admission.ts";
export { planTemplateRename } from "./template/rename.ts";
export { editsOnlyAnswers, previewTemplateImpact } from "./template/review.ts";
export type { TemplateImpact } from "./template/review.ts";
export { resolveOwners } from "./template/owners.ts";
export type {
  OwnerLookup,
  OwnerRead,
  OwnerReads,
  PinnedReference,
  TemplateOwner,
} from "./template/owners.ts";
export { readOwner, tableAtRevision } from "./template/owner-read.ts";
export { OwnerAuthor } from "./template/owner-author.ts";
export { listPins, resolveStructures } from "./template/pins.ts";
export type {
  StructureLookup,
  StructureRead,
  StructureReads,
  TemplatePin,
} from "./template/pins.ts";
export { readStructure } from "./template/pin-read.ts";
export { PinAuthor } from "./template/pin-author.ts";
