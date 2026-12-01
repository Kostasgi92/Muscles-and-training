# Muscle Map — notes for Claude

Standing rules from the owner for the review and its suggestions (keep them when changing `src/review.js`,
`src/addons/body.js`, `src/addons/progress.js`, `src/claude.js` or any advice text):

1. **Evidence first.** Every rule, score weight and piece of advice must rest on well-recognised, tested research:
   position stands of scientific bodies, meta-analyses, clinical trials. The sources live in `src/evidence.js` and are
   shown in the Suggestions tab; add the source there when you add or change a rule. Check a citation before you add it.
   Where research is thin, write the rule as a cautious practical rule, give it little or no weight in the score, and
   say so. No medical diagnoses.
2. **Tailored to the goal.** Every suggestion must fit the primary goal the user chose in the Goals tab
   (`goalType()` in `src/addons/body.js`: muscle gain `bulk`, fat loss `cut`, maintenance `maintain`). No generic advice.
3. **Bones count.** Fat + muscle + bone make 100% of the body (Body and Goals tabs). The review considers bone:
   sessions a week with heavy lifts for the legs, hips and back (`BONE_LIFTS` in `src/review.js`), and bone advice per goal.
   A home scale's bone figure is an estimate, not bone density: never present it as a diagnosis.

4. **Plan vs what was done.** The Calendar tab (`src/addons/calendar.js`, doc `__cal`) records the program done (or planned)
   each day. With 2+ whole weeks logged, `analyze(..., { done })` checks each of the last 4 whole weeks on its own: per
   muscle, the weekly sets and times against the goal's target; the muscle score is the average of its weeks ("What you
   did", with ✓/½/✗ marks per week); the plan as written stays available ("Your plan"). Don't add a separate adherence
   weight on top: missed sessions already lower the weekly scores.
   Breaks (time since the last session): up to 7 days normal; 8–28 days short (left out of "What you did"); over 28 days
   long (pre-break 4 weeks minus 0.5/1/1.5 on the overall "What you did", halved for the first 2 weeks back). The
   deduction size is a practical rule; keep it small. Breaks are scored here, not in Progress.
5. **Three factors.** Overall = Training 60% (muscles 75% + balance 15% + workouts a week & bone loading 10%; from the
   Calendar weeks or the plan) + Progressive overload 20% (Progress tab, loads only; break days don't count toward
   stalled, and a lower level within 6 weeks of a long break is "Rebuilding" at 70%) + Body results 20% (`results()` in
   `src/addons/body.js`: measurement trends over the last 8 weeks for the goal; weight ×3, waist ×2, body fat ×1,
   muscle ×1, muscle measurements ×1; changes within measuring error count as stable). A factor without data (body:
   fewer than 2 measurements 2+ weeks apart, or the last one older than 8 weeks) is left out and the others share its
   weight. The split is a practical rule; the muscle score itself is training only.

Words: "sections" are Map, Review and Programs; "tabs" are what a section contains.

Build with `node tools/build-app.mjs` (output in `dist/`, which is committed). All texts are bilingual: `T(en, el)`.
