export default {
  dialog: {
    title: "New traffic experiment",
    subtitle:
      "Choose AI smart creation or a manual step-by-step setup, then create the online traffic experiment from this dialog.",
    modeLabel: "Creation mode",
    modeAi: "AI smart create",
    modeManual: "Manual create",
  },
  context: {
    clusterLabel: "Linked problem cluster",
    querySetLabel: "Target query set",
  },
  ai: {
    title: "AI smart create",
    hint: "Enter only the experiment goal, candidate version and primary metric to generate a plan; adopt it to review in the manual form.",
    goalLabel: "Experiment goal",
    versionLabel: "Candidate version",
    versionPlaceholder: "e.g. rp-main-v1",
    primaryMetricLabel: "Primary metric",
    primaryMetricPlaceholder: "e.g. ctr",
    generateAction: "Generate plan",
    generating: "Generating…",
    planTitle: "Plan preview",
    applyAction: "Adopt and review",
    appliedHint:
      "The AI plan has been applied to the manual form; review and create the experiment.",
  },
  wizard: {
    label: "Manual creation steps",
    stepBasic: "Basics and traffic",
    stepVariants: "Control and variants",
    stepGuardrails: "Guardrails and query set",
    stepIndicator: "Step {current} of {total}",
    nextAction: "Next",
    prevAction: "Back",
    createAction: "Create experiment",
    creating: "Creating…",
    basicTitle: "Basic information",
    basicDesc:
      "The experiment name, description and assignment unit drive list display and bucketing.",
    trafficTitle: "Traffic layer and range",
    trafficDesc:
      "Pick a layer and inspect occupancy, then set traffic with the integrated percentage range control below the occupancy bar.",
    rangeControlTitle: "Traffic percentage range",
    rangeControlHint:
      "Drag both handles or enter start/end percentages to convert into the 0–10000 bucket range.",
    autoAllocate: "Auto-allocate free range",
    variantsTitle: "Control and variant policy",
    variantsDesc:
      "Each variant keeps only its core fields: name and weight, ruleset version, pipeline version and control flag; advanced parameters are collapsed by default.",
    variantTitle: "Variant {index}",
    variantNameLabel: "Name",
    variantWeightLabel: "Traffic weight",
    variantRulesetLabel: "Ruleset version",
    variantPipelineLabel: "Pipeline version",
    variantControlLabel: "Set as control",
    removeVariant: "Remove variant",
    addVariant: "Add variant",
    advancedParamsTitle: "Advanced parameters",
    advancedParamsHint:
      "Contains the variant key, raw algorithm params JSON and stage pipeline tunables; collapsed by default.",
    variantKeyLabel: "Variant key",
    algorithmParamsLabel: "Raw algorithm params JSON (optional)",
    tunablesTitle: "Stage pipeline tunables",
    addTunable: "Add parameter override",
    removeTunable: "Remove",
    tunablesEmpty: "Pipeline defaults apply when no stage parameters are overridden.",
    guardrailsTitle: "Guardrails and target query set",
    guardrailsDesc:
      "Set the four guardrail thresholds in a 2×2 grid with the auto-pause switch, then optionally link a target query set.",
    autoPauseLabel: "Auto-pause the experiment on critical breach",
    querySetTitle: "Target query set (optional)",
    querySetHint:
      "Import a project query set or paste raw JSON; it is submitted with the experiment.",
  },
  list: {
    colStatusGuardrail: "Status & guardrails",
    colTrafficAllocation: "Traffic allocation",
    colRuntime: "Runtime",
    runtime: "Running {days} days · created {date}",
    runtimeNotStarted: "Not started · created {date}",
  },
  layers: {
    createAction: "+ New layer",
  },
} as const;
