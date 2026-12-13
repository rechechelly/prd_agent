# Interactive prototype

- Deliver a single HTML file with embedded CSS, JS, assets and representative data. It must run locally without a network. Prefer the user's existing visual system. Mark demo values and service boundaries in the specification.
- Use one data model for filters, totals, charts, details and dialogs. Exercise primary actions, secondary actions, disabled controls, empty results, invalid input and retry. Do not include dead controls. Keep narrow layouts usable. Scroll wide tables within a container and keep identifiers accessible.
- Open a review dialog before consequential changes. State the target and effect. Validate values, prevent repeated submission, show feedback and update dependent values once. Cancel and Escape must leave data intact. Check repeats and boundary values.
- Give copyable identifiers a visible copy action with success and failure feedback. Preserve complete text in multiline cells. Never cut required values off without a way to inspect them.
- Mark each capture target with data-prd-view. Implement window.showPrdView(name) for non-default states and ensure the target is visible after transitions. Use the matching name in the document's data-prd-shot.
