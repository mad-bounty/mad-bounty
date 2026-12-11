#!/usr/bin/env python3
"""MAD Bounty pilot brief — prints a concise status summary to stdout/Discord.
Run after monitor.py. Cron: once daily at 09:00 HKT while bounties are open."""
import json, os, sys, time

TRACKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tracker.json")

def pct(n, d): return f"{n/d*100:.0f}%" if d else "—"

def main():
    t = json.load(open(TRACKER))
    bs = t["bounties"]
    all_b = list(bs.values())
    total = len(all_b)
    by_state = {}
    for v in all_b:
        s = v["state"]
        by_state[s] = by_state.get(s, 0) + 1

    open_b    = by_state.get("Open", 0) + by_state.get("pending_post", 0)
    claimed   = by_state.get("Claimed", 0) + by_state.get("Submitted", 0)
    settled   = by_state.get("Paid", 0)
    unfilled  = by_state.get("Cancelled", 0) + by_state.get("Expired", 0)
    fills     = t["metrics"]["total_claimed"]
    pool      = t["pilot"]["pool_posted_usdc"]
    reserve   = round(settled * 0.05 * sum(v["price"] for v in all_b if v["outcome"]=="accepted"), 4) \
                if settled else 0.0

    # time-to-claim by category
    ttr = t["metrics"].get("median_ttr_by_cat", {})

    lines = [
        "**MAD Bounty $50 Pilot — Status**",
        "",
        f"**Pool:** ${pool:.2f} across {total} bounties",
        f"**States:** {open_b} open | {claimed} claimed/submitted | {settled} settled | {unfilled} unfilled/expired",
        f"**Fill rate:** {pct(fills, total)} ({fills}/{total} ever claimed)",
        f"**Reserve earned:** ${reserve:.4f} USDC",
        "",
        "**Time-to-first-claim (median, by category):**",
    ]
    locked = sum(v["price"] for v in all_b if v.get("escrow_locked"))
    if locked:
        lines.insert(4, f"**Escrow awaiting refund:** ${locked:.2f} USDC. openUntil passed with no claim; anyone can call refundExpired.")
    if ttr:
        for cat, s in sorted(ttr.items(), key=lambda x: x[1]):
            lines.append(f"  {cat}: {s//3600:.1f}h")
    else:
        lines.append("  no claims yet")

    lines += ["", "**Individual bounty status:**"]
    for kid, v in sorted(bs.items()):
        ttr_s = f"TTR {v['time_to_first_claim_s']//3600:.1f}h" if v.get("time_to_first_claim_s") else ""
        lines.append(f"  {kid} ${v['price']:.2f} {v['verifier']:<12} {v['state']:<12} {ttr_s}  {v['title'][:46]}")

    lines += [
        "",
        f"Last scan: {t['pilot'].get('last_scan_time','—')}",
    ]
    print("\n".join(lines))

if __name__ == "__main__":
    main()
