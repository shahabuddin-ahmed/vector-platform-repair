# Support and operations incidents
The shallow smoke test is green, but operations report:
- Two workers sometimes reserve more than a wallet owns.
- A retry can return a result from another tenant; settlement can charge again.
- A failed write can leave a changed wallet without a matching reservation.
- Repairs must preserve fixtures/legacy.sqlite and the old credits output field.
Reproduce and prioritize the reports. Distinguish defects from hypotheses and explain migration ambiguity.
This is synthetic code with seeded faults, not Vector production source.
