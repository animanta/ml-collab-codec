# Running tools from template matches

Use [matching](template-matching.md) to decide which tool a document is ready for, and give
that tool its inputs. This guide follows a screenplay through audio, video and lip-sync. The
tools are deterministic stand-ins, so nothing is paid for.

Run the complete example with `node examples/template-screenplay.mjs` after `bun run build`.
The templates are in `examples/lib/screenplay-templates.mjs` and the host in
`examples/lib/screenplay-host.mjs`. Both use only the public API.

## Who does what

| Codec                                                     | Host                                           |
| --------------------------------------------------------- | ---------------------------------------------- |
| Whether a template fits, and the values it recovers       | Which templates to try, and in which order     |
| Whether a condition holds, fails or waits for a value     | Whether to wait, fall back, retry or stop      |
| Whether the content is still the same when a result comes | Jobs, callbacks, budgets and what a tool costs |
| Guarded, undoable document edits                          | Turning a tool's result into an edit           |

A query starts no work. The host starts a job only after it has read the result.

## Give a tool its inputs

A tool that takes plain values gets `match.values`. Nothing is written, and the values stay
proposals. For “ALICE — Wait.” and “BOB — Why?” the speech tool gets two ordered pairs.

A tool that works on stored elements needs a conversion first. `copyMatch` or `linkMatch`
stores the dialogue in one undoable step. The words stay the same, so takes made earlier
still count.

What the template does not recover, such as a voice, comes from the host:

```js
const requires = [{ path: "voice", type: "string" }];
const facts = { voice: voices[speaker] };
```

Without a voice the fit is still `exact`, but `applicability` is `pending`, and the host does not
record. Adding the voice needs no edit to the script.

Rows that no match covers are listed. The host accepts a stage direction there and stops for a
line that names no speaker. If a template has no place for a direction,
[`proposeRepairs`](template-repair.md) reports it with its position.

## Choose the next step

Each stage of a scene is a region in the host's own document of templates. The limit for
joint generation is a stored condition:

```json
{ "when": { "atMost": [{ "read": "duration" }, { "value": 15000 }] } }
```

The host asks for one set after another, always against the current document.

| Set                   | Fits                              | Then                             |
| --------------------- | --------------------------------- | -------------------------------- |
| Finished scene        | All takes of one route            | Stop                             |
| `unrecorded`          | No takes                          | Record the dialogue              |
| `joint` (preferred)   | Audio of at most 15,000 ms        | Generate video and audio jointly |
| `recorded` (fallback) | Audio of any length               | Generate video only              |
| `filmed`              | Audio and video from the fallback | Lip-sync                         |

| `applicability`        | Host                                                                       |
| ---------------------- | -------------------------------------------------------------------------- |
| `satisfied`            | Starts the tool of this set                                                |
| `pending`              | Obtains the missing value, here with a measurement. It does not fall back. |
| `unsatisfied`          | Goes on to the next set                                                    |
| `failed` names `basis` | Removes the takes, because they were made from other dialogue or voices    |

Every take stores the `basis` it was made from, a digest of the lines and voices. The host requires the current
one with `{ path: "basis", contract: { const: basis } }`. All takes of a stage share this input, so
takes from different versions of a script show up as a conflict.

## Accept a result

1. Ignore a callback for a job that is already settled.
2. Query again. If the scene now calls for something else, the result is stale.
3. Write the result with guards on the script and the takes. The authority refuses it if an
   edit arrived that the host has not seen.

An edit of another scene does not affect a running job. A failed job writes nothing, so
the duration stays unknown and no route is ruled out. The policy of the host decides whether to
retry, switch or stop.

The host stops when the scene is finished, when the next call would repeat one that already
succeeded, when attempts are used up or at its job limit. Undo removes a take from the document and
keeps other people's edits. The job and its cost remain, so the host does not order it again.

## Decisions

The tests named T07 in `template-screenplay.test.ts` hold the evidence.

1. **Conditions belong to the preferred template, waiting to the host.** The fallback has no
   condition, so it fits recorded audio of any length. Only the order of the sets and the rule
   for `pending` keep it from being chosen early. Another host may decide differently.
2. **A result is checked by its inputs, not by time.** An edit that is reversed before the callback
   leaves the result usable.
3. **Repeated work needs a person.** Dialogue that returns to an earlier version would need a take that was
   already paid for and removed. The host stops and reports it instead of paying again.

## Limits

- The dialogue is matched one line at a time and stored as one isolated copy for each line. One
  match for a run of lines and an ordered collection are possible since
  [#87](https://github.com/animanta/ml-collab-codec/issues/87), and this host does not use them yet.
- The host keeps its jobs in memory. A real one has to store them.
