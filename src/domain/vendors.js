// Multi-BU Registry, Unified Vendor/TPRM Profiles, Policy Inheritance,
// and 100% synthetic Meridian Global enterprise seed dataset (Layer 4).

export const DEFAULT_GLOBAL_POLICY = Object.freeze({
  paperDeflectionThresholdUsd: 50_000,
  earlyEscalationValueUsd: 1_000_000,
  earlyEscalationRiskScore: 75,
  turnaroundTargetBusinessDays: 3,
  requireDpaForRegulatedData: true,
  requireInfoSecForHighCriticality: true,
  autoAcceptFallback1GoverningLaw: false,
  requireSoxForHighValue: true,
  privilegeHeadersOnInternalNotes: false,
});

const CRITICALITIES = ["low", "medium", "high", "critical"];
const INFOSEC_STATUSES = ["not_started", "in_review", "approved", "approved_with_conditions", "rejected"];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function cleanStr(value, max = 160) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function slug(value, prefix) {
  const s = cleanStr(value, 80)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || `${prefix}-${Date.now().toString(36)}`;
}

export function validateBusinessUnit(raw) {
  if (!raw || typeof raw !== "object") fail("Provide a business unit object.");
  const name = cleanStr(raw.name, 120);
  const code = cleanStr(raw.code, 16).toUpperCase();
  if (!name) fail("Business unit name is required.");
  if (!code) fail("Business unit code is required.");
  const overrides = raw.policyOverrides && typeof raw.policyOverrides === "object" ? raw.policyOverrides : {};
  const policyOverrides = {};
  for (const key of [
    "paperDeflectionThresholdUsd",
    "earlyEscalationValueUsd",
    "earlyEscalationRiskScore",
    "turnaroundTargetBusinessDays",
  ]) {
    if (typeof overrides[key] === "number" && Number.isFinite(overrides[key]) && overrides[key] >= 0) {
      policyOverrides[key] = overrides[key];
    }
  }
  for (const key of [
    "requireDpaForRegulatedData",
    "requireInfoSecForHighCriticality",
    "autoAcceptFallback1GoverningLaw",
    "requireSoxForHighValue",
    "privilegeHeadersOnInternalNotes",
  ]) {
    if (typeof overrides[key] === "boolean") policyOverrides[key] = overrides[key];
  }
  return {
    id: cleanStr(raw.id, 80) || `bu-${slug(name, "bu")}`,
    code,
    name,
    costCenter: cleanStr(raw.costCenter, 40) || "CC-0000",
    legalLead: cleanStr(raw.legalLead, 80) || "alex",
    vendorManager: cleanStr(raw.vendorManager, 80) || "priya",
    policyOverrides,
    createdAt: cleanStr(raw.createdAt, 40) || new Date().toISOString(),
  };
}

export function validateVendorProfile(raw) {
  if (!raw || typeof raw !== "object") fail("Provide a vendor profile object.");
  const legalName = cleanStr(raw.legalName, 160);
  if (!legalName) fail("Vendor legal name is required.");
  const criticality = CRITICALITIES.includes(raw.criticality) ? raw.criticality : "medium";
  const rawInfo = raw.infoSec && typeof raw.infoSec === "object" ? raw.infoSec : {};
  const infoSecStatus = INFOSEC_STATUSES.includes(rawInfo.status) ? rawInfo.status : "not_started";
  const riskScore =
    typeof raw.riskScore === "number" && Number.isFinite(raw.riskScore)
      ? Math.max(0, Math.min(100, Math.round(raw.riskScore)))
      : 50;
  const annualizedSpendUsd =
    typeof raw.annualizedSpendUsd === "number" && Number.isFinite(raw.annualizedSpendUsd)
      ? Math.max(0, Math.round(raw.annualizedSpendUsd))
      : 0;
  return {
    id: cleanStr(raw.id, 80) || `vnd-${slug(legalName, "vnd")}`,
    legalName,
    aliases: Array.isArray(raw.aliases)
      ? raw.aliases.map((a) => cleanStr(a, 120)).filter(Boolean).slice(0, 12)
      : [],
    jurisdiction: cleanStr(raw.jurisdiction, 80) || "Delaware",
    category: cleanStr(raw.category, 100) || "Software / Services",
    criticality,
    riskScore,
    infoSec: {
      status: infoSecStatus,
      soc2Expiry: cleanStr(rawInfo.soc2Expiry, 32) || null,
      isoExpiry: cleanStr(rawInfo.isoExpiry, 32) || null,
      dataCategories: Array.isArray(rawInfo.dataCategories)
        ? rawInfo.dataCategories.map((d) => cleanStr(d, 60)).filter(Boolean).slice(0, 16)
        : [],
      subProcessors: Array.isArray(rawInfo.subProcessors)
        ? rawInfo.subProcessors.map((s) => cleanStr(s, 100)).filter(Boolean).slice(0, 20)
        : [],
      dpaRequired: Boolean(rawInfo.dpaRequired),
    },
    primaryBusinessUnitIds: Array.isArray(raw.primaryBusinessUnitIds)
      ? raw.primaryBusinessUnitIds.map((b) => cleanStr(b, 80)).filter(Boolean).slice(0, 12)
      : [],
    vendorOwner: cleanStr(raw.vendorOwner, 80) || "priya",
    annualizedSpendUsd,
    updatedAt: cleanStr(raw.updatedAt, 40) || new Date().toISOString(),
  };
}

export function resolveEffectivePolicy(globalPolicy = DEFAULT_GLOBAL_POLICY, businessUnit = null) {
  return {
    ...DEFAULT_GLOBAL_POLICY,
    ...(globalPolicy || {}),
    ...(businessUnit?.policyOverrides || {}),
    inheritedFrom: businessUnit ? `Global -> ${businessUnit.name} (${businessUnit.code})` : "Global",
  };
}

export function seedBusinessUnits() {
  const createdAt = "2026-06-01T12:00:00.000Z";
  return [
    validateBusinessUnit({
      id: "bu-assessment-platforms",
      code: "AP",
      name: "Assessment Platforms",
      costCenter: "CC-4100",
      legalLead: "Alex Morgan",
      vendorManager: "Priya Nair",
      policyOverrides: {
        paperDeflectionThresholdUsd: 50_000,
        earlyEscalationValueUsd: 1_000_000,
        earlyEscalationRiskScore: 72,
        turnaroundTargetBusinessDays: 3,
      },
      createdAt,
    }),
    validateBusinessUnit({
      id: "bu-research-ai",
      code: "RAI",
      name: "Research & AI Labs",
      costCenter: "CC-5200",
      legalLead: "Jordan Ellis",
      vendorManager: "Devon Brooks",
      policyOverrides: {
        paperDeflectionThresholdUsd: 35_000,
        earlyEscalationValueUsd: 500_000,
        earlyEscalationRiskScore: 70,
        turnaroundTargetBusinessDays: 2,
      },
      createdAt,
    }),
    validateBusinessUnit({
      id: "bu-enterprise-ops",
      code: "OPS",
      name: "Enterprise Operations",
      costCenter: "CC-2300",
      legalLead: "Samira Patel",
      vendorManager: "Priya Nair",
      policyOverrides: {
        paperDeflectionThresholdUsd: 75_000,
        earlyEscalationValueUsd: 1_500_000,
        earlyEscalationRiskScore: 78,
        turnaroundTargetBusinessDays: 4,
      },
      createdAt,
    }),
  ];
}

export function seedVendors() {
  const updatedAt = "2026-06-01T12:00:00.000Z";
  return [
    validateVendorProfile({
      id: "vnd-halvorsen-analytics",
      legalName: "Halvorsen Analytics, Inc.",
      aliases: ["Halvorsen Analytics", "Halvorsen"],
      jurisdiction: "Delaware",
      category: "SaaS / Data Analytics",
      criticality: "high",
      riskScore: 78,
      infoSec: {
        status: "approved_with_conditions",
        soc2Expiry: "2027-03-31",
        isoExpiry: "2027-01-31",
        dataCategories: ["pii", "assessment_records"],
        subProcessors: ["Northstar Cloud Services"],
        dpaRequired: true,
      },
      primaryBusinessUnitIds: ["bu-assessment-platforms"],
      vendorOwner: "Priya Nair",
      annualizedSpendUsd: 2_400_000,
      updatedAt,
    }),
    validateVendorProfile({
      id: "vnd-northstar-cloud",
      legalName: "Northstar Cloud Services, LLC",
      aliases: ["Northstar Cloud", "Northstar Labs", "Northstar"],
      jurisdiction: "New York",
      category: "Cloud Infrastructure",
      criticality: "critical",
      riskScore: 82,
      infoSec: {
        status: "approved",
        soc2Expiry: "2027-09-30",
        isoExpiry: "2027-06-30",
        dataCategories: ["pii", "telemetry", "assessment_records"],
        subProcessors: ["Kestrel Security Labs"],
        dpaRequired: true,
      },
      primaryBusinessUnitIds: ["bu-assessment-platforms", "bu-research-ai"],
      vendorOwner: "Devon Brooks",
      annualizedSpendUsd: 3_600_000,
      updatedAt,
    }),
    validateVendorProfile({
      id: "vnd-clearbridge-talent",
      legalName: "Clearbridge Talent Systems, Inc.",
      aliases: ["Clearbridge", "Clearbridge Talent"],
      jurisdiction: "Delaware",
      category: "HR & Contingent Staffing",
      criticality: "medium",
      riskScore: 54,
      infoSec: {
        status: "approved",
        soc2Expiry: "2027-01-15",
        isoExpiry: "2026-12-15",
        dataCategories: ["employee_pii"],
        subProcessors: [],
        dpaRequired: true,
      },
      primaryBusinessUnitIds: ["bu-enterprise-ops"],
      vendorOwner: "Priya Nair",
      annualizedSpendUsd: 420_000,
      updatedAt,
    }),
    validateVendorProfile({
      id: "vnd-vanguard-learning",
      legalName: "Vanguard Learning Media, Inc.",
      aliases: ["Vanguard Learning", "Vanguard Media"],
      jurisdiction: "California",
      category: "Content & Editorial",
      criticality: "low",
      riskScore: 31,
      infoSec: {
        status: "approved",
        soc2Expiry: "2027-06-30",
        isoExpiry: null,
        dataCategories: ["public_content"],
        subProcessors: [],
        dpaRequired: false,
      },
      primaryBusinessUnitIds: ["bu-assessment-platforms"],
      vendorOwner: "Priya Nair",
      annualizedSpendUsd: 115_000,
      updatedAt,
    }),
    validateVendorProfile({
      id: "vnd-kestrel-security",
      legalName: "Kestrel Security Labs, Corp.",
      aliases: ["Kestrel Security", "Kestrel"],
      jurisdiction: "Virginia",
      category: "Cybersecurity & Pen Testing",
      criticality: "high",
      riskScore: 69,
      infoSec: {
        status: "in_review",
        soc2Expiry: "2026-11-30",
        isoExpiry: "2026-10-31",
        dataCategories: ["security_logs", "infrastructure_metadata"],
        subProcessors: [],
        dpaRequired: false,
      },
      primaryBusinessUnitIds: ["bu-research-ai", "bu-enterprise-ops"],
      vendorOwner: "Devon Brooks",
      annualizedSpendUsd: 680_000,
      updatedAt,
    }),
  ];
}

export function matchVendorForDoc(doc, vendors = []) {
  if (doc?.vendorId) {
    const exact = vendors.find((v) => v.id === doc.vendorId);
    if (exact) return exact;
  }
  const sampleText = (doc?.clauses || []).slice(0, 6).map((c) => c.text || "").join(" ").toLowerCase();
  for (const v of vendors) {
    const candidates = [v.legalName, ...(v.aliases || [])].filter(Boolean);
    if (candidates.some((name) => sampleText.includes(name.toLowerCase()))) return v;
  }
  return null;
}
