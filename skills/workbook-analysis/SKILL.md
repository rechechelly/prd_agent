---
name: workbook-analysis
description: Analyze online workbooks and document tables. Import CSV or Excel data, join by unique keys across sheets or files, calculate quotes, discounts, ratios and totals, write and verify formulas, or deliver grouped reports and pivot sheets.
---

# Workbook analysis

Determine whether the user wants an answer, an update, a report document or a new sheet. Answer analysis questions without writing. Respect explicit destinations. A referenced range provides context. Infer the position of a requested new column from the layout. Preserve the source language and exact header names.

## Compute at the source

- Use sheet IDs, dimensions and first_row already supplied. Inspect only missing details such as multi-row headers, subtotal rows or units. Do not combine evaluate with range or query. For counts use count without multiply_by or adjustments. To total a column of numeric flags use sum. Batch related requests in read_online_file.list. Read document table metadata with view:"tables".
- Compute via read_online_file({id,sheet,range,query}). Include headers. Use query.where for status and dates consistently across periods, groups and totals. Inspect warnings and matched_rows. Distinguish no records from zero. Group by both code and name when both are required. Use returned totals.
- Define named metrics in one query and combine them via calculated. For ratios use divide and percent:true. Divide totals for an overall rate. For monthly payments use rounding:"group" so the total reconciles with displayed amounts, or "final" for explicit end-of-period rounding.
- For ranking add top:{"metric":"Revenue","limit":5} with the exact name of a sum or count. Use each ranked row with its corresponding share and cumulative share.
- Join a main sheet or document table with query.lookup. Use unique foreign_key and check for duplicate and missing keys. Prefer @Header on each side. Column letters are absolute in the source and lookup.B is column B of the lookup table. Keep exact units and date boundaries.

For example, combine document quantities with prices in a separate workbook.

```json
{"id":"orders","table":"T1","range":"A1:B100","query":{"lookup":{"id":"catalog","sheet":"Prices","range":"A1:C50","key":"@SKU","foreign_key":"@SKU"},"group_by":[{"column":"lookup.B"}],"metrics":[{"name":"Amount","op":"sum","column":"B","multiply_by":"lookup.C"}]}}
```

For January refund rates by region use a half-open date range.

```json
{"id":"orders","sheet":"Sales","range":"A1:E80","query":{"where":[{"column":"A","op":"gte","value":"2026-01-01"},{"column":"A","op":"lt","value":"2026-02-01"}],"group_by":[{"column":"B"}],"metrics":[{"name":"Sales","op":"sum","column":"D"},{"name":"Refunds","op":"sum","column":"E"}],"calculated":[{"name":"Rate","op":"divide","left":"Refunds","right":"Sales","percent":true}]}}
```

## Import processed data

Use the online query tools directly when they cover the requested calculation. For custom processing in bash, open the latest read-only path supplied for the online file or the uploaded originalFile. Workbooks on disk contain JSON with formula source. Use return_ranges or read_online_file for calculated values. Write CSV, TSV, XLS or XLSX output in the task directory. Count the header when positioning totals after an import. Compare the destination keys and calculated totals against the source. Use the upload's originalFile directly for an unchanged import.

Submit the task-relative path in edit_online_table operations. For a new workbook use the same operation in write_online_file on Sheet1. For example, import an Excel range and then calculate a live column.

```json
{"id":"report","base_version":"<content_version>","operations":[{"op":"import_file","path":"metrics.xlsx","source_sheet":"Trials","source_range":"A2:C20","sheet":"Sales","cell":"A2"},{"op":"fill_range","sheet":"Sales","range":"D2:D20","formula":"=B2*C2"}],"return_ranges":[{"sheet":"Sales","range":"A2:D3"}]}
```

The default source is the used range of the first sheet. The default destination starts at A1. An import overwrites the rectangle including blanks, so check the destination first. Imports copy values only. Excel formulas need cached values. Write live formulas separately. For document tables replace sheet with table, e.g. {"op":"import_file","path":"summary.csv","table":"T1","cell":"A2"}. Keep selected edits inside the selection. To append a new table use table:"new" at A1 with headers in the first row. For return_ranges or assertions use table:"new" if the call creates one table, or the final table ID (T1, T2, …) if it creates several. Make further edits in a later call.

## Deliver

- Report verified results keyed by period, group and metric. Compare only equivalent periods and definitions. Follow the user's requested scope and language.
- For static reports submit query_to_sheet with source sheet, range, query and an unused name. Reuse the full working query, including lookup, filters and sum with multiply_by for cross-file revenue. It creates the sheet. For a pivot set two group_by dimensions, one sum or count and a top-level pivot_column matching the source letter of one dimension. Inspect reports for totals, range and total_row.
- For live results use edit_online_table({id,base_version,operations}) with the supplied content_version. For a new workbook use write_online_file with parent_id, title, type:"spreadsheet" and operations. Start with Sheet1 or rename it. Submit structural edits and writes together. Use set_cells for distinct values and fill_range for one pattern, with the formula for the top-left cell. Lock fixed references like $H$1. Use one horizontal fill per monthly source sheet since names do not shift. Set style.numberFormat with the formula.
- For repeated text set value. For a sequence use series:{"start":100,"step":-5,"axis":"row"} or series:{"values":["AM","PM"],"axis":"column"}. Only series takes axis. Row advances down and column advances right.
- Read merges before editing. Use merge_cells or unmerge_cells with sheet or table and range. A covered cell refers to its top-left anchor. Unmerge by any member cell. In workbooks use discard_covered:true only with permission. Document merges collect rich content into the anchor in order.

## Verify in the same call

- For trials use read_online_file with evaluate:[{"name":"Margin","formula":"=IF(B2=0,0,(B2-C2)/B2)"}]. Batch expressions and read results by name. On error inspect hint and break formulas into helper columns. For cross-file live formulas use copy_values with source:{id,sheet,range}, destination sheet and cell to copy reference data including headers into unused helper space. Look up by stable key.
- Alongside operations, request return_ranges:[{"sheet":"Summary","range":"B14:D14"}] for key cells only (up to 2,000 cells). Add assertions:[{"sheet":"Summary","formula":"=ABS(D14-SUM(D2:D13))<0.005","message":"Annual total differs from months"}] for known invariants. Inspect calculation and returned results. A rollback permits a corrected batch at the same version. A version conflict requires reading the current version.
- Reconcile each metric against an independent source total. Use SUMIFS and COUNTIFS with the same status and key. For quotes exclude ineligible vendors before comparing discounts, freight and ties. Handle zero denominators locally. For performance scores join by employee ID and round before ranking. For tied ranks count strictly higher scores plus one, e.g. =1+COUNTIF($E$2:$E$20,">"&E2). A rank column alone does not sort the report. Apply sort_range with by:[{"column":"E","direction":"desc"}] to data rows only, keeping formula lookups keyed.
- Translate every conditional price into an explicit IF on that supplier's eligible quantity. Test values below, exactly at and above each threshold. Apply a discount only where the condition is true. Charge fixed freight once per batch. Compare eligible totals after those rules, retaining the requested tie order. Do not assume every item qualifies.

For a cross-file quote comparison, use a single edit_online_table batch. For example, {"op":"copy_values","source":{"id":"catalog","sheet":"Prices","range":"A1:G13"},"sheet":"Results","cell":"J1"} maps A:G to J:P. Keep J:P intact. Write amount helpers in separate columns such as E:G, then compute winner and total from E:G. The first price is K and the first lead time is L. Use local absolute ranges for exact lookups. Check the last lookup index is within the copied width. For each vendor use a separate helper column such as =IF(L2<=5,ROUND(B2*K2*IF(B2>=1000,0.98,1),2),"") when the copied rows already match. Replace all illustrative limits with the actual terms. Ineligible offers must be blank strings. In priority order use COUNT to detect no numeric bids, MIN for price and MATCH for the first minimum. Request key outputs via return_ranges. Never guess expected winners or how many records qualify. Do not use placeholder checks, self-comparisons or hardcoded answers.
