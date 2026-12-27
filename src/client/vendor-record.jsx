import { useEffect, useRef, useState } from "react";
import { response, useDesk } from "./ui.jsx";

const words = (value) =>
  String(value || "Not recorded")
    .replaceAll("_", " ")
    .replace(/^./, (c) => c.toUpperCase());

const money = (value) => (Number.isFinite(value) ? `$${Number(value).toLocaleString("en-US")}` : "Not recorded");

function list(values) {
  return values?.length ? values.map(words).join(", ") : "Not recorded";
}

function sourceLabel(source) {
  if (source === "recorded") return "Recorded vendor";
  if (source === "inferred") return "Matched from contract";
  return "No vendor recorded";
}

function Cite({ item, onCite, compact }) {
  if (item.status === "cited" && item.citation?.quote) {
    return onCite ? (
      <button type="button" className="vendorCite" title={item.citation.quote} onClick={() => onCite(item.citation)}>
        {compact ? "Cited from contract" : item.citation.quote}
      </button>
    ) : (
      <q className="vendorCite">{item.citation.quote}</q>
    );
  }
  return <span className="clmPill warning">Unconfirmed</span>;
}

function Field({ item, onCite }) {
  return (
    <>
      <dt>{item.label}</dt>
      <dd>
        <span>{item.value || "Unconfirmed"}</span>
        <Cite item={item} onCite={onCite} />
      </dd>
    </>
  );
}

function CompactFact({ label, value, item, onCite }) {
  return (
    <div className="vendorFact">
      <span>{label}</span>
      <strong>{value || "Unconfirmed"}</strong>
      {item ? <Cite item={item} onCite={onCite} compact /> : null}
    </div>
  );
}

export function VendorMatterRecord({ record, compact = false, onCite, onClose, detailsRef }) {
  if (!record) return null;
  const vendor = record.vendor;
  const contract = record.contract || {};
  const inferredNote =
    record.vendorSource === "inferred" && vendor ? (
      <p className="clmSub">
        {vendor.legalName} was matched from the contract for approval routing. Confirm the directory vendor before
        activation.
      </p>
    ) : null;
  if (compact) {
    return (
      <details
        ref={detailsRef}
        className="vendorRecord compact"
        aria-label="Vendor and contract record"
        onToggle={() => window.dispatchEvent(new Event("resize"))}
      >
        <summary>
          Vendor record
          <span className={`clmPill ${record.vendorConfirmed ? "ok" : "warning"}`}>{sourceLabel(record.vendorSource)}</span>
        </summary>
        <div className="vendorRecordPanel">
        <div className="vendorRecordPanelHead">
          <strong>Vendor and contract record</strong>
          {onClose && (
            <button type="button" className="outline" onClick={onClose}>
              Close
            </button>
          )}
        </div>
        {inferredNote}
        {!vendor && <p className="clmSub">No directory vendor is linked to this matter.</p>}
        <div className="vendorFactGrid">
          {vendor && (
            <>
              <CompactFact label="Vendor" value={vendor.legalName} />
              <CompactFact label="Criticality" value={words(vendor.criticality)} />
              <CompactFact label="Security review" value={words(vendor.infoSecStatus)} />
              <CompactFact label="SOC 2 expiry" value={vendor.soc2Expiry || "Not recorded"} />
              <CompactFact label="ISO expiry" value={vendor.isoExpiry || "Not recorded"} />
              <CompactFact label="Data categories" value={list(vendor.dataCategories)} />
              <CompactFact
                label="Sub-processors"
                value={vendor.subProcessors?.length ? vendor.subProcessors.join(", ") : "Not recorded"}
              />
              <CompactFact label="Vendor owner" value={vendor.vendorOwner || "Not recorded"} />
            </>
          )}
          {record.businessUnit && (
            <CompactFact label="Business unit" value={`${record.businessUnit.name} (${record.businessUnit.code})`} />
          )}
          <CompactFact label="Term" value={contract.term?.value} item={contract.term || { label: "Term" }} onCite={onCite} />
          <CompactFact
            label="Contract value"
            value={contract.value?.value}
            item={contract.value || { label: "Contract value" }}
            onCite={onCite}
          />
          <CompactFact
            label="Auto-renewal"
            value={contract.autoRenewal?.value}
            item={contract.autoRenewal || { label: "Auto-renewal" }}
            onCite={onCite}
          />
          <CompactFact
            label="Governing law"
            value={contract.governingLaw?.value}
            item={contract.governingLaw || { label: "Governing law" }}
            onCite={onCite}
          />
          <CompactFact
            label="Liability cap"
            value={contract.liabilityCap?.value}
            item={contract.liabilityCap || { label: "Liability cap" }}
            onCite={onCite}
          />
        </div>
        </div>
      </details>
    );
  }
  return (
    <section className="vendorRecord" aria-label="Vendor and contract record">
      <div className="clmCardHead">
        <strong>Vendor and contract record</strong>
        <span className={`clmPill ${record.vendorConfirmed ? "ok" : "warning"}`}>{sourceLabel(record.vendorSource)}</span>
      </div>
      {inferredNote}
      {!vendor && <p className="clmSub">No directory vendor is linked to this matter.</p>}
      <dl className="wpFacts vendorRecordFacts">
        {vendor && (
          <>
            <dt>Vendor</dt>
            <dd>{vendor.legalName}</dd>
            <dt>Criticality</dt>
            <dd>{words(vendor.criticality)}</dd>
            <dt>Security review</dt>
            <dd>{words(vendor.infoSecStatus)}</dd>
            <dt>SOC 2 expiry</dt>
            <dd>{vendor.soc2Expiry || "Not recorded"}</dd>
            <dt>ISO expiry</dt>
            <dd>{vendor.isoExpiry || "Not recorded"}</dd>
            <dt>Data categories</dt>
            <dd>{list(vendor.dataCategories)}</dd>
            <dt>Sub-processors</dt>
            <dd>{vendor.subProcessors?.length ? vendor.subProcessors.join(", ") : "Not recorded"}</dd>
            <dt>Vendor owner</dt>
            <dd>{vendor.vendorOwner || "Not recorded"}</dd>
            <dt>Annual spend</dt>
            <dd>{money(vendor.annualizedSpendUsd)}</dd>
          </>
        )}
        {record.businessUnit && (
          <>
            <dt>Business unit</dt>
            <dd>
              {record.businessUnit.name} ({record.businessUnit.code})
            </dd>
          </>
        )}
        <Field item={contract.term || { label: "Term" }} onCite={onCite} />
        <Field item={contract.value || { label: "Contract value" }} onCite={onCite} />
        <Field item={contract.autoRenewal || { label: "Auto-renewal" }} onCite={onCite} />
        <Field item={contract.governingLaw || { label: "Governing law" }} onCite={onCite} />
        <Field item={contract.liabilityCap || { label: "Liability cap" }} onCite={onCite} />
      </dl>
    </section>
  );
}

export function ReviewVendorRecord() {
  const { doc, jump } = useDesk();
  const [record, setRecord] = useState(null);
  const details = useRef(null);
  useEffect(() => {
    if (!doc?.id) return;
    const controller = new AbortController();
    setRecord(null);
    response(`/api/lifecycle?id=${encodeURIComponent(doc.id)}`, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setRecord(data.vendorRecord || null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRecord(null);
      });
    return () => controller.abort();
  }, [doc?.id, doc?.revision, doc?.vendorId]);
  useEffect(() => {
    const place = () => {
      const header = document.querySelector(".desk header");
      const tools = document.querySelector(".workspace .tools");
      const bottom = Math.max(
        header?.getBoundingClientRect().bottom || 0,
        tools?.getBoundingClientRect().bottom || 0,
      );
      document.documentElement.style.setProperty("--vendor-panel-top", `${Math.round(bottom + 8)}px`);
    };
    place();
    window.addEventListener("resize", place);
    const onKey = (event) => {
      if (event.key === "Escape" && details.current?.open) {
        details.current.open = false;
        details.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("keydown", onKey);
    };
  }, [record]);
  if (!record) return null;
  return (
    <VendorMatterRecord
      record={record}
      compact
      detailsRef={details}
      onClose={() => {
        if (details.current) details.current.open = false;
      }}
      onCite={(citation) => {
        if (details.current) details.current.open = false;
        citation?.clauseId && jump?.(citation.clauseId);
      }}
    />
  );
}
