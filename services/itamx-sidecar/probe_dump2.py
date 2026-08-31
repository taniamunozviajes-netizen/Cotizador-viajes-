from __future__ import annotations
import json
from itamx.client import MatrixClient
from probe_dump_struct import build


def main():
    with MatrixClient(timeout=120.0) as c:
        resp = c._post_batch(build(), "/v1/search")
    cal = resp.get("calendar") or {}
    shown = 0
    for month in cal.get("months") or []:
        mm, yy = month.get("month"), month.get("year")
        for week in month.get("weeks") or []:
            for day in week.get("days") or []:
                td = day.get("tripDuration") or {}
                opts = td.get("options") or []
                if not opts:
                    continue
                dnum = day.get("date")
                print(f"\n=== DIA {yy}-{mm:02d}-{int(dnum):02d}  (day.solutionCount={day.get('solutionCount')}) ===")
                print("  day keys:", list(day.keys()))
                # cualquier campo tipo precio a nivel day:
                for k, v in day.items():
                    if k != "tripDuration" and ("price" in k.lower() or "min" in k.lower()):
                        print(f"    day.{k} = {v}")
                print("  tripDuration keys:", list(td.keys()))
                for k, v in td.items():
                    if k != "options" and ("price" in k.lower() or "min" in k.lower()):
                        print(f"    tripDuration.{k} = {v}")
                print(f"  #options={len(opts)}")
                for i, opt in enumerate(opts):
                    print(f"    opt[{i}] keys={list(opt.keys())}  tripLength={opt.get('tripLength')}  minPrice={opt.get('minPrice')}  hasSolution={bool(opt.get('solution'))}")
                shown += 1
                if shown >= 5:
                    return


if __name__ == "__main__":
    main()
