"""
Read-only attendance dashboard endpoints (async / motor).

In server.py, AFTER `db` and `app` exist (next to your other include_router):

    from dashboard import build_router
    app.include_router(build_router(db, YOUR_ADMIN_DEPENDENCY))

Nothing else in the existing system is touched.
"""
from collections import defaultdict
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

WINDOW = 8          # look at the last 8 service dates
REGULAR_MIN = 6     # present at 6+ of those 8  -> "regular"
DRIFT_AFTER = 3     # missed the latest 3 in a row -> "drifting"
# Attendance statuses that mean the person was actually there
ATTENDED = ["Present", "First Time Visitor"]
# "Absent" means excused (the church knows why), so it is not counted as a miss
EXCUSED = "Absent"
# Member status for people on their first visit(s)
VISITOR_STATUS = "first time visitor"


def _clean(value) -> str:
    return (value or "").strip()


async def _all_dates(db) -> list:
    """Every date that has attendance recorded (oldest -> newest)."""
    return sorted(await db.attendance.distinct("date"))


def _window(all_dates: list, end: Optional[str] = None) -> list:
    """The WINDOW service dates ending at `end` (or at the latest date when end is None)."""
    if end:
        all_dates = [d for d in all_dates if d <= end]
    return all_dates[-WINDOW:]


async def _present_map(db, dates: list) -> dict:
    """member_id -> set of dates they were there (Present / First Time Visitor), within `dates`."""
    present = defaultdict(set)
    cursor = db.attendance.find(
        {"date": {"$in": dates}, "status": {"$in": ATTENDED}},
        {"_id": 0, "member_id": 1, "date": 1},
    )
    async for r in cursor:
        present[r["member_id"]].add(r["date"])
    return present


async def _excused_map(db, dates: list) -> dict:
    """member_id -> {date: reason} for services where they were marked Absent (excused)."""
    out = defaultdict(dict)
    cursor = db.attendance.find(
        {"date": {"$in": dates}, "status": EXCUSED},
        {"_id": 0, "member_id": 1, "date": 1, "reason": 1},
    )
    async for r in cursor:
        out[r["member_id"]][r["date"]] = _clean(r.get("reason"))
    return out


async def _last_attended_map(db, end: Optional[str] = None) -> dict:
    """member_id -> most recent date they were there (up to `end` when given)."""
    match = {"status": {"$in": ATTENDED}}
    if end:
        match["date"] = {"$lte": end}
    out = {}
    async for r in db.attendance.aggregate([
        {"$match": match},
        {"$group": {"_id": "$member_id", "last": {"$max": "$date"}}},
    ]):
        out[r["_id"]] = r["last"]
    return out


async def _build_rows(db, dates: list, hide_newer: bool = False) -> list:
    """hide_newer: when looking at a past period, leave out members who were only
    added after it and had never attended by then."""
    present = await _present_map(db, dates)
    excused_map = await _excused_map(db, dates)
    last_map = await _last_attended_map(db, dates[-1])
    rows = []
    fields = {"_id": 0, "id": 1, "first_name": 1, "surname": 1,
              "zone": 1, "group": 1, "phone_number": 1, "status": 1, "created_at": 1}
    async for m in db.members.find({}, fields):
        mid = m["id"]
        created = str(m.get("created_at") or "")[:10]
        if hide_newer and created and created > dates[-1] and mid not in last_map:
            continue
        attended = [d for d in dates if d in present.get(mid, ())]

        excused = [d for d in dates if d in excused_map.get(mid, {})]

        missed = 0                      # consecutive unexplained misses up to the latest date
        for d in reversed(dates):       # an excused absence ends the streak
            if d in present.get(mid, ()) or d in excused_map.get(mid, {}):
                break
            missed += 1

        if mid not in last_map:
            band = "inactive"           # on the list but never recorded as attending
        elif not attended:
            band = "lapsed"             # came in the past, but not once in the last 8 services
        elif _clean(m.get("status")).lower() == VISITOR_STATUS:
            band = "visitor"            # first-time visitor who came in the last 8 services
        elif missed >= DRIFT_AFTER:
            band = "drifting"           # was coming recently, then missed the latest 3
        elif len(attended) >= REGULAR_MIN:
            band = "regular"
        else:
            band = "occasional"

        rows.append({
            "id": mid,
            "name": f"{_clean(m.get('first_name'))} {_clean(m.get('surname'))}".strip(),
            "zone": _clean(m.get("zone")) or "No zone",
            "group": _clean(m.get("group")),
            "status": _clean(m.get("status")),
            "attended": attended,
            "excused": excused,
            "came": len(attended),
            "missed": missed,
            "band": band,
            "last_attended": last_map.get(mid),
        })
    return rows


def build_router(db, admin_dependency) -> APIRouter:
    """admin_dependency: the same login check your other admin routes use.
    It is required on purpose: these routes expose phone numbers."""
    router = APIRouter(prefix="/api/dashboard", tags=["dashboard"],
                       dependencies=[Depends(admin_dependency)])

    @router.get("/summary")
    async def summary(
        zone: Optional[str] = Query(None, description="Filter by zone name"),
        end: Optional[str] = Query(None, description="Show the services up to this date (YYYY-MM-DD)"),
    ):
        all_dates = await _all_dates(db)
        dates = _window(all_dates, end)
        if not dates:
            return {"dates": [], "available": list(reversed(all_dates)), "cards": None,
                    "weekly": [], "split": None, "zones": [], "followup": [], "visitors": []}

        rows = await _build_rows(db, dates, hide_newer=dates[-1] != all_dates[-1])

        # Zone comparison always uses everyone, so the chart stays comparable
        by_zone = defaultdict(list)
        for r in rows:
            by_zone[r["zone"]].append(r)
        zones = []
        for name, rs in sorted(by_zone.items()):
            seen = [r for r in rs if r["attended"] and r["band"] != "visitor"]   # members who came in the window
            marks = sum(len(r["attended"]) for r in seen)
            denom = sum(len(dates) - len(r["excused"]) for r in seen)   # excused services don't count against them
            zones.append({
                "zone": name,
                "members": len(rs),
                "attendees": len(seen),
                "lapsed": sum(r["band"] == "lapsed" for r in rs),
                "inactive": sum(r["band"] == "inactive" for r in rs),
                "rate": round(100 * marks / denom) if denom else 0,
                "drifting": sum(r["band"] == "drifting" for r in rs),
                "last_sunday": sum(dates[-1] in r["attended"] for r in rs),
            })

        # Everything else respects the zone filter
        sel = [r for r in rows if not zone or r["zone"].lower() == zone.strip().lower()]
        split = {b: sum(r["band"] == b for r in sel)
                 for b in ("regular", "occasional", "drifting", "visitor", "lapsed", "inactive")}
        # Most engaged first: people who came often and only just stopped
        followup = sorted((r for r in sel if r["band"] == "drifting"),
                          key=lambda r: (-r["came"], r["missed"]))[:20]
        # Most recent visitors first
        visitors = sorted((r for r in sel if r["band"] == "visitor"),
                          key=lambda r: r["last_attended"] or "", reverse=True)[:20]

        return {
            "dates": dates,
            "available": list(reversed(all_dates)),   # newest first, for the period picker
            "cards": {
                "last_sunday": sum(dates[-1] in r["attended"] for r in sel),
                "avg_attendance": round(sum(len(r["attended"]) for r in sel) / len(dates)),
                "regulars": split["regular"],
                "members": len(sel),
                "need_followup": split["drifting"],
                "visitors": split["visitor"],
                "excused_last_sunday": sum(dates[-1] in r["excused"] for r in sel),
            },
            "weekly": [{"date": d, "present": sum(d in r["attended"] for r in sel)}
                       for d in dates],
            "split": split,
            "zones": zones,
            "followup": [{
                "id": r["id"], "name": r["name"], "zone": r["zone"], "status": r["status"],
                "came": r["came"], "weeks_missed": r["missed"],
                "last_attended": r["last_attended"],
            } for r in followup],
            "visitors": [{
                "id": r["id"], "name": r["name"], "zone": r["zone"],
                "came": r["came"], "weeks_missed": r["missed"],
                "last_attended": r["last_attended"],
            } for r in visitors],
        }

    @router.get("/members/{member_id}")
    async def member_profile(member_id: str, end: Optional[str] = Query(None)):
        m = await db.members.find_one({"id": member_id}, {"_id": 0})
        if not m:
            raise HTTPException(status_code=404, detail="Member not found")

        dates = _window(await _all_dates(db), end)
        present = (await _present_map(db, dates)).get(member_id, set())
        excused = (await _excused_map(db, dates)).get(member_id, {})
        counted = len(dates) - len(excused)      # excused services don't count against them
        last_query = {"member_id": member_id, "status": {"$in": ATTENDED}}
        if dates:
            last_query["date"] = {"$lte": dates[-1]}
        last = await db.attendance.find_one(last_query, {"_id": 0, "date": 1}, sort=[("date", -1)])
        phone = _clean(m.get("phone_number"))

        return {
            "id": member_id,
            "name": f"{_clean(m.get('first_name'))} {_clean(m.get('surname'))}".strip(),
            "zone": _clean(m.get("zone")) or "No zone",
            "group": _clean(m.get("group")),
            "status": _clean(m.get("status")),
            "phone": phone,
            "call_link": f"tel:{phone}" if phone else None,
            "last_attended": last["date"] if last else None,
            "rate": round(100 * len(present) / counted) if counted else 0,
            "history": [{"date": d, "present": d in present,
                         "excused": d in excused, "reason": excused.get(d, "")}
                        for d in dates],
        }

    return router
