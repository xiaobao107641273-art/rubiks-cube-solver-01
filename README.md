[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/xiaobao107641273-art/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/xiaobao107641273-art/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

# Rubik's Cube Solver

A fast, deterministic 3x3x3 Rubik's Cube solver in a single `main.ts` (Node 22, no
dependencies), built for make.fun's
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
bounty ($150 in USDC).

Try make.fun yourself: https://make.fun/r/mka704mv

## How it works

My own implementation of Herbert Kociemba's two-phase algorithm:

- A cubie model with Kociemba coordinates (corner/edge orientation, slice edges, corner
  and edge permutations) and move + pruning tables built at start-up.
- Iterative-deepening two-phase search (phase 1 to the subgroup `<U, D, R2, F2, L2, B2>`,
  then phase 2 inside it), keeping the shortest solution found.
- The search runs in three orientations of the cube (U/D, F/B and L/R as the phase-1 axis)
  and on the inverse cube, keeping the best of the four — different orientations find
  different-length solutions.
- The search is cut off by counted nodes, never by the clock, so two runs on the same set
  write byte-identical answers.

## Usage

The program answers a whole set in one run: it reads `/input/<id>/cube.txt` (54-letter
facelet string, Kociemba order) for each instance and writes
`/output/<id>/solution.txt` (moves separated by spaces, half-turn metric).

```sh
node main.ts
```

Local run on the practice set (as the kit documents):

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Results

On the kit's practice set (10 cubes, 60 s wall for the whole set):

- Score **696,672 / 1,000,000** (baseline two-phase 1.0.0: 585,405)
- Solution lengths: 19, 20, 20, 20, 19, 19, 20, 19, 20, 16 (mean 19.2)
- Runtime about 17 s on one CPU, well inside the 60 s budget; two runs are
  byte-identical.

## License

MIT. See [LICENSE](LICENSE).
