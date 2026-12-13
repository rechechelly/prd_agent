# Writing a page specification

Give product, design, engineering and QA one set of testable rules. Match the requested language. Write about what the reader sees, what they can do and how results change. Keep API paths, internal variable names and implementation details out of UI requirements unless the user requests them.

## Structure

Use the [template](../assets/prd-template.html) for offline delivery. Begin with the product and page, version, date, owner and a working relative prototype link. Link the table of contents to the five sections and their page detail subsections.

1. **Overview** identifies who uses this page and what decision it supports. Explain how sections share the same data. Mark simulated data.
2. **Flow** describes four to six actions in order. Name the control, what changes and where the user goes next.
3. **Page details** cover actual visible areas and reachable states. Each h3 corresponds to one complete screenshot and a centered figure caption. Follow with a red annotation about boundaries, a one-sentence purpose and numbered h4 features. Use a stable anchor for every linked section.
4. **States and errors** pair situations with exact messages, recovery actions and whether previous data remains, clears or becomes unavailable.
5. **Prototype boundaries** identify sample dates and data, reset behavior, mobile behavior and unsupported integrations. End with the default screenshot conditions and link the working prototype again.

## Field definitions

Use the labels *Requirement*, *Content*, *Options*, *Interaction*, *Data source* and *Notes* where applicable. Preserve all visible fields and their order, even unchanged ones. For each give its label, type, meaning, source, example, default, valid range, missing value and exceptional behavior. Name and define every option of an enumeration. Group similar fields only when the rule really is shared.

Use a table for dense information. Describe how a total, share or rate is computed, its precision, units and zero-denominator handling. Specify timezone, inclusive boundaries, update frequency and whether pending or canceled records count. Match button labels, permissions and confirmation behavior exactly. Describe the action that changes each back-office field and who can see the result.
