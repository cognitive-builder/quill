import test from "node:test";
import assert from "node:assert/strict";
import { assembleDocument, generatePacket, lintTemplate, renderTemplateText } from "../src/domain/assembly.js";
import { readDocx } from "../src/domain/docx.js";
import { createWorkflowSession, seedWorkflows } from "../src/domain/workflows.js";

test("lintTemplate catches malformed conditionals, unclosed loops, and unbalanced variables", () => {
  assert.equal(lintTemplate("Hello {{ name }}! {% if ok %}Yes{% endif %}").valid, true);
  assert.equal(lintTemplate("{%p if flag %}Optional para{%p endif %}").valid, true);
  assert.equal(lintTemplate("{% for x in items %}{{ x.a }}{% endfor %}").valid, true);
  assert.equal(lintTemplate('{% include_clause "standard_cap" %}').valid, true);

  const bad1 = lintTemplate("Hello {{ name");
  assert.equal(bad1.valid, false);
  const bad2 = lintTemplate("{% if ok %}Missing endif");
  assert.equal(bad2.valid, false);
  const bad3 = lintTemplate("{% for bad syntax %}{% endfor %}");
  assert.equal(bad3.valid, false);
  const bad4 = lintTemplate("{%p if a %}mismatch{% endif %}");
  assert.equal(bad4.valid, false);
});

test("renderTemplateText handles number_iterator, clean paragraph removal {%p if %}, composable clauses, and loops", () => {
  const tpl = [
    "AGREEMENT",
    "{{ number_iterator() }}. Confidentiality",
    "Keep secrets for {{ years }} years.",
    "{%p if includeAi %}{{ number_iterator() }}. AI Prohibition",
    "No model training.{%p endif %}",
    "{{ number_iterator() }}. Liability",
    '{% include_clause "standard_cap" %}',
    "{% for s in signatories %}- {{ s.fullName }} ({{ s.title }}){% endfor %}",
  ].join("\n");

  const withAi = renderTemplateText(tpl, {
    years: 5,
    includeAi: true,
    defaultLiabilityCapUsd: 100000,
    signatories: [{ fullName: "Alex", title: "VP Legal" }],
  });
  assert.match(withAi, /1\. Confidentiality/);
  assert.match(withAi, /2\. AI Prohibition/);
  assert.match(withAi, /3\. Liability/);
  assert.match(withAi, /USD 100000/);
  assert.match(withAi, /- Alex \(VP Legal\)/);

  // When includeAi is false, {%p if %} removes the entire paragraph AND section numbering re-numbers cleanly to 1, 2!
  const withoutAi = renderTemplateText(tpl, {
    years: 3,
    includeAi: false,
    defaultLiabilityCapUsd: 50000,
    signatories: [],
  });
  assert.ok(!withoutAi.includes("AI Prohibition"));
  assert.match(withoutAi, /1\. Confidentiality/);
  assert.match(withoutAi, /2\. Liability/);
  assert.ok(!withoutAi.includes("3\. Liability"));
});

test("generatePacket produces valid round-trippable OOXML DOCX files and supports Generate Multiple", async () => {
  const [, orderForm] = seedWorkflows();
  const session = createWorkflowSession(orderForm, {
    counterpartyName: "Vanguard Learning Media, Inc.",
    paperOrigin: "our_paper",
    effectiveDate: "2026-07-01",
    paymentDays: 45,
    lineItems: [
      { description: "Editorial Content License", amount: 25000 },
      { description: "Implementation Setup", amount: 10000 },
    ],
    signatories: [
      { fullName: "Alex Morgan", title: "VP Legal" },
      { fullName: "Chris Reed", title: "CFO" },
    ],
  });

  const artifacts = await generatePacket(orderForm, session);
  // 1 Order Form + 2 individual Signatory Certificates via generateMultipleFor: "signatories"!
  assert.equal(artifacts.length, 3);
  assert.match(artifacts[0].fileName, /Order_Form/);
  assert.match(artifacts[1].fileName, /Alex_Morgan/);
  assert.match(artifacts[2].fileName, /Chris_Reed/);

  // Verify the generated DOCX parses cleanly back through Quill's strict readDocx() parser!
  const parsed = await readDocx(Buffer.from(artifacts[0].docxBase64, "base64"), artifacts[0].fileName);
  const fullText = parsed.clauses.map((c) => c.text).join("\n");
  assert.match(fullText, /USD 35000/);
  assert.match(fullText, /USD 70000/); // defaultLiabilityCapUsd = contractValueUsd * 2
  assert.match(fullText, /Net 45 days/);
});

test("one commercial questionnaire assembles a governed packet and holds the counsel memo", async () => {
  const packet = seedWorkflows().find((wf) => wf.id === "wf-commercial-packet");
  const session = createWorkflowSession(packet, {
    counterpartyName: "Northstar Cloud Services, LLC",
    purpose: "Exam hosting evaluation",
    effectiveDate: "2026-07-01",
    governingLaw: "Delaware",
    confidentialityYears: 3,
    includeDpa: true,
    includeOrderForm: true,
    contractValueUsd: 48000,
    paymentDays: 30,
    signatories: [{ fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridian.example" }],
  });
  const artifacts = await generatePacket(packet, session);
  assert.equal(artifacts.length, 4);
  assert.deepEqual(
    artifacts.map((item) => item.name),
    ["Mutual NDA", "Data processing addendum", "Commercial order form", "Counsel cover memo"],
  );
  assert.equal(artifacts.find((item) => item.name === "Counsel cover memo")?.hideFromRequester, true);
  const withoutOrder = await generatePacket(packet, {
    ...session,
    variables: { ...session.variables, includeDpa: false, includeOrderForm: false },
  });
  assert.deepEqual(
    withoutOrder.map((item) => item.name),
    ["Mutual NDA", "Counsel cover memo"],
  );
});
