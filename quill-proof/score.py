"""Descriptive, one pre-registered task/host/path per CSV. No superiority verdict."""
import csv
import json
import math
import random
from statistics import median
import sys

FIELDS = ("person task cell product packet period status setup_s elapsed_s correct aided critical_hits "
          "false_flags false_passes abstentions opportunities wrong_span wrong_side leaks losses overwrites "
          "duplicates clicks help_requests wrong_turns ease evidence").split()
COUNTS = FIELDS[FIELDS.index("correct"):FIELDS.index("ease")]
SAFETY = ["wrong_span", "leaks", "losses", "overwrites"]
TARGETS = {"first": 1, "return": 4, "word": 0, "handoff": 0, "conflict": 0}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def analyze(rows):
    pairs, status = {}, {}
    check(rows, "no observations")
    check(len({(r["task"], r["cell"]) for r in rows}) == 1, "mix of tasks or test cells")
    task, cell = rows[0]["task"], rows[0]["cell"]
    check(task in TARGETS and cell.strip(), "invalid task/cell")
    for i, r in enumerate(rows, 2):
        err = f"invalid row {i}"
        check(set(r) == set(FIELDS) and all(v is not None for v in r.values()), err)
        prod, state = r["product"], r["status"]
        check(r["person"].strip() and r["evidence"].strip() and prod in ("Q", "G")
              and state in ("unsupported", "finished", "blocked", "timeout")
              and r["packet"] in ("A", "B") and r["period"] in ("1", "2"), err)
        pair = pairs.setdefault(r["person"], {})
        check(prod not in pair, err + ": duplicate person/product")
        pair[prod] = r
        status.setdefault(prod, {}).setdefault(state, 0)
        status[prod][state] += 1
        if state == "unsupported":
            check(not any(r[k] for k in FIELDS[7:-1]), err + ": unsupported must not have outcomes")
            continue
        for key in COUNTS:
            r[key] = int(r[key])
            check(r[key] >= 0, err)
        for key in ("setup_s", "elapsed_s"):
            r[key] = float(r[key])
            check(math.isfinite(r[key]) and r[key] >= 0, err)
        if r["ease"]:
            r["ease"] = int(r["ease"])
            check(1 <= r["ease"] <= 7, err)
        check(r["elapsed_s"] > 0 and r["aided"] <= 1 and r["correct"] <= 1
              and r["critical_hits"] <= TARGETS[task] and r["abstentions"] <= r["opportunities"]
              and (not r["correct"] or (state == "finished" and r["critical_hits"] == TARGETS[task]
                   and not any(r[k] for k in SAFETY))), err)
        r["unaided"] = r["correct"] and not r["aided"]

    supported = [r for r in rows if r["status"] != "unsupported"]
    out = dict(task=task, cell=cell, status=status,
               safety_events_all_attempts={k: sum(r[k] for r in supported) for k in SAFETY})
    common = []
    for pair in pairs.values():
        if set(pair) == {"Q", "G"}:
            q, g = pair["Q"], pair["G"]
            check(q["packet"] != g["packet"] and q["period"] != g["period"], "invalid crossover")
            if "unsupported" not in (q["status"], g["status"]):
                common.append((q, g))
    out.update(common_pairs=len(common), people_outside_pairs=len(pairs)-len(common))
    for prod, index in [("Q", 0), ("G", 1)]:
        arm = [pair[index] for pair in common]
        if not arm:
            continue
        sums = {k: sum(r[k] for r in arm) for k in [*COUNTS, "unaided"]}
        ease = [r["ease"] for r in arm if r["ease"]]
        out[prod] = dict(paired_counts=sums, critical_total=TARGETS[task]*len(arm),
                         unaided_correct_rate=sums["unaided"]/len(arm),
                         median_setup_s=median(r["setup_s"] for r in arm),
                         ease_n=len(ease), median_ease=median(ease) if ease else None)
    times = [(q["elapsed_s"], g["elapsed_s"]) for q, g in common if q["unaided"] and g["unaided"]]
    out["correct_unaided_pairs"] = len(times)
    if times:
        def gain(sample):
            a, b = zip(*sample)
            return 1 - median(a)/median(b)
        out.update(Q_median_s=median(a for a, _ in times), G_median_s=median(b for _, b in times),
                   relative_time_reduction=gain(times))
        if len(times) > 1:
            rng = random.Random(1701)
            draws = sorted(gain(rng.choices(times, k=len(times))) for _ in range(10000))
            out["paired_percentile_95"] = [draws[249], draws[9749]]
    return out


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 score.py blank | python3 score.py trials.csv")
    if sys.argv[1] == "blank":
        csv.writer(sys.stdout).writerow(FIELDS)
    else:
        try:
            with open(sys.argv[1], newline="", encoding="utf-8-sig") as stream:
                reader = csv.DictReader(stream)
                check(reader.fieldnames == FIELDS, "use the unmodified blank header")
                print(json.dumps(analyze(list(reader)), indent=2))
        except (ValueError, OSError, KeyError, csv.Error) as exc:
            sys.exit(f"No summary: {exc}")
