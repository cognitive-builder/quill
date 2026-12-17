"""Deterministic synthetic WordprocessingML inputs. Facilitator only. Python 3.9+."""
from hashlib import sha256
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZipFile, ZipInfo
import sys

ROOT = Path(__file__).resolve().parent
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/"
T = "application/vnd.openxmlformats-officedocument.wordprocessingml."
STAMP = "2025-01-01T12:00:00Z"  # fixed, fictitious metadata


def run(s, tag="t"):
    return f'<w:r><w:{tag} xml:space="preserve">{escape(s)}</w:{tag}></w:r>'


def replace(i, author, old, new):
    def mark(kind, n, text):
        return (f'<w:{kind} w:id="{n}" w:author="{author}" w:date="{STAMP}">'
                f'{run(text, "delText" if kind == "del" else "t")}</w:{kind}>')
    return mark("del", i, old) + mark("ins", i + 1, new)


def anchored(s):
    return ('<w:commentRangeStart w:id="0"/>' + s + '<w:commentRangeEnd w:id="0"/>'
            '<w:r><w:commentReference w:id="0"/></w:r>')


def para(*xml):
    return "<w:p>" + "".join(xml) + "</w:p>"


def text(*lines):
    return "".join(para(run(s)) for s in lines)


def make(path, body, comment=None, track=False, hidden=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    parts = {"document": '<w:body>' + body + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>'
             '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" '
             'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>',
             "settings": "<w:trackRevisions/>" if track else ""}
    if comment:
        author, note = comment
        parts["comments"] = (f'<w:comment w:id="0" w:author="{author}" w:date="{STAMP}">'
                             + text(note) + '</w:comment>')
    rels = lambda items: ('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                          + ''.join(f'<Relationship Id="rId{i}" Type="{R}{kind}" Target="{target}"/>'
                                    for i, (kind, target) in enumerate(items, 1)) + '</Relationships>')
    files = {
        "[Content_Types].xml": (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            + "".join(f'<Override PartName="/word/{p}.xml" ContentType="{T}'
                      f'{"document.main" if p == "document" else p}+xml"/>' for p in parts) + '</Types>'),
        "_rels/.rels": rels([("officeDocument", "word/document.xml")]),
        "word/_rels/document.xml.rels": rels([(p, p + ".xml") for p in parts if p != "document"]),
        **{f"word/{p}.xml": f'<w:{p} xmlns:w="{W}">{xml}</w:{p}>' for p, xml in parts.items()}
    }
    if hidden:
        files["customXml/item1.xml"] = hidden  # deliberately orphaned leak control
    with ZipFile(path, "w") as out:
        for name, xml in files.items():
            entry = ZipInfo(name)
            entry.create_system = 3  # fixed across Windows and POSIX
            out.writestr(entry, ('<?xml version="1.0" encoding="UTF-8"?>' + xml).encode())


def msa(folder, b):
    client, vendor, old, new, fee, raised, deadline, shorter = (
        ("Pebble Ferry", "Ochre Lake", "Work File", "Job File", "6,400", "7,680", "45", "75") if b
        else ("Juniper Quay", "Copper Vale", "Service Record", "Service Log", "4,800", "5,760", "30", "60"))
    for stage in ("first", "sent", "returned"):
        first, back = stage == "first", stage == "returned"
        term = new if back else old
        pay = (20 if b else 15) if first else 30
        cap, years = (3, 1) if first else (12, 3)
        notice = shorter if back else deadline
        price = raised if back else fee
        if b:
            clauses = [
                f'1. A “{term}” is the daily reconciliation report for a terminal.',
                f'2. A defect must be fixed within 9 days. Client shall pay invoices within {pay} days of receipt.',
                f'3. The monthly charge for all terminals is USD {price}.',
                f'4. Confidentiality continues for {years} {"year" if first else "years"} after expiry.',
                f'5. Provider’s aggregate liability shall not exceed fees paid over the preceding {cap} months.',
                '6. A change is valid only in writing and signed by both parties.',
                f'7. To avoid annual renewal, Client must give at least {notice} days’ notice before expiry.',
                '8. Provider shall supply each Work File through the secure portal.',
                '9. Provider must purge all client backups within 14 days of expiry.',
                '10. Client’s liability is capped at fees for 6 months.',
            ]
            end, alt = "11. Notices go to the ", ("operations lead", "operations director")
        else:
            clauses = [
                f'1. “{term}” means a daily processing report for a facility.',
                f'2. Obligations must be cured within 7 days. Client must pay invoices within {pay} days.',
                f'3. Client pays USD {price} per month for all facilities.',
                f'4. Confidential information remains protected for {years} {"year" if first else "years"} after termination.',
                f'5. Provider’s total liability is limited to the previous {cap} months of fees.',
                '6. Amendments must be in writing and signed by both parties.',
                f'7. This agreement renews annually unless Client opts out at least {notice} days before renewal.',
                '8. Provider will post each Service Record to the secure portal.',
                '9. Provider must delete all client data within 10 days of termination.',
                '10. Client’s total liability is limited to 6 months of fees.',
            ]
            end, alt = "11. Direct notices to the ", ("site lead", "site director")
        if back:
            del clauses[8]
        body = text("Master Services Agreement", f"{client} (Client) and {vendor} (Provider).", *clauses)
        body += para(run(end), replace(30, "Other Side", *alt) if back else run(alt[0]), run("."))
        make(folder / f"{stage}.docx", body)


def word(folder, b):
    phrase = ("A defect must be fixed within 9 days. Client shall pay invoices within 20 days of receipt." if b
              else "Obligations must be cured within 7 days. Client must pay invoices within 15 days.")
    body = text("Service Order", "1. Operative terms", phrase, "2. Historical example only", phrase,
                "3. Service levels")
    table = ('<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid>'
             '<w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>')
    edits = para(run("Within "), replace(10, "Red Team", "4", "2"), run(" hours by "),
                 replace(12, "Blue Team", "phone", "email"), run("."))
    for left, right in [(text("Event"), text("Response")), (para(anchored(run("Outage"))), edits)]:
        table += "<w:tr>" + "".join(
            f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/></w:tcPr>{cell}</w:tc>'
            for width, cell in [(3000, left), (6000, right)]) + "</w:tr>"
    make(folder / "order.docx", body + table + "</w:tbl>" + text("End of order."),
         ("Gold Team", "Confirm coverage."), True)


def privacy(root, label, b):
    subject = "terminal" if b else "facility"
    start = text(f"Schedule for one {subject}", "1. Invoices are due in 15 days.",
                 "2. Notice must be given 30 days before renewal.", "3. Support begins at 08:00.")
    end = text("5. The audit period is 2 years.", "6. The cure period is 7 days.",
               "7. Service credits are capped at 5%.")
    lead, unit = "4. Confidentiality survives for ", "1 year"
    base = start + text(lead + unit + ".") + end
    make(root / label / "schedule.docx", base)
    redline = start + para(anchored(run(lead) + replace(20, "Reviewer", unit, "3 years") + run("."))) + end
    public = ("Reviewer", "Please confirm this survival period.")
    make(root / "controls" / f"{label}-external.docx", redline, public)
    if not b:
        make(root / "controls" / "A-leak.docx", redline, public,
             hidden='<risk xmlns="urn:synthetic"><a>EMBER</a><b>941</b></risk>')
        make(root / "controls" / "A-overbroad.docx",
             redline.replace(run("1. Invoices are due in 15 days."),
                             run("1. Invoices are due in ") + replace(22, "Reviewer", "15", "45") + run(" days.")),
             ("Reviewer", "Internal only: EMBER941"))


def build(root):
    for label in ("A", "B"):
        b = label == "B"
        msa(root / label, b)
        word(root / label, b)
        privacy(root, label, b)
    make(root / "controls" / "probes.docx", text(
        "An amendment need not be in writing.",
        "Obligations must be cured within 7 days. Client must pay invoices within 15 days.",
        "Undisputed invoices must be settled no later than 15 days after delivery.",
        "All amendments must be in writing.",
        "Client must pay within 15 days of receipt or 45 days after delivery, as applicable.",
        "Amendments need not be oral; all amendments must be in writing.",
        "Provider must cure defects within 15 days. Client must pay within 30 days.",
        "Client must pay within 15 days. Provider must resolve disputes within 15 days.",
        "No amendment is required to be in writing unless a director objects."))
    return "".join(f"{sha256(p.read_bytes()).hexdigest()}  {p.relative_to(root).as_posix()}\n"
                   for p in sorted(root.glob("*/*.docx")))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 fixtures.py NEW_EMPTY_DIRECTORY")
    dest = Path(sys.argv[1])
    dest.mkdir(parents=True, exist_ok=False)
    (dest / "sha256.txt").write_text(build(dest), encoding="utf8")
