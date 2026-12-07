# rubiks-solver-ts

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/razelyn0508-hue/rubiks-solver-ts/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/razelyn0508-hue/rubiks-solver-ts/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A two-phase (Kociemba) Rubik's Cube solver in a single TypeScript file, built
for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty.
It answers 10 scrambled cubes (16–18 move scrambles) with short half-turn-metric
solutions, scored against par (scramble length − 2).

## How it works

- **Geometry from scratch.** Facelet positions are built from 3D coordinates
  in Kociemba's facelet order (U, R, F, D, L, B). Face moves are 90° layer
  rotations; cubie permutation/orientation tables are derived from the
  facelet permutations, so there are no hand-copied move tables to mistype.
- **Phase 1** brings the cube into the subgroup ⟨U, D, R2, L2, F2, B2⟩ using
  twist, flip, and UD-slice coordinates, pruned by pairwise BFS tables
  (twist×slice, flip×slice, twist×flip) plus an exact phase-1 distance
  pattern database (BFS to depth 7 over the full twist×flip×slice state,
  13.6M states) that cuts the detour paths the pairwise bounds miss.
  Corner-permutation and UD-edge-order distance tables prune branches
  that cannot beat the incumbent total.
- **Phase 2** solves inside the subgroup with corner-permutation,
  edge-permutation, and slice-permutation coordinates, pruned by
  corner×slice and edge×slice tables. Phase 2 results are cached with
  proven lower/upper bounds.
- **Search.** Phase 1 entries are enumerated by increasing depth; each entry
  is finished with an optimal phase 2 search (transposition table +
  lower/upper-bound cache) and the shortest total is kept. The search runs
  on six variants of the cube — three axes (UD, RL, FB, via whole-cube
  rotation conjugation) × normal/inverse — because each axis subgroup gives
  a different decomposition and often a shorter total. A shared node pool
  is allocated across the 10 cubes in proportion to squared headroom
  (current length − 14), so harder cubes get more search.
- **Determinism.** Search effort is budgeted by node count, never by the
  wall clock, and every candidate solution is verified against an internal
  facelet simulator before it is accepted. Two executions write identical
  bytes. All tables are generated at runtime; the repository ships no
  precomputed data.

## Interface

`node main.ts` (Node 22, no dependencies) reads each instance's
`/input/<instance>/cube.txt` (54-letter facelet string) and writes
`/output/<instance>/solution.txt` with space-separated moves
(`U`, `R2`, `F'`, …). Input/output directories can be overridden with
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` for local runs.

## Benchmark

Local benchmark on random 16–18 move scrambles (no same-face neighbours),
10 cubes per set, scored as 200 + 800·min(1, par/moves)² per cube
(score = 100 × the per-cube sum, max 1,000,000):

| Set | Score | Avg moves | Solve time |
| --- | ---: | ---: | ---: |
| 1 | 822,326 | 17.30 | 26.3 s |
| 2 | 819,905 | 16.80 | 25.4 s |
| 3 | 850,512 | 16.50 | 26.4 s |
| 4 | 818,237 | 16.80 | 26.2 s |
| 5 | 742,548 | 18.30 | 27.0 s |

Mean score **810,706** over the 5 sets (50 cubes), average solution
17.14 moves. Table generation takes ~3.6 s; total wall time per set is
~30 s locally (Node 24, single thread), peak memory ~364 MB.
Correctness checks: 200 random 16–18 move scrambles all solved and
verified against the facelet simulator; two executions on the same
input produce byte-identical output.

---

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards
