# FlagPilot for Toggle Wars

## Entry

**Project name** FlagPilot

**Pitch** FlagPilot helps teams decide when a Flagsmith experiment is ready to roll out, review the proposed change, and rehearse their release workflow on a local stack.

**Description** Set up self-hosted Flagsmith and use one studio to check a feature flag across environments, test the onboarding experience, or review a proposed rollout. The approval console blocks changes based on preview or caller-provided experiment data. The accompanying Agent Skill uses the Flagsmith CLI to check experiment readiness, investigate a possible flag regression, and inspect release drift.

The onboarding experiment asks whether an interactive quickstart helps more developers complete their first flag evaluation than static instructions. The conversion is `first_eval_success` following an enrolled exposure on `onboarding_experience_mode`. The local Development run used 440 simulated participants. The static instructions recorded 58 of 213 conversions (27.2%), and the interactive runner recorded 112 of 227 (49.3%). Flagsmith reported a relative lift of 81.2% and a 95% credible interval of +34.7% to +127.7% relative. The result measures the simulated behavior built into the traffic generator.

## Track selection

- **Track 03 · Build on Open Source Flagsmith.** Show the self-hosted integration, bootstrap, and environment parity workflow. Use a live walkthrough when the local instance is available.
- **Track 04 · Flagsmith Agent Skills.** Show the portable skill's dry-run workflow and the release decision on noisy data. Report the measured fixture benchmark as 72,812 to 3,500 bytes across four operations (95.2% fewer bytes), and label the character-based token estimate.
- **Track 02 · AI Agents and Feature Flags.** Demonstrate the proposal, what the reviewer sees, and where approval is required. A fixture demo can demonstrate a blocked change. Use a verified local dry run for any claim about live inputs.
- **Track 01 · Test Something Real.** Show the native FlagPilot exposure and conversion counts. Explain the outcome definition, the relative lift interval, and what the synthetic cohort can validate.

## Demo sequence

1. Open the Studio on the onboarding experiment. Compare the static instructions and interactive runner.
2. Show how the fixture changes the simulated result and how the approval workflow treats its provenance.
3. Show the parity or drift view and the portable CLI skill. Run the noisy graduation fixture and explain why it blocks.
4. Show the native Flagsmith Development results. Explain that the experiment remains in Development and no production rollout was performed for this walkthrough.

## Submission links

- Public GitHub repository: publish the reviewed FlagPilot source package.
- Public demo video: upload the FlagPilot walkthrough and check that a signed-out reviewer can open it.
- [Official submission form](https://www.wemakedevs.org/hackathons/flagsmith/submit) · [Rules](https://www.wemakedevs.org/hackathons/flagsmith/rules) · [Schedule](https://www.wemakedevs.org/hackathons/flagsmith/schedule)

AI coding tools helped with implementation and verification. Fixture figures and live Flagsmith observations are identified separately.
