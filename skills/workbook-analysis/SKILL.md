---
name: workbook-analysis
description: Analyze online workbooks and document tables. Import CSV or Excel data, match records across sheets or files, calculate quotes, ratios and totals, write and verify formulas, or deliver summary sheets.
---

# Workbook analysis

Determine whether the user wants an answer, an update, a report document or a new sheet. Answer analysis questions without writing. Respect explicit destinations. A referenced range provides context. Infer the position of a requested new column from the layout. Preserve the source language and exact header names.

## Read cells and analyze

- Use supplied sheet IDs, dimensions and first_row. Search stored values and formula source across sheets with grep_online_table({id,patterns,literal:true}). For cells in a document use grep_online_doc. Reuse the returned sheet or table, address, content and formula value directly. Get missing document table IDs via read_online_doc({id,view:"tables"}). Batch missing ranges in read_online_table({id,list:[{sheet,range},...]}) for workbooks or read_online_doc({id,list:[{table,range},...]}) for document tables.
- Match cells by address. Use content for a literal. A formula includes its source in content and its result in value, e.g. {"address":"C3","content":"=A3+B3","value":5}. Preserve zero and false. Report errors such as #VALUE! at the affected address.
- For large analyses, run scripts from the task's initial working directory without cd. Pass this task's read-only snapshot path (e.g. ../online/orders.workbook.json) or the upload's originalFile. Use read_online_table({id}) for a missing snapshot. Edits refresh the same path. Track revisions by content_version. Workbook JSON snapshots store formula source. Use any available workbook sample. Read specific cells only for missing results. Match keys, units, statuses and date boundaries across files. Distinguish no records from zero.

## Create a summary sheet with live formulas

To add a sheet to a workbook, call edit_online_table with add_sheet and an unused name. Set headers and group labels, then fill formulas in the same batch. For example, Sales contains plans in A and amounts in B. Use the actual source range and labels.

```json
{"id":"orders","base_version":"<content_version>","operations":[
  {"op":"add_sheet","name":"Summary"},
  {"op":"set_cells","sheet":"Summary","cells":[{"cell":"A1","value":"Plan"},{"cell":"B1","value":"Revenue"},{"cell":"A2","value":"Pro"},{"cell":"A3","value":"Team"}]},
  {"op":"fill_range","sheet":"Summary","range":"B2:B3","formula":"=SUMIF(Sales!$A$2:$A$101,A2,Sales!$B$2:$B$101)"}
]}
```

## Import processed data

For complex static reports, use a script to join or group the source data. Check missing or duplicate keys and write CSV, TSV, XLS or XLSX output in the task directory. Count the header when positioning totals after an import. Compare the destination keys and calculated totals against the source. Use the upload's originalFile directly for an unchanged import.

Use import_file in operations with the task-relative output path. For workbooks use edit_online_table or create one with write_online_table on Sheet1. For example, import an Excel range and then calculate a live column.

```json
{"id":"report","base_version":"<content_version>","operations":[{"op":"import_file","path":"metrics.xlsx","source_sheet":"Trials","source_range":"A2:C20","sheet":"Sales","cell":"A2"},{"op":"fill_range","sheet":"Sales","range":"D2:D20","formula":"=B2*C2"}]}
```

The default source is the used range of the first sheet. The default destination starts at A1. An import overwrites the rectangle including blanks, so check the destination first. Imports copy values only. Excel formulas need cached values. Write live formulas separately. For documents use edit_online_doc or create with write_online_doc. Replace sheet with table, e.g. {"op":"import_file","path":"summary.csv","table":"T1","cell":"A2"}. Keep selected edits inside the selection. To append a new table use table:"new" at A1 with headers in the first row. Make further edits in a later call.

## Deliver

- Report verified results keyed by period, group and metric. Compare only equivalent periods and definitions. Follow the user's requested scope and language.
- For cross-file live formulas use copy_values with source:{id,sheet,range}, destination sheet and cell to copy reference data including headers into unused helper space. Look up by stable key.
- Edit workbooks via edit_online_table and document tables via edit_online_doc. Pass only {id,base_version,operations} with the latest content_version as base_version. Submit structural edits and writes together. In set_cells pass value for literals or formula for live results. Use fill_range with the top-left formula for a repeated pattern. Lock references like $H$1. Use one horizontal fill per monthly source sheet since names do not shift. For workbooks set style.numberFormat with the formula.
- For a new workbook use write_online_table({parent_id,title,operations}). Start with Sheet1 or rename it. To create a workbook from a script's output, include {"op":"import_file","sheet":"Sheet1","path":"result.csv"} in operations. Add live formulas in the same call.
- For repeated text set value. For a sequence use series:{"start":100,"step":-5,"axis":"row"} or series:{"values":["AM","PM"],"axis":"column"}. Only series takes axis. Row advances down and column advances right.
- Read merges before editing. Use merge_cells or unmerge_cells with sheet or table and range. A covered cell refers to its top-left anchor. Unmerge by any member cell. In workbooks use discard_covered:true only with permission. Document merges collect rich content into the anchor in order.

## Check formulas and business rules

- Workbook and document tools check new and changed formulas in the final batch state. On success skip repeat verification. A formula error rolls back the batch and reports the total and up to eight failures, each with a location (Sales!C2 or T1!C2), error code and formula excerpt. Fix the formulas and resubmit the full creation request or retry all edits with the same base_version. A version conflict requires the latest version.
- Reconcile each metric against an independent source total. Use SUMIFS and COUNTIFS with the same status and key. For quotes exclude ineligible vendors before comparing discounts, freight and ties. Handle zero denominators locally. For performance scores join by employee ID and round before ranking. For tied ranks count strictly higher scores plus one, e.g. =1+COUNTIF($E$2:$E$20,">"&E2). A rank column alone does not sort the report. Apply sort_range with by:[{"column":"E","direction":"desc"}] to data rows only, keeping formula lookups keyed.
- Translate every conditional price into an explicit IF on that supplier's eligible quantity. Test values below, exactly at and above each threshold. Apply a discount only where the condition is true. Charge fixed freight once per batch. Compare eligible totals after those rules, retaining the requested tie order. Do not assume every item qualifies.

For a cross-file quote comparison, use a single edit_online_table batch. For example, {"op":"copy_values","source":{"id":"catalog","sheet":"Prices","range":"A1:G13"},"sheet":"Results","cell":"J1"} maps A:G to J:P. Keep J:P intact. Write amount helpers in separate columns such as E:G, then compute winner and total from E:G. The first price is K and the first lead time is L. Use local absolute ranges for exact lookups. Check the last lookup index is within the copied width. For each vendor use a separate helper column such as =IF(L2<=5,ROUND(B2*K2*IF(B2>=1000,0.98,1),2),"") when the copied rows already match. Replace all illustrative limits with the actual terms. Ineligible offers must be blank strings. In priority order use COUNT to detect no numeric bids, MIN for price and MATCH for the first minimum. Never guess expected winners or how many records qualify. Use the source terms for all checks.
