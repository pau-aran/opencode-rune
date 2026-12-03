// The Pi extension that tells Pi about Pi Rune's native reply rendering (Mermaid diagrams).
// The bridge passes it via `--extension` on every Pi process it spawns (`pi-rune-env.ts`).
//
// This file runs inside Pi, not the bridge: it imports nothing but Pi's types.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DIAGRAM_GUIDANCE = [
  "You are replying inside Pi Rune, a desktop app that renders fenced ```mermaid code blocks natively as interactive vector diagrams (with full-size zoom and pan).",
  "When the user asks for a diagram, flowchart, architecture view, sequence, state machine, or similar visual, write a fenced ```mermaid code block instead of ASCII or Unicode box-drawing art unless they explicitly ask for ASCII or plain text.",
  "Supported Mermaid diagram types: flowchart/graph, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, gantt, pie, mindmap, timeline, journey, gitGraph, quadrantChart, xychart-beta, sankey-beta, block-beta, requirementDiagram, and C4 (C4Context, C4Container, C4Component, C4Dynamic, C4Deployment).",
  "Quote node labels that contain punctuation such as (), [], {}, /, <, >, or quotes (for example `A[\"./dot link\"]`), and use `<br>` for line breaks inside labels.",
].join("\n");

export default function piRuneHost(pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    if (event.systemPromptOptions) {
      event.systemPromptOptions.sections.pi_rune = DIAGRAM_GUIDANCE;
      return;
    }
    if (event.systemPrompt.includes("<pi_rune>")) return;
    return { systemPrompt: `${event.systemPrompt}\n\n<pi_rune>\n${DIAGRAM_GUIDANCE}\n</pi_rune>` };
  });
}
