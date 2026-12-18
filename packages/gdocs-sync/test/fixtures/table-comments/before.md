---
title: "[gdocs-sync #26 fixture] comments in table cells"
---

Fixture for in-place table patching. Each ANCHn token has a comment on it.

## Text edits

| Case | Cell |
| --- | --- |
| before | pre ANCHA post |
| after | pre ANCHB post |
| inside | ANCHC middle words end |
| styles | **bold ANCHD** with [a link](https://example.com/d) |
| multi-line | first line<br>second ANCHE line |
| replaced | keep ANCHF keep |
| untouched | stay ANCHG stay |

## Rows

| # | Item | Owner |
| --- | --- | --- |
| 1 | row one | Ops |
| 2 | row two | Ops |
| 3 | commented ANCHH row | Identity |
| 4 | row four | Ops |
| 5 | row five | Ops |

## Columns A (remove before, add after)

| Gone | Middle | Right |
| --- | --- | --- |
| g1 | m1 | r1 |
| g2 | commented ANCHI cell | r2 |
| g3 | m3 | r3 |

## Columns B (add before, remove after)

| Left | Middle | Gone |
| --- | --- | --- |
| l1 | m1 | x1 |
| l2 | commented ANCHJ cell | x2 |
| l3 | m3 | x3 |
