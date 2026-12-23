import { expect, test } from "bun:test";
import {
  Authority,
  Client,
  CompositionError,
  CompositionIndex,
  ROOT_ID,
  SequenceAllocator,
  captureActionGuards,
  compositionComponents,
  compositionReviewKey,
  compositionValidator,
  copyCompositionFragment,
  createAllocator,
  defineDocumentSchema,
  inferComposition,
  parseDocument,
  planCompositionRename,
  planSemanticAction,
  projectComposition,
  resolveCompositionPath,
  submitSemanticPlan,
  toTable,
  ChangeBuilder,
  TemplateAuthor,
  contentReads,
  expandUse,
  linkMatch,
  matchTemplates,
  TemplateError,
  defineTemplateSchema,
  OwnerAuthor,
  computeValue,
  evaluateCondition,
  previewTemplateImpact,
  readOwner,
  resolveOwners,
  tableAtRevision,
  projectTemplate,
  validateTable,
} from "../../src/index.ts";
import type {
  Applicability,
  CapturedPart,
  ContentPosition,
  ConvertedMatch,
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
  ActionChecks,
  ActionGuard,
  ActionRead,
  ActionStep,
  CompositionDiagnostic,
  CompositionField,
  CompositionInterface,
  CompositionOptions,
  CompositionPath,
  CompositionResult,
  ChoiceUse,
  ComputedResult,
  ConditionInput,
  TemplateAlternative,
  TemplateComputation,
  ConditionResult,
  GuardedAction,
  IsolationChoice,
  ProjectedBinding,
  SemanticPlan,
  TemplateCondition,
  TemplateDiagnostic,
  TemplateExpression,
  TemplateImpact,
  TemplateInput,
  TemplateInputAddress,
  TemplateProjection,
  TemplateRead,
  TemplateSchema,
  TemplateScope,
  TextRange,
  OwnerLookup,
  OwnerRead,
  OwnerReads,
  PinnedReference,
  TemplateOwner,
  VariableUse,
} from "../../src/index.ts";

test("Public composition types carry explicit paths, owners and guarded effects", () => {
  const profile = defineDocumentSchema({
    id: "test",
    version: "1",
    rootTag: "doc",
    components: {
      ...compositionComponents,
      doc: {
        identity: "none",
        props: { type: "object" },
        content: {
          mode: "element",
          allowedTags: ["compositionDefinition", "compositionOccurrence"],
        },
      },
    },
  });
  const parsed = parseDocument(
    '<doc><compositionDefinition id="d" version="1"><compositionField id="f" scope="form" path="item"><script type="application/json">{"contract":{"type":"string"}}</script></compositionField></compositionDefinition><compositionOccurrence id="o" definition="d" version="1" scope="form" /></doc>',
    profile,
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const model: CompositionInterface = inferComposition(table, "d");
  const match: CompositionPath | undefined = resolveCompositionPath(model, "form", "item");
  expect(match?.contract.type).toBe("string");
  const field: CompositionField | undefined = model.fields[0];
  expect(field?.id).toBe("f");
  const options: CompositionOptions = {};
  const result: CompositionResult | undefined = projectComposition(table, "o", options)[0];
  const binding: ProjectedBinding | undefined = result?.bindings[0];
  expect(binding?.owner).toBe("o");
  expect(binding?.active).toBe(true);
  expect(new CompositionIndex(options).project(table, "o")[0]).toEqual(result);
  expect(copyCompositionFragment(["unchanged"], profile, createAllocator())).toEqual(["unchanged"]);
  expect(compositionReviewKey(table, "d")).toContain("item");
  try {
    resolveCompositionPath(model, "form", "item", "create");
    throw new Error("expected duplicate resolution to fail");
  } catch (error) {
    if (!(error instanceof CompositionError)) throw error;
    const diagnostics: readonly CompositionDiagnostic[] = error.diagnostics;
    expect(diagnostics[0]?.at).toBe("item");
  }
  const validators = [compositionValidator(options)];
  const authority = Authority.create("doc", "epoch", table, {
    schema: profile,
    validators,
    authorizeActionReads: (_actor, reads) => reads.every(({ node }) => node !== ROOT_ID),
  });
  const client = new Client({
    ...authority.scope(),
    actor: "alice",
    allocator: SequenceAllocator.ephemeral("alice"),
    table,
    revision: 0,
  });
  const checks: ActionChecks = { validators };
  const reads: readonly ActionRead[] = [{ node: ROOT_ID }];
  const guards: readonly ActionGuard[] = captureActionGuards(table, reads);
  const context: GuardedAction = { policy: "example/1", guards };
  const edit: ActionStep = {
    rule: "fill",
    apply: (draft) => draft.set("o", "values", { item: "" }),
  };
  const plan: SemanticPlan = planSemanticAction(table, context.policy, reads, edit, [], checks);
  expect(submitSemanticPlan(client, plan).status).toBe("applied");
  const request = client.nextRequest();
  if (request === undefined) throw new Error("expected request");
  const decision = authority.submit(request, { actor: "alice" });
  expect(decision).toMatchObject({ receipt: { outcome: "rejected", reason: "not authorized" } });
  expect(planCompositionRename(table, "d", "form", "item", "name", checks).effects).toHaveLength(1);
});

test("Public template types describe inputs, linked uses and diagnostics", () => {
  const host = {
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  } as const;
  const schema: TemplateSchema = defineTemplateSchema(host);
  const parsed = parseDocument('<note id="n">Hello Ada</note>', schema.stored);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const author = new TemplateAuthor(builder, schema, createAllocator("n"));
  const range: TextRange = { run: table.get(ROOT_ID)?.children[0] ?? "", from: 6, to: 9 };
  const use: VariableUse = { path: "name", type: "string", contract: { minLength: 1 } };
  const variable = author.markText(range, use);
  author.insertUse(ROOT_ID, 1, author.nameRegion(variable, variable));
  const marked = builder.current();
  const projection: TemplateProjection = projectTemplate(marked, schema);
  const scope: TemplateScope | undefined = projection.scopes[0];
  const input: TemplateInput | undefined = scope?.inputs[0];
  expect(input).toMatchObject({ path: "name", state: "answered", value: "Ada" });
  const impact: readonly TemplateImpact[] = previewTemplateImpact(marked, marked, schema);
  expect(impact.map(({ change }) => change)).toEqual(["unchanged"]);
  const choice: IsolationChoice = { localize: ["name"] };
  const sealed = new ChangeBuilder(marked, { replica: "r", seq: 2 });
  const region = [...marked.values()].find(({ tag }) => tag === "templateRegion")?.id ?? "";
  new TemplateAuthor(sealed, schema, createAllocator("s")).isolateRegion(region, choice);
  const owners = projectTemplate(sealed.current(), schema).scopes.map(({ instance }) => instance);
  expect(owners).toContainEqual([region]);
  expect(() =>
    defineTemplateSchema({
      ...host,
      components: { ...host.components, templateUse: host.components.note },
    }),
  ).toThrow("reserved");
  builder.set(variable, "path", "not a path");
  try {
    projectTemplate(builder.current(), schema);
    throw new Error("expected a template error");
  } catch (error) {
    if (!(error instanceof TemplateError)) throw error;
    const [diagnostic]: readonly TemplateDiagnostic[] = error.diagnostics;
    expect(diagnostic?.at).toBe(variable);
  }
});

test("Public sharing types carry an exact reference and its status", async () => {
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument(
    '<note id="n"><templateVariable id="v" path="name" /></note>',
    schema.stored,
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const authority = Authority.create("people", "epoch", table, { schema: schema.stored });
  const reference: PinnedReference = {
    document: "people",
    epoch: "epoch",
    revision: 0,
    field: "name",
  };
  const lookup: OwnerLookup = (wanted) => {
    const source = tableAtRevision(authority, wanted);
    const read: OwnerRead =
      source === undefined ? { status: "missing" } : readOwner(source, schema, wanted);
    return Promise.resolve(read);
  };
  const reads: OwnerReads = await resolveOwners(table, lookup, [reference]);
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const author = new OwnerAuthor(builder, schema, createAllocator("o"), reads);
  const link = author.link([], "name", reference);
  const input = projectTemplate(builder.current(), schema, reads).scopes[0]?.inputs[0];
  const owner: TemplateOwner | undefined = input?.owners?.[0];
  expect(owner).toEqual({ path: "name", link, reference, status: "read", instance: [] });
  expect(input?.state).toBe("unanswered");
});

test("A component can supply another node's required property without template tags", () => {
  const text = { type: "string" } as const;
  const profile = (supplies: { node: string; property: string; tags: string[] }) =>
    defineDocumentSchema({
      id: "supply",
      version: "1",
      rootTag: "doc",
      components: {
        doc: {
          identity: "stable",
          props: { type: "object", properties: { title: text }, required: ["title"] },
          content: { mode: "element" },
        },
        source: {
          identity: "stable",
          props: { type: "object", properties: { of: text, name: text } },
          content: { mode: "none" },
          suppliesProperty: supplies,
        },
      },
    });
  expect(() => profile({ node: "of", property: "other", tags: ["doc"] })).toThrow(
    "two declared string properties",
  );
  expect(() => profile({ node: "of", property: "name", tags: ["none"] })).toThrow("component tags");
  const other = profile({ node: "of", property: "name", tags: ["source"] });
  expect(parseDocument('<doc id="d"><source id="s" of="d" name="title" /></doc>', other).ok).toBe(
    false,
  );
  const schema = profile({ node: "of", property: "name", tags: ["doc"] });
  expect(parseDocument('<doc id="d" />', schema).ok).toBe(false);
  expect(parseDocument('<doc id="d"><source id="s" of="d" name="x" /></doc>', schema).ok).toBe(
    false,
  );
  const parsed = parseDocument('<doc id="d"><source id="s" of="d" name="title" /></doc>', schema);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  expect(validateTable(table, schema)).toEqual([]);
  const authority = Authority.create("doc", "epoch", table, { schema });
  const client = new Client({
    ...authority.scope(),
    actor: "alice",
    allocator: SequenceAllocator.ephemeral("alice"),
    table,
    revision: 0,
  });
  // Removing the supplier restores the root's own obligation.
  client.transact((builder) => builder.deleteNode("s"));
  const request = client.nextRequest();
  if (request === undefined) throw new Error("expected request");
  const decision = authority.submit(request, { actor: "alice" });
  if (decision.kind !== "decided") throw new Error(decision.reason);
  expect(decision.receipt.outcome).toBe("rejected");
  expect(decision.receipt.reason).toContain('"title" is required');
});

test("Public condition types describe stored regions and facts from the host", () => {
  const read: TemplateRead = { read: "signed", type: "boolean" };
  const condition: TemplateExpression = { not: read };
  const fact: ConditionInput = { contract: { type: "boolean" }, value: false };
  const result: ConditionResult = evaluateCondition(condition, () => fact);
  expect(result).toEqual({ state: "met", waitingFor: [] });
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument('<note id="n">Draft</note>', schema.stored);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const author = new TemplateAuthor(builder, schema, createAllocator("n"));
  const run = table.get(ROOT_ID)?.children[0] ?? "";
  const region = author.nameRegion(run, run);
  author.setCondition(region, condition);
  const [stored]: readonly TemplateCondition[] =
    projectTemplate(builder.current(), schema).scopes[0]?.conditions ?? [];
  const signed: TemplateInputAddress = { instance: [], path: "signed" };
  expect(stored).toEqual({
    region,
    state: "pending",
    reads: [signed],
    waitingFor: [signed],
    dormant: false,
  });
  author.setCondition(region, undefined);
  expect(projectTemplate(builder.current(), schema).complete).toBe(true);
});

test("Public matching types describe proposals, conflicts and conversions", () => {
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument(
    '<note id="n"><templateRegion id="r">Hello <templateVariable id="v" path="name" /></templateRegion>. Hello Ada</note>',
    schema.stored,
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const definition: TemplateDefinition = {
    id: "greeting",
    region: "r",
    requires: [{ path: "voice" }],
    facts: { voice: "alto" },
  };
  const place: MatchPlace = { within: ROOT_ID };
  const options: MatchOptions = { maxMatches: 5, maxSteps: 1000 };
  const found: TemplateMatches = matchTemplates(table, schema, [definition], place, options);
  const match: TemplateMatch | undefined = found.matches[0];
  if (match === undefined) throw new Error("expected a match");
  const input: MatchedInput | undefined = match.inputs[0];
  const capture: MatchCapture | undefined = input?.captures[0];
  const part: CapturedPart | undefined = capture?.parts?.[0];
  const variables: readonly SourceVariable[] = input?.variables ?? [];
  const conflicts: readonly MatchConflict[] = match.conflicts;
  const applicability: Applicability = match.applicability;
  expect([input?.state, input?.value, variables, conflicts]).toEqual(["proposed", "Ada", [], []]);
  expect(part).toMatchObject({ from: 8, to: 11 });
  expect(applicability.state).toBe("satisfied");
  const at: ContentPosition = match.end;
  const mismatch: TemplateMismatch | undefined = matchTemplates(table, schema, [definition], { at })
    .mismatches[0];
  expect(mismatch?.kind).toBe("structure");

  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const linked: ConvertedMatch = linkMatch(builder, schema, createAllocator("n"), match);
  expect(contentReads(builder.current(), schema, [linked.id]).length).toBeGreaterThan(0);
  expandUse(builder, schema, createAllocator("e"), linked.id);
  expect(projectTemplate(builder.current(), schema).root.content).toEqual(
    projectTemplate(table, schema).root.content ?? [],
  );
});

test("Public choice and computed types describe what an author adds and a host reads", () => {
  const price: ConditionInput = { contract: { type: "string", "x-decimal": true }, value: "2.50" };
  const double: TemplateExpression = { multiply: [{ read: "price" }, { value: 2 }] };
  const result: ComputedResult = computeValue(double, () => price);
  expect(result).toEqual({
    contract: { type: "string", "x-decimal": true },
    value: "5.00",
    waitingFor: [],
  });
  const schema = defineTemplateSchema({
    id: "note",
    version: "1",
    rootTag: "note",
    components: {
      note: { identity: "stable", props: { type: "object" }, content: { mode: "mixed" } },
    },
  });
  const parsed = parseDocument('<note id="n">Draft</note>', schema.stored);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  const table = toTable(parsed.value, createAllocator());
  const builder = new ChangeBuilder(table, { replica: "r", seq: 1 });
  const author = new TemplateAuthor(builder, schema, createAllocator("n"));
  const run = table.get(ROOT_ID)?.children[0] ?? "";
  const alternative: TemplateAlternative = { region: author.nameRegion(run, run), option: "draft" };
  const use: ChoiceUse = { path: "stage", select: "many", maximum: 1 };
  author.createChoice([alternative], use);
  const by = author.compute("shown", { read: "stage.draft" });
  const derived: TemplateComputation | undefined = projectTemplate(
    builder.current(),
    schema,
  ).scopes[0]?.inputs.find(({ path }) => path === "shown")?.computed;
  const stage: TemplateInputAddress = { instance: [], path: "stage.draft" };
  expect(derived).toEqual({ by, reads: [stage], waitingFor: [stage] });
});
