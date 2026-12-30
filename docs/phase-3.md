# Match analysis

The live page lazy-loads analysis on demand and shares the round history.
Only recorded vectors count as shots. The contact origin is (lineM, −8.5 m).
Positive X is leg side, positive Z points up the map. The rope is 63 m.
Every action uses the delivery sequence, including repeated illegal balls.

The pitch map samples replay at pitchTime. lineM is measured at contact.
Length is measured from the striker’s stumps. Full is below 4 m, good
is 4 to below 6 m and short starts at 6 m. Density cells span 0.5 m
laterally and 1 m in length. Outside points remain in the list and totals.
Zone selection narrows the list while the plot retains all filtered balls.

Momentum uses the selected prefix. The projection is runs × 120 / legal
balls, frozen at completion. Boundaries and wickets mark turning points.
The worker computes independent win and tie recurrences, rolling legal-ball
layers over wickets and runs needed. Illegal deliveries reduce the deficit
without consuming a ball. Free hits suppress wickets. A deficit of one at
exhaustion is a tie. Whole percentages allocate the remaining share to loss.
These are simulator probabilities, uncalibrated against real matches.

Player totals use the official scorecard. Dots are scoreless legal balls.
Partnerships require continuous history from the innings start, matching
striker, over and official totals. Byes change ends but are not conceded
by the bowler. Penalty extras leave the strike unchanged. Strike switches
again at each completed over, after replacing a dismissed striker.

Director pushes toward release and cuts 55 ms after recorded contact.
It uses the posed ball, including the bowler’s hand, then pans toward the
fielding play or frames the wicket and keeper. Seeking reconstructs the
camera from sequence and playhead. No timing or simulator changes are needed.
