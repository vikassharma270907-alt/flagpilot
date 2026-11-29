# Toggle Wars research and entry strategy

29 November 2026 · India Standard Time

## Entry requirements

Toggle Wars is a remote Flagsmith hackathon by WeMakeDevs. The official schedule lists 26 November at 8:00 AM IST through 29 November at 8:00 PM IST. A WeMakeDevs social post says noon on 29 November. The entrant confirmed the submission form was still open when checked. Submit as soon as the package is ready. [Official schedule](https://www.wemakedevs.org/hackathons/flagsmith/schedule) · [Organizer post mirror](https://www.sotwe.com/wemakedevs?lang=en) · [Submission portal](https://www.wemakedevs.org/hackathons/flagsmith/submit)

Teams have one to four members. Each member registers, each team submits one project, and the same project can enter multiple applicable tracks. A public GitHub repo, setup README explaining Flagsmith, and short demo video are required. Flagsmith must do core work. AI assistance and starting early are allowed. The signup screen requires entrants under 18 to have parent or guardian consent. [Official rules](https://www.wemakedevs.org/hackathons/flagsmith/rules) · [Organizer signup](https://www.wemakedevs.org/sign-up)

## What the judges look for

| Track | Prize | Track-specific evidence |
| --- | --- | --- |
| 01 · Test Something Real | $2,000 | A hypothesis, two flag-controlled experiences, an outcome from app events, and results the team can explain. Simulated traffic is allowed. |
| 02 · AI Agents and Feature Flags | $1,000 | CLI, API or MCP integration, demonstrable time saved, human approval before changes, and understandable output. |
| 03 · Build on Open Source Flagsmith | PS5 and GTA 6 bundle | Self-hosted Flagsmith and a tool, plugin, or integration that other teams can reuse. |
| 04 · Flagsmith Agent Skills | $500 | A portable skill using the Flagsmith CLI for a complete workflow, with compact context and safeguards around production changes. The winning skill is slated for the official skills repo. |

All tracks judge Flagsmith use, impact, creativity, and the demo. The organizer’s guide puts the video at 25% and calls out stable identities, both arms receiving exposure, correctly keyed conversions, and honest interpretation of Bayesian results. [Official scorecard](https://www.wemakedevs.org/hackathons/flagsmith#judging) · [Organizer judging guide](https://www.wemakedevs.org/blogs/how-to-win-toggle-wars)

## Ideas compared

| Direction | Fit | Evidence needed | Assessment |
| --- | --- | --- | --- |
| **Rollback Room** | 01 | Two evidence orders, app-scored decisions, native Flagsmith results | One scenario gives an immediate, visual demo and measures whether users make the right decision. The results warehouse is the main dependency. |
| **Flag Rehearsal** | 04, potentially 02 | CLI checks synthetic audience cases against expected assignment, reports a failed preflight, verifies a corrected staging config | Strong alternative when experimentation is unavailable. Useful for catching unintended rollout audiences. A documented CLI workflow and measured token usage are essential. |
| **First Review** | 01 | A first-time contributor sees either a diff first or a test/evidence brief first. Track a rubric-correct review comment. | Specific developer outcome. A fair scoring rubric and a credible sample review take time. |
| **Release Note Trace** | 03 | A self-hosted plugin aligns flag changes with builds and incident timestamps | Useful when people reconstruct a release. Incidents, releases, and flags need a traceable shared history. Integrations add scope. |
| **Launch Checklist Agent** | 02 or 04 | Staged rollout plan, operator approval, verified action, and saved time | Strong workflow fit. Flagsmith discusses rollout-focused skills, and general delivery products already support guarded release automation. A narrow new job would need to stand out. |

[Organizer ideas](https://www.wemakedevs.org/blogs/toggle-wars-project-ideas-and-getting-started) · [Flagsmith CLI evaluation](https://flagsmith.github.io/flagsmith-cli/evaluate/) · [Flagsmith on AI and the CLI](https://www.flagsmith.com/blog/ai-cli-feature-flags) · [LaunchDarkly Release Autopilot](https://launchdarkly.com/how-it-works/release-autopilot/)

## Why Rollback Room

The audience is a new on-call developer or an engineering lead onboarding responders. Google SRE describes practice, structured response, and familiar rollback mechanisms as part of reliable incident handling. Rootly Academy and FireHydrant already support larger incident exercises. Rollback Room focuses on a self-contained question that general training platforms do not need to answer for us. Can the same evidence, ordered differently, help a developer make the right first mitigation? It works as a browser drill without connecting any production systems. [Google SRE incident response](https://sre.google/workbook/incident-response/) · [Rootly Academy](https://rootly.com/rootly-academy) · [FireHydrant drills](https://docs.firehydrant.com/docs/running-a-fire-drill)

The real experiment decision is about rollout order in the training interface. The fictional flag inside the scenario is a separate concept. Show both clearly in the demo. WeMakeDevs’ sample tests an invite button and counts copies. Rollback Room uses the same A/B mechanics to test a decision that can be scored against a fixed answer. [Organizer A/B example](https://www.wemakedevs.org/blogs/how-to-run-a-real-ab-test-with-flagsmith-experimentation)

## What the first run established

Flagsmith processed all 240 synthetic exposures and 164 conversions. Timeline scored 65/110 (59.1%), and evidence first scored 99/130 (76.2%). Flagsmith estimated a 28.9% relative lift, a 95% credible interval of +5.2% to +52.5% relative, and a Bayesian win probability of 99.16%. The estimated effect applies to the behavior model we wrote. Humans may read the whole list, misread the surfaced evidence, or treat the top item as an endorsement. A human study would recruit new responders, keep their first attempt only, and predefine an effect that would justify changing the layout. Check abandonment and the rate of broad build reverts alongside the primary result before rollout. [Flagsmith analysis](https://docs.flagsmith.com/experimentation/analyse-an-experiment) · [Organizer’s experiment interpretation guide](https://www.wemakedevs.org/blogs/how-to-win-toggle-wars#reading-the-result-without-overselling-it)

## Demo and submission

1. Open on the fictional checkout failure and ask the viewer to choose a first mitigation.
2. Show the timeline and evidence-first views with the same five cards and three actions. Call out the evidence at the top of treatment.
3. Submit one choice and show the debrief. Explain that the first correct choice within 60 seconds is the conversion.
4. Show the native Flagsmith split and results. Label the synthetic simulation. Explain what the interval estimates under the behavior model and what evidence a human trial would need.
5. Show the experiment ending and serving the selected variant if rehearsal data supports it. Label this as a rollout rehearsal in the demo environment.
6. Check that the public repo and video links are accessible while signed out. Use the account where the entrant registered and save the submission receipt.

Cloud managed warehouse setup can take up to a few hours to process the first event. A locally verified self-hosted Flagsmith experiment with the built-in warehouse removes that external dependency. The analysis screen requires at least 50 identities and 5 occurrence conversions per variant to display results. [Warehouse setup](https://docs.flagsmith.com/experimentation/connect-a-warehouse) · [Flagsmith analysis](https://docs.flagsmith.com/experimentation/analyse-an-experiment)
