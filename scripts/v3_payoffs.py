#!/usr/bin/env python3
"""Offline v3 architecture model, not a contract test. Integer token units.

Binding corrections modelled here:
  * tip T must satisfy 0 < T <= floor(R/20) at post time;
  * named-judge review expiry is unresolved: D returns to the worker and R is
    allocated to a fixed-beneficiary pull credit for the dead address (sink B),
    with no fee and no refund to the poster;
  * closing never calls the token: B is an allocation to the dead address credit,
    not a transfer and not a supply burn;
  * only MAD has rejection cooling, and only the poster reverses it; named
    rejection is immediate.
"""
from argparse import ArgumentParser
from fractions import Fraction

# Outcome -> (principal disposition, expiry). Failed rule attempts do not close.
#   open    : cancel / open expiry, both principals refunded
#   miss    : first or revised delivery missing, stake sunk
#   pay     : accepted, timeout-paid MAD, or atomic rule, fee charged
#   sink    : named-judge silence, D returned, R sunk to dead credit, no fee
#   destroy : cooling expiry / revised delivery missing, R and D sunk
PATHS = {
    'cancel': ('open', False), 'open_expiry': ('open', True),
    'first_miss': ('miss', True), 'rule_fail_then_idle': ('miss', True),
    'rule_pass': ('pay', False), 'mad_accept': ('pay', False),
    'named_accept': ('pay', False), 'reverse': ('pay', False),
    'mad_timeout': ('pay', True), 'named_timeout': ('sink', True),
    'cooling_expiry': ('destroy', True), 'revision_miss': ('destroy', True),
}


def check(condition, context):
    if not condition:
        raise AssertionError(context)


def valid_tip(r, t):
    """Post rule: reward R > 0 and 0 < T <= floor(R/20)."""
    return r > 0 and 0 < t <= r // 20


def settle(path, r, t):
    check(valid_tip(r, t), ('tip', path, r, t))
    kind, expired = PATHS[path]
    d = 0 if kind == 'open' else r
    f = r // 20 if kind == 'pay' else 0
    # Gross credits: poster, worker, judge, caller, fee destination, sink (dead credit).
    p = r if kind in ('open', 'miss') else 0
    if kind == 'pay':
        w = d + r - f
    elif kind == 'sink':
        w = d  # stake returned, reward never paid
    else:
        w = 0
    b = {'miss': d, 'destroy': r + d, 'sink': r}.get(kind, 0)
    gross = (p + (0 if expired else t), w, 0, t if expired else 0, f, b)
    context = (path, r, t, gross)
    check(min(gross) >= 0, context)
    check(sum(gross) == r + t + d, context)
    # Net relative to funding: P funded R+T, W funded D.
    net = tuple(x - y for x, y in zip(gross, (r + t, d, 0, 0, 0, 0)))
    check(sum(net) == 0, context)
    return net


def verify(r, t):
    check(valid_tip(r, t), ('tip', r, t))
    f = (5 * r) // 100
    check(f == r // 20, ('fee', r))
    paid = (-r, r - f, 0, 0, f, 0)
    burn = (-r - t, -r, 0, t, 0, 2 * r)
    miss = (-t, -r, 0, t, 0, r)
    refund = (-t, 0, 0, t, 0, 0)
    silence = (-r - t, 0, 0, t, 0, r)
    expected = dict(cancel=(0,) * 6, open_expiry=refund, first_miss=miss,
                    rule_fail_then_idle=miss, rule_pass=paid, mad_accept=paid,
                    named_accept=paid, reverse=paid, named_timeout=silence,
                    mad_timeout=(-r - t, r - f, 0, t, f, 0),
                    cooling_expiry=burn, revision_miss=burn)
    check(expected.keys() == PATHS.keys(), 'coverage')
    for path, reference in expected.items():
        net = settle(path, r, t)
        check(net == reference, (path, r, t, net, reference))
    # Named silence returns D exactly and sinks R with no fee; poster never recovers R.
    p, w, j, k, fee, b = settle('named_timeout', r, t)
    check(w == 0, ('stake return', r, t))
    check(p == -r - t and b == r and fee == 0, ('sink', r, t))
    # Self-close by the poster or a colluding judge cannot recapture principal:
    # poster + caller == honest-pay poster net (-R), and worker loses A = R - f.
    check(p + k == paid[0], ('coalition', r, t))
    check(w - paid[1] == -(r - f), ('worker loss', r, t))
    # Named silence is strictly worse for the poster than honest payment by T > 0.
    check(silence[0] - paid[0] == -t and t > 0, ('no silence saving', r, t))
    check(paid[1] - burn[1] == 2 * r - f, 'worker swing')
    return len(expected)


def examples():
    pay = settle('mad_accept', 100, 2)
    silence = settle('named_timeout', 100, 2)
    timeout = settle('mad_timeout', 100, 2)
    check(pay == (-100, 95, 0, 0, 5, 0), 'pay')
    check(silence == (-102, 0, 0, 2, 0, 100), 'silence')
    check(silence[0] - pay[0] == -2, 'poster loses T on silence')
    check(silence[1] - pay[1] == -95, 'worker unpaid A')
    check(silence[0] + silence[3] == pay[0], 'self-close no principal gain')
    check(timeout[0] - (pay[0] - 3) == 1, 'skip review')
    honest = pay[1] - 40
    junk = Fraction(4, 5) * timeout[1] + Fraction(1, 5) * (-100) - 1
    check((honest, junk) == (55, 55), 'indifference')
    check(Fraction(1, 5) * 195 - 30 == 9, 'revision vs abandonment')
    print('Examples R=100 T=2: silence costs poster 2 more and worker loses 95; '
          'self-close saves no principal; skip review gains 1; '
          'honest=junk=55 at 20% burn; revision gain 9')


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--reward', type=int, default=100)
    parser.add_argument('--tip', type=int, default=2)
    args = parser.parse_args()
    if not valid_tip(args.reward, args.tip):
        parser.error('require reward > 0 and 0 < tip <= floor(reward/20)')
    rewards = [*range(1, 102), 10**6, 10**18, 2**120]
    count = 0
    for r in rewards:
        cap = r // 20
        for t in sorted({0, 1, max(cap - 1, 0), cap, cap + 1}):
            if valid_tip(r, t):
                count += verify(r, t)
            else:
                try:
                    settle('cancel', r, t)
                except AssertionError:
                    pass
                else:
                    raise AssertionError(('invalid tip accepted', r, t))
    print(f'PASS: {count} grid rows; {verify(args.reward, args.tip)} requested rows')
    print('net: path P W J K F B')
    for path in PATHS:
        print(path, *settle(path, args.reward, args.tip))
    examples()


if __name__ == '__main__':
    main()
