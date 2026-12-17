# EduManager Academic Reporting

## Delivered in the transcript foundation

The Academic reports workspace provides a student-scoped transcript of published assessment results across academic years and terms. It includes:
- Academic year and term.
- Class and stream at the time of assessment.
- Subject code and subject name.
- Assessment title, type and date.
- Result status (scored, absent or exempt).
- Marks, total marks, percentage and grade.
- Teacher remarks and publication timestamp.
- Excel export.

Only published assessments are returned. The transcript uses the grade snapshot recorded when results were published, so later grading-band edits do not rewrite previously awarded grades. Access is protected by the caller's school-scoped academics:read permission.

## Important calculation boundary

This transcript does not calculate an overall term average, weighted subject score, final term grade, class position or promotion decision. The current product does not define a school-approved weighting or absent/exempt calculation policy. Treating all assessments equally, or automatically converting an absence into zero, would invent academic policy.

## Decisions required before final term report cards

Before adding calculated term report cards, each school must be able to configure and review:
1. **Assessment weighting:** how tests, assignments, practicals and examinations contribute to the subject's final term score. The weights must be explicit and validated.
2. **Absent treatment:** whether an absent result contributes zero or is excluded and the remaining weights normalised.
3. **Exempt treatment:** whether an exemption is excluded, replaced or handled under another school-defined rule.
4. **Rounding:** the precision and rounding rule used for subject totals and final grades.
5. **Subject aggregation:** whether overall averages are equally weighted or use subject-specific weights.
6. **Ranking and promotion:** whether class positions and promotion decisions are used, and the precise tie and threshold rules.

## Next report-card delivery

Once those policies are approved:
- Add per-assessment weight configuration with a validation rule for each class, subject and term.
- Generate draft term report cards with a visible calculation breakdown and missing-data warnings.
- Allow authorised academic managers to review and publish reports.
- Snapshot scores, grades, weights, comments and policy version at publication.
- Keep published report cards immutable; reopening and republishing must be an audited action.
- Expose only published report cards through the parent portal.
- Add PDF/print output and student transcript export.

No report card, average, class position or promotion result should be generated from an unspecified policy.
