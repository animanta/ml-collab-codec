import { createAllocator, defineTemplateSchema, parseDocument, toTable } from "ml-collab-codec";
import { component, object, value } from "./composition.mjs";

const text = { type: "string", minLength: 1 };
const prose = { ...component(object()), content: { mode: "mixed" } };
/** `basis` names the exact dialogue and voices that a take was made from. */
const take = (properties = {}, required = Object.keys(properties)) =>
  component(object({ basis: text, source: text, ...properties }, ["basis", "source", ...required]));

/** A screenplay, with the takes that tools produced for each scene next to its script. */
export const schema = defineTemplateSchema({
  id: "screenplay",
  version: "1",
  rootTag: "screenplay",
  components: {
    screenplay: component(object(), ["scene"]),
    scene: component(object({ title: { type: "string" } }), ["script", "takes"]),
    script: component(object(), ["line", "direction"]),
    line: prose,
    direction: prose,
    takes: component(object(), ["audio", "video", "synced"]),
    audio: take({ duration: { type: "integer", minimum: 0 } }, []),
    video: take({ mode: { type: "string", enum: ["joint", "silent"] } }),
    synced: take(),
  },
});

export const open = (source) =>
  toTable(value(parseDocument(source, schema.stored)), createAllocator());

const json = (data) => `<script type="application/json">${JSON.stringify(data)}</script>`;
let bindings = 0;
/** The same input `basis` in every take, so takes made from different scripts disagree. */
const uses = ({ id, tag }) =>
  ["basis", "source", ...(tag === "audio" ? ["duration"] : [])]
    .map((property) => {
      const path = property === "source" ? tag : property;
      return `<templateBinding id="b${++bindings}" element="${id}" property="${property}" path="${path}" />`;
    })
    .join("");

/** The takes of a scene at one stage. */
function stage(name, tags, when) {
  const takes = tags.map((entry, index) => {
    const [tag, mode] = entry.split(":");
    return { id: `${name}-${index}`, tag, mode: mode ? ` mode="${mode}"` : "" };
  });
  const elements = takes.map(({ id, tag, mode }) => `<${tag} id="${id}"${mode} />`);
  return (
    `<templateRegion id="${name}" name="${name}">${when ? json({ when }) : ""}` +
    `<takes id="${name}-takes">${elements.join("")}</takes>${takes.map(uses).join("")}</templateRegion>`
  );
}

/**
 * The host's own document of templates. A script is one ordered collection of lines and
 * directions, so a direction keeps its place. The dialogue template is written without line
 * breaks, because white space between its text elements would be part of it. The limit for
 * joint generation is a condition stored on its region, so Codec evaluates it.
 */
export const catalog = open(`<screenplay id="catalog"><scene id="stages" title="Stages">
  <script id="patterns"><templateRegion id="dialogue" name="dialogue"><templateRepeat id="script" over="entries"><templateChoice id="kind" path="kind" select="one"><templateRegion id="line" option="line"><line id="spoken"><templateVariable id="speaker" path="speaker">${json({ contract: { pattern: "^[A-Z][A-Z ]*$" } })}</templateVariable> — <templateVariable id="said" path="text" /></line></templateRegion><templateRegion id="direction" option="direction"><direction id="shown"><templateVariable id="action" path="direction" /></direction></templateRegion></templateChoice></templateRepeat></templateRegion></script>
  ${stage("unrecorded", [])}
  ${stage("joint", ["audio"], { atMost: [{ read: "duration" }, { value: 15000 }] })}
  ${stage("recorded", ["audio"])}
  ${stage("filmed", ["audio", "video:silent"])}
  ${stage("done-joint", ["audio", "video:joint"])}
  ${stage("done-synced", ["audio", "video:silent", "synced"])}
</scene></screenplay>`);
