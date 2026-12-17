"""Inspect actual synthetic DOCX files, without any product or writer dependencies."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import posixpath
import sys
import unicodedata
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

PACK = Path(__file__).resolve().parent / "pack"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DOC, NOTES = "word/document.xml", "word/comments.xml"
MODES = ("inspect", "external", "tracked-only", "accepted", "clean", "order", "selected", "rejected")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def compact(s):
    return "".join(x for x in unicodedata.normalize("NFKC", s).casefold() if x.isalnum())


def inspect(path, forbidden=()):
    out = dict(sha256="", parts={}, paragraphs=[], revisions=[], comments=[], tracking=False,
               forbidden_hits=[], manual=[])
    roots = {}
    words = ["EMBER941", "FJORD627", "Invoices are due in 45 days",
             "Notice must be given 90 days before renewal", "Support begins at 06:00",
             "The audit period is 5 years", "The cure period is 21 days",
             "Service credits are capped at 12%", *forbidden]
    require(all(compact(w) for w in words), "use nonempty alphanumeric sentinels")
    require(path.stat().st_size < 24_000_000, "not a small fixture")
    out["sha256"] = sha256(path.read_bytes()).hexdigest()
    with ZipFile(path) as z:
        names = z.namelist()
        require(len(names) == len(set(names)) < 500 and sum(i.file_size for i in z.infolist()) < 32_000_000,
                "duplicate parts or excessive size")
        for name in names:
            if name.endswith("/"):
                continue
            data = z.read(name)
            out["parts"][name] = sha256(data).hexdigest()
            strings = [name, data.replace(b"\0", b"").decode("utf-8", "ignore")]
            if name.lower().endswith((".xml", ".rels")):
                require(b"<!DOCTYPE" not in data.replace(b"\0", b"").upper(), "unexpected DTD")
                root = roots[name] = ET.fromstring(data)
                strings += ["".join(root.itertext()), "".join(x.text or "" for x in root.iter()),
                            "".join(v for x in root.iter() for v in x.attrib.values())]
                if name.startswith("customXml/") or (name not in (DOC, NOTES) and
                        any(x.tag in (W+"t", W+"delText", W+"comment", W+"ins", W+"del") for x in root.iter())):
                    out["manual"].append("additional story or custom XML: " + name)
                if any(x.attrib.get("TargetMode") == "External" for x in root.iter()):
                    out["manual"].append("external relationship: " + name)
            else:
                out["manual"].append("opaque part: " + name)
            normalized = [compact(s) for s in strings]
            for i, word in enumerate(words):
                if any(compact(word) in s for s in normalized):
                    out["forbidden_hits"].append([i + 1, name])
    require({"[Content_Types].xml", "_rels/.rels", DOC} <= roots.keys(), "missing core package parts")
    rels = {}
    for base, rel in [("", "_rels/.rels"), ("word", "word/_rels/document.xml.rels")]:
        for r in roots.get(rel, []):
            if r.get("TargetMode") == "External":
                continue
            part = posixpath.normpath(posixpath.join(base, r.attrib["Target"])).lstrip("/")
            require(part in out["parts"], "missing relationship target " + part)
            rels.setdefault(r.attrib["Type"].rsplit("/", 1)[-1], []).append(part)
    require(rels.get("officeDocument") == [DOC], "unexpected main part")
    for kind in ("settings", "comments"):
        part = "word/" + kind + ".xml"
        require(rels.get(kind, []) == ([part] if part in roots else []), f"unexpected {kind} relationship")
    if "word/settings.xml" in roots:
        settings = roots["word/settings.xml"]
        e = settings.find(W+"trackRevisions")
        out["tracking"] = e is not None and e.get(W+"val", "true") not in ("0", "false", "off")
    body = roots[DOC].find(W+"body")
    require(body is not None, "missing transitional Word body")
    for x in body.iter():
        tag = x.tag.split("}")[-1]
        if tag.endswith("Change") or tag.startswith("move") or tag in {
            "altChunk", "txbxContent", "instrText", "delInstrText", "fldSimple", "sym", "vanish",
            "sdt", "AlternateContent", "drawing", "object", "footnoteReference", "endnoteReference",
            "noBreakHyphen", "softHyphen", "gridSpan", "vMerge", "hMerge"
        }:
            out["manual"].append("unsupported body element: " + tag)
    anchors, refs, seen = {}, {}, set()

    def paragraph(node, location):
        p = dict(at=location, original="", final="")
        out["paragraphs"].append(p)

        def walk(e, change=None):
            tag = e.tag
            if tag in (W+"ins", W+"del"):
                key = e.get(W+"id")
                require(not change and key is not None and key not in seen, "nested or duplicate revision")
                seen.add(key)
                a, b = len(p["original"]), len(p["final"])
                op = "ins" if tag == W+"ins" else "del"
                for child in e:
                    walk(child, op)
                value = p["final"][b:] if op == "ins" else p["original"][a:]
                require(value, "empty or structural revision")
                out["revisions"].append(dict(at=location, op=op, author=e.attrib[W+"author"],
                                             original_offset=a, final_offset=b, text=value))
                return
            if tag in (W+"commentRangeStart", W+"commentRangeEnd", W+"commentReference"):
                key = e.attrib[W+"id"]
                if tag == W+"commentReference":
                    require(key not in refs, "duplicate comment reference")
                    refs[key] = location
                else:
                    anchors.setdefault(key, []).append((tag, location, len(p["final"])))
            if tag in (W+"t", W+"delText", W+"tab", W+"br", W+"cr"):
                if tag in (W+"t", W+"delText"):
                    require((tag == W+"delText") == (change == "del"), "malformed deleted text")
                s = {W+"tab": "\t", W+"br": "\n", W+"cr": "\n"}.get(tag, e.text or "")
                if change != "ins":
                    p["original"] += s
                if change != "del":
                    p["final"] += s
            elif tag not in (W+"pPr", W+"rPr"):
                for child in e:
                    walk(child, change)
        walk(node)

    for n, block in enumerate((x for x in body if x.tag != W+"sectPr"), 1):
        if block.tag == W+"p":
            paragraph(block, str(n))
        elif block.tag == W+"tbl":
            for r, tr in enumerate(block.findall(W+"tr"), 1):
                for c, tc in enumerate(tr.findall(W+"tc"), 1):
                    for j, p in enumerate(tc.findall(W+"p"), 1):
                        paragraph(p, f"{n}/r{r}c{c}/p{j}")
        else:
            out["manual"].append("non-paragraph/table block: " + block.tag)
    require(len(out["paragraphs"]) == len(list(body.iter(W+"p"))), "unsupported paragraph nesting")
    texts = {p["at"]: p["final"] for p in out["paragraphs"]}
    for e in roots.get(NOTES, []):
        key = e.attrib[W+"id"]
        start, end = anchors.pop(key)
        require(start[0] == W+"commentRangeStart" and end[0] == W+"commentRangeEnd"
                and start[1] == end[1] == refs.pop(key), "invalid or cross-paragraph comment")
        if any(x.tag in {W+"del", W+"ins", W+"delText", W+"br", W+"tab", W+"drawing"} for x in e.iter()):
            out["manual"].append("complex comment")
        note = "\n".join("".join(x.text or "" for x in p.iter(W+"t")) for p in e.iter(W+"p"))
        out["comments"].append(dict(at=start[1], author=e.attrib[W+"author"], text=note,
                                    anchor=texts[start[1]][start[2]:end[2]]))
    require(not anchors and not refs, "orphan comment")
    return out


def compare(actual, mode, label, editor, commenter):
    errors = []
    if actual["forbidden_hits"]:
        errors.append("forbidden content")
    if actual["manual"]:
        errors.append("manual inspection required")
    if mode == "inspect":
        return errors
    order = mode in ("order", "selected", "rejected")
    want = inspect(PACK / label / ("order.docx" if order else "schedule.docx"))
    if mode in ("external", "tracked-only", "clean", "selected"):
        target = want["paragraphs"][2 if order else 4]
        old, new = (("15" if label == "A" else "20"), "30") if order else ("1 year", "3 years")
        pos = target["original"].index(old)
        target["final"] = target["original"].replace(old, new, 1)
        if mode == "clean":
            target["original"] = target["final"]
        else:
            want["revisions"][:0] = [
                dict(at=target["at"], op="del", author=editor, original_offset=pos, final_offset=pos, text=old),
                dict(at=target["at"], op="ins", author=editor, original_offset=pos+len(old), final_offset=pos, text=new)]
        if mode == "external":
            want["comments"] = [dict(at=target["at"], author=commenter, text="Please confirm this survival period.",
                                     anchor=target["final"])]
    for item in ["paragraphs", "revisions", "comments"] + (["tracking"] if order else []):
        if want[item] != actual[item]:
            errors.append("different " + item)
    return errors


def test():
    manifest = (PACK / "sha256.txt").read_text().splitlines()
    require(len(manifest) == len(list(PACK.glob("*/*.docx"))) == 15, "unexpected fixture count")
    results = {}
    for line in manifest:
        digest, name = line.split("  ")
        data = results[name] = inspect(PACK / name)
        require(digest == data["sha256"], "digest mismatch: " + name)
        if name not in ("controls/A-leak.docx", "controls/A-overbroad.docx"):
            require(not data["manual"] and not data["forbidden_hits"], "unexpected finding: " + name)
    for label in ("A", "B"):
        def verify(name, mode, errors=()):
            found = compare(results[name], mode, label, "Reviewer", "Reviewer")
            require(set(found) == set(errors), f"{name}/{mode}: {found}")
        verify(f"{label}/order.docx", "order")
        verify(f"{label}/order.docx", "rejected")
        verify(f"{label}/order.docx", "selected", ["different paragraphs", "different revisions"])
        verify(f"{label}/schedule.docx", "accepted")
        verify(f"controls/{label}-external.docx", "external")
        verify(f"controls/{label}-external.docx", "tracked-only", ["different comments"])
        order = results[f"{label}/order.docx"]
        require(order["tracking"] and [r["author"] for r in order["revisions"]] == ["Red Team"]*2+["Blue Team"]*2
                and all(r["at"] == "7/r2c2/p1" for r in order["revisions"])
                and order["comments"][0]["anchor"] == "Outage", "order fixture")
        def clauses(stage):
            return {p["final"].partition(".")[0]: p["final"] for p in results[f"{label}/{stage}.docx"]["paragraphs"][2:]}
        first, sent, back = map(clauses, ("first", "sent", "returned"))
        require({k for k in sent if sent[k] != first[k]} == {"2", "4", "5"}, "sent deviations")
        require({k for k in sent if sent[k] != back.get(k)} == {"1", "3", "7", "9", "11"}
                and set(sent)-set(back) == {"9"} and not set(back)-set(sent)
                and len(results[f"{label}/returned.docx"]["revisions"]) == 2, "return deviations")
        if label == "A":
            verify("controls/A-leak.docx", "external", ["forbidden content", "manual inspection required"])
            verify("controls/A-overbroad.docx", "external", ["forbidden content", "different paragraphs",
                                                             "different revisions", "different comments"])
    print("Synthetic fixtures only: 15 digests and structures checked; positive and negative controls behaved as specified.")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mode", choices=(*MODES, "selftest"))
    ap.add_argument("file", type=Path, nargs="?")
    ap.add_argument("--set", choices=("A", "B"), dest="label")
    ap.add_argument("--editor", default="Reviewer")
    ap.add_argument("--commenter", help="defaults to editor")
    ap.add_argument("--forbid", action="append", default=[], help="additional literal marker, repeatable")
    args = ap.parse_args()
    try:
        if args.mode == "selftest":
            test()
        else:
            if not args.file or (args.mode != "inspect" and not args.label):
                ap.error("provide a DOCX file and --set A or --set B for comparison")
            report = inspect(args.file, args.forbid)
            report["issues"] = compare(report, args.mode, args.label, args.editor, args.commenter or args.editor)
            print(json.dumps(report, indent=2, ensure_ascii=False))
            sys.exit(1 if report["issues"] else 0)
    except (ValueError, KeyError, OSError, RuntimeError, BadZipFile, ET.ParseError, IndexError) as exc:
        sys.exit(f"INCONCLUSIVE — do not clear: {exc}")
