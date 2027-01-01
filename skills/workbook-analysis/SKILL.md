---
name: workbook-analysis
description: Edit XLSX workbooks and document tables, analyze CSV or Excel data, join records across sheets, calculate quotes, or build and verify formula-driven reports in PaperSail.
---

# Workbook analysis

Determine whether the user wants an answer, an update, a report document or a new sheet. Answer analysis questions without writing. Respect explicit destinations. A referenced range provides context. Infer the position of a requested new column from the layout. Preserve the source language and exact header names.

## Work with the source files

Use the supplied working path, `get_online_file({id})` for another file or `originalFile` for uploads. Sample the headers and a few rows to identify units, dates, statuses and keys. For large joins, run a reusable relative script such as `python3 report.py` from the initial working directory. Print only totals and exceptions.

- For XLSX, edit in place with a workbook library such as `openpyxl.load_workbook(path, data_only=False)`. Keep unrelated sheets, formulas, styles, filters and merges intact. Edit merged cells at their top left. For CSV, check encoding and delimiter, keep identifiers as strings and produce a real XLSX when requested.
- For a document table, edit the HTML fragment, retain its original structure and use `data-formula="=A2+B2"` on formula cells. Use `edit_selection` for a restricted cell selection. Use a table parser to insert large processed ranges without copying every row into the conversation.
- Join by stable IDs. Check for missing or repeated keys. Aggregate one-to-many matches before combining amounts so each source row counts once. Keep source sheets intact when adding a report. When crossing files, bring needed lookup data into the target workbook if appropriate.
- Use formulas for derived columns and totals. For a live report, link all changing inputs to source cells. For a requested snapshot, clearly identify fixed figures. A per-plan total can use `=SUMIF(Sales!$A$2:$A$50001,A2,Sales!$B$2:$B$50001)`. Use actual data bounds, anchor the lookup ranges, shift row references on fill and quote sheet names with spaces. Set readable widths and date, currency and percentage formats.

## Validate business rules

Reconcile totals independently against the filtered source. Distinguish missing values, zero and errors. Test boundary dates, thresholds, ties and zero denominators as relevant. Apply discounts only to eligible quantities, charge fixed costs once, exclude ineligible quotes and round scores before ranking. Sort whole records.

Check the saved formulas at the first and last rows and at totals. openpyxl writes formulas without calculating them. A blank cached value does not imply a blank cell. Keep the formulas and use the PaperSail commit receipt for recalculation feedback.

## Submit

Save to the checked-out path and call `commit_online_file({id})`. For a new workbook use `commit_online_file({type:"spreadsheet",path:"report.xlsx",title,parent_id})`. Review formula samples or reported cell errors. Fix failing formulas in the working file and retry. On conflict compare the relevant cells of the base and local copies and apply only your changes to the latest workbook. Report verified results without claiming that every formula or business assumption was checked.
