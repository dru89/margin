---
title: "[gdocs-sync #26 fixture] comments in table cells"
---

Fixture for in-place table patching. Each ANCHn token has a comment on it.

## Text edits

| Case | Cell |
| --- | --- |
| before | pre added before ANCHA post |
| after | pre ANCHB added after post |
| inside | ANCHC extra middle words end |
| styles | **bold ANCHD** with [a link](https://example.com/d) and more |
| multi-line | first line edited<br>second ANCHE line |
| replaced | keep NEWF keep |
| untouched | stay ANCHG stay |

## Rows

| # | Item | Owner |
| --- | --- | --- |
| 2 | row two | Ops |
| 2b | inserted before | Ops |
| 3 | commented ANCHH row | Identity |
| 3b | inserted after | Ops |
| 4 | row four | Ops |

## Columns A (remove before, add after)

| Middle | Added | Right |
| --- | --- | --- |
| m1 | a1 | r1 |
| commented ANCHI cell | a2 | r2 |
| m3 | a3 | r3 |

## Columns B (add before, remove after)

| Added | Left | Middle |
| --- | --- | --- |
| a1 | l1 | m1 |
| a2 | l2 | commented ANCHJ cell |
| a3 | l3 | m3 |
