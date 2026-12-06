# Rubik's Cube solver

Entry for make.fun bounty `rubiks-cube-solver-01-run-20261206`.

`main.ts` (Node 22, built-ins only) is an original implementation of
Kociemba's two-phase algorithm. Move and pruning tables are generated at
startup. Phase-1 solutions are enumerated in increasing length and phase 2
is completed optimally (IDA*) for each, keeping the shortest total; each
cube is tried from six views (three UD-axis choices, direct and inverse).
Search uses a fixed deterministic node budget — no clock, no randomness —
so repeated runs agree byte for byte.

Run locally:

```
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
