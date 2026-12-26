<script setup lang="ts">
import {
  ArrowRight,
  Check,
  CircleCheck,
  CopyDocument,
  Lock,
  Moon,
  Sunny,
  TopRight,
} from "@element-plus/icons-vue";
import { ElButton, ElIcon, ElMessage, ElRadioButton, ElRadioGroup } from "element-plus";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import LocaleToggle from "../components/LocaleToggle.vue";
import { useTheme } from "../composables/useTheme";
import {
  GITHUB_ARCHITECTURE_URL,
  GITHUB_ISSUES_URL,
  GITHUB_REPO_URL,
  GITHUB_SELF_HOST_URL,
  LICENSE_LABEL,
  SDK_LICENSE_LABEL,
} from "../config/links";
import { resolveLandingPath } from "../router";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";
import BrandMark from "../ui-kit/BrandMark.vue";

const DEMO_EMAIL = "admin@verqua.dev";
const DEMO_PASSWORD = "verqua123";
const DEMO_TENANT = "demo";

type ShowcaseTab = "assistant" | "autopilot" | "ai_answer";
type SelfHostTab = "docker" | "local" | "sdk";

const SHOWCASE_TABS: ShowcaseTab[] = ["assistant", "autopilot", "ai_answer"];
const SELF_HOST_TABS: SelfHostTab[] = ["docker", "local", "sdk"];
const FEATURE_KEYS = ["eval", "cases", "rules", "experiments", "gateway"] as const;
const PILLAR_KEYS = ["gate", "confirm", "approval"] as const;
const HIGHLIGHT_KEYS = ["neutral", "license", "agent", "runtime"] as const;
const LEGACY_POINT_KEYS = ["p1", "p2", "p3"] as const;

const MCP_TRACE_ROWS = [
  { nameKey: "landing.showcase.assistant.tool1", metaKey: "landing.showcase.assistant.tool1Meta" },
  { nameKey: "landing.showcase.assistant.tool2", metaKey: "landing.showcase.assistant.tool2Meta" },
  { nameKey: "landing.showcase.assistant.tool3", metaKey: "landing.showcase.assistant.tool3Meta" },
  { nameKey: "landing.showcase.assistant.tool4", metaKey: "landing.showcase.assistant.tool4Meta" },
] as const;

const SERP_DIFF_ROWS = [
  {
    key: "r1",
    titleKey: "landing.showcase.autopilot.rows.r1Title",
    noteKey: "landing.showcase.autopilot.rows.r1Note",
    beforeKey: "landing.showcase.autopilot.rows.r1Before",
    afterKey: "landing.showcase.autopilot.rows.r1After",
    tone: "up",
  },
  {
    key: "r2",
    titleKey: "landing.showcase.autopilot.rows.r2Title",
    noteKey: "landing.showcase.autopilot.rows.r2Note",
    beforeKey: "landing.showcase.autopilot.rows.r2Before",
    afterKey: "landing.showcase.autopilot.rows.r2After",
    tone: "up",
  },
  {
    key: "r3",
    titleKey: "landing.showcase.autopilot.rows.r3Title",
    noteKey: "landing.showcase.autopilot.rows.r3Note",
    beforeKey: "landing.showcase.autopilot.rows.r3Before",
    afterKey: "landing.showcase.autopilot.rows.r3After",
    tone: "down",
  },
] as const;

const SELF_HOST_SNIPPETS: Record<SelfHostTab, string> = {
  docker: [
    "cp .env.example .env",
    "docker compose --profile demo up -d --build",
    "# Console: http://127.0.0.1:8080  Gateway: http://127.0.0.1:8787",
  ].join("\n"),
  local: [
    "git clone " + GITHUB_REPO_URL + ".git && cd verqua",
    "pnpm install --frozen-lockfile",
    "pnpm dev:fullstack",
  ].join("\n"),
  sdk: [
    'import { createVerquaClient } from "@verqua/sdk";',
    "",
    "const verqua = createVerquaClient({",
    '  baseUrl: "http://127.0.0.1:8787",',
    "  apiKey: process.env.VERQUA_SEARCH_API_KEY!,",
    '  projectSlug: "main",',
    "});",
    "",
    'const serp = await verqua.search({ query: "iphone16pro", page_size: 10 });',
    "await verqua.trackGatewayClick({",
    "  trace_id: serp.meta.trace_id,",
    '  item_id: "sku_01",',
    "  rank: 1,",
    "});",
  ].join("\n"),
};

const { t } = useI18n();
const router = useRouter();
const auth = useAuthStore();
const tenant = useTenantStore();
const { themeDark, syncTheme, toggleTheme } = useTheme();

const activeShowcase = ref<ShowcaseTab>("assistant");
const activeSelfHostTab = ref<SelfHostTab>("docker");
const enteringDemo = ref(false);
const errorText = ref("");
const copied = ref(false);

const activeSnippet = computed(() => SELF_HOST_SNIPPETS[activeSelfHostTab.value]);
const themeAriaLabel = computed(() =>
  themeDark.value ? t("layout.themeToLight") : t("layout.themeToDark"),
);

onMounted(() => {
  syncTheme();
});

async function enterDemo() {
  enteringDemo.value = true;
  errorText.value = "";
  try {
    const nextTenant = await auth.login(DEMO_EMAIL, DEMO_PASSWORD, DEMO_TENANT);
    tenant.applyTenant(nextTenant);
    await auth.fetchMe().catch(() => false);
    await router.push(
      resolveLandingPath({
        role: auth.role,
        evalEnabled: nextTenant.enabled_modules.includes("eval"),
        projectRoles: auth.projectRoles,
      }),
    );
  } catch {
    errorText.value = t("landing.demoError");
  } finally {
    enteringDemo.value = false;
  }
}

function goLogin() {
  void router.push("/login");
}

function goConsole() {
  void router.push(
    resolveLandingPath({
      role: auth.role,
      evalEnabled: tenant.enabledModules.includes("eval"),
      projectRoles: auth.projectRoles,
    }),
  );
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function copySnippet() {
  const text = activeSnippet.value;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "true");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
    copied.value = true;
    ElMessage.success(t("landing.selfHost.copiedToast"));
    window.setTimeout(() => {
      copied.value = false;
    }, 1800);
  } catch {
    ElMessage.error(t("landing.selfHost.copyFailedToast"));
  }
}
</script>

<template>
  <div class="landing" data-test="landing-page">
    <!-- Block 1: Header -->
    <header class="landing__nav">
      <div class="landing__nav-left">
        <a class="sl-brand landing__brand" href="/" @click.prevent="router.push('/')">
          <BrandMark :size="28" />
          <span>{{ t("layout.brand") }}</span>
        </a>
        <a
          class="landing__oss-chip"
          :href="GITHUB_REPO_URL"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ t("landing.openSourceBadge") }}
        </a>
      </div>

      <nav class="landing__nav-links" :aria-label="t('landing.navAria')">
        <a href="#ai-native" @click.prevent="scrollToSection('ai-native')">
          {{ t("landing.navAiNative") }}
        </a>
        <a href="#workflow" @click.prevent="scrollToSection('workflow')">
          {{ t("landing.navWorkflow") }}
        </a>
        <a href="#self-host" @click.prevent="scrollToSection('self-host')">
          {{ t("landing.navSelfHost") }}
        </a>
      </nav>

      <div class="landing__nav-actions">
        <ElButton
          tag="a"
          :href="GITHUB_REPO_URL"
          target="_blank"
          rel="noopener noreferrer"
          size="small"
          class="landing__github-btn"
          data-test="landing-github-nav"
        >
          <svg
            class="landing__gh-icon"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
            />
          </svg>
          <span class="landing__github-label">{{ t("landing.githubAction") }}</span>
        </ElButton>
        <LocaleToggle />
        <ElButton
          text
          size="small"
          class="landing__theme-btn"
          :title="themeAriaLabel"
          :aria-label="themeAriaLabel"
          data-test="landing-theme-toggle"
          @click="toggleTheme"
        >
          <ElIcon :size="15" aria-hidden="true">
            <Sunny v-if="themeDark" />
            <Moon v-else />
          </ElIcon>
        </ElButton>
        <ElButton
          v-if="auth.hasToken"
          size="small"
          data-test="landing-console"
          @click="goConsole"
        >
          {{ t("landing.consoleAction") }}
        </ElButton>
        <ElButton text size="small" data-test="landing-login" @click="goLogin">
          {{ t("landing.loginAction") }}
        </ElButton>
      </div>
    </header>

    <main class="landing__main">
      <!-- Block 2: Hero + Interactive 3-Tab AI Showcase -->
      <section class="landing__hero">
        <div class="landing__hero-copy">
          <p class="landing__eyebrow">
            <span class="landing__eyebrow-dot" aria-hidden="true" />
            {{ t("landing.eyebrow") }}
          </p>
          <h1 class="landing__title">{{ t("landing.title") }}</h1>
          <p class="landing__subtitle">{{ t("landing.subtitle") }}</p>

          <div class="landing__actions">
            <ElButton
              type="primary"
              :loading="enteringDemo"
              data-test="landing-demo-login"
              @click="enterDemo"
            >
              {{ enteringDemo ? t("landing.demoLoading") : t("landing.demoAction") }}
            </ElButton>
            <ElButton
              tag="a"
              :href="GITHUB_REPO_URL"
              target="_blank"
              rel="noopener noreferrer"
              data-test="landing-github-hero"
            >
              <svg
                class="landing__gh-icon"
                viewBox="0 0 16 16"
                width="15"
                height="15"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
                />
              </svg>
              <span>{{ t("landing.githubHeroAction") }}</span>
            </ElButton>
            <ElButton text data-test="landing-login-secondary" @click="goLogin">
              {{ t("landing.loginSecondaryAction") }}
            </ElButton>
          </div>

          <p
            v-if="errorText"
            class="sl-form-error landing__error"
            role="alert"
            data-test="landing-error"
          >
            {{ errorText }}
          </p>

          <p class="landing__demo-note">
            <span class="landing__demo-tag">{{ t("landing.demoCardTitle") }}</span>
            <span>{{ t("landing.demoCardDescription") }}</span>
          </p>
        </div>

        <div class="landing__hero-panel" data-test="landing-ai-showcase">
          <div class="landing__showcase">
            <div class="landing__showcase-tabs">
              <ElRadioGroup
                v-model="activeShowcase"
                size="small"
                :aria-label="t('landing.showcase.ariaLabel')"
              >
                <ElRadioButton
                  v-for="tab in SHOWCASE_TABS"
                  :key="tab"
                  :value="tab"
                  :data-test="`landing-ai-tab-${tab}`"
                >
                  {{ t(`landing.showcase.tabs.${tab}`) }}
                </ElRadioButton>
              </ElRadioGroup>
            </div>

            <!-- Tab 1: AI Diagnosis & Proposal -->
            <div
              v-if="activeShowcase === 'assistant'"
              class="landing__pane"
              data-test="landing-ai-pane-assistant"
            >
              <header class="landing__pane-head">
                <span class="landing__pane-title">{{
                  t("landing.showcase.assistant.headerTitle")
                }}</span>
                <span class="landing__pane-badge landing__pane-badge--accent">{{
                  t("landing.showcase.assistant.headerBadge")
                }}</span>
              </header>

              <div class="landing__bubble">
                <span class="landing__mono-label">{{
                  t("landing.showcase.assistant.userLabel")
                }}</span>
                <p>{{ t("landing.showcase.assistant.userPrompt") }}</p>
              </div>

              <div class="landing__trace-box">
                <span class="landing__mono-label">{{
                  t("landing.showcase.assistant.traceLabel")
                }}</span>
                <ol class="landing__mcp-list">
                  <li v-for="step in MCP_TRACE_ROWS" :key="step.nameKey" class="landing__mcp-item">
                    <span class="landing__mcp-dot" aria-hidden="true" />
                    <code class="landing__mcp-name">{{ t(step.nameKey) }}</code>
                    <span class="landing__mcp-meta">{{ t(step.metaKey) }}</span>
                  </li>
                </ol>
              </div>

              <div class="landing__finding">
                <span class="landing__mono-label landing__mono-label--accent">{{
                  t("landing.showcase.assistant.findingLabel")
                }}</span>
                <p>{{ t("landing.showcase.assistant.findingText") }}</p>
              </div>

              <div class="landing__gate-card">
                <div class="landing__gate-head">
                  <ElIcon :size="14" aria-hidden="true"><Lock /></ElIcon>
                  <span class="landing__gate-label">{{
                    t("landing.showcase.assistant.gateLabel")
                  }}</span>
                </div>
                <strong class="landing__gate-title">{{
                  t("landing.showcase.assistant.gateTitle")
                }}</strong>
                <span class="landing__gate-meta">{{
                  t("landing.showcase.assistant.gateMeta")
                }}</span>
              </div>
            </div>

            <!-- Tab 2: Sandbox & Regression Gate -->
            <div
              v-else-if="activeShowcase === 'autopilot'"
              class="landing__pane"
              data-test="landing-ai-pane-autopilot"
            >
              <header class="landing__pane-head">
                <span class="landing__pane-title">{{
                  t("landing.showcase.autopilot.headerTitle")
                }}</span>
                <span class="landing__pane-badge landing__pane-badge--success">{{
                  t("landing.showcase.autopilot.headerBadge")
                }}</span>
              </header>

              <div class="landing__query">
                <span class="landing__mono-label">{{
                  t("landing.showcase.autopilot.queryLabel")
                }}</span>
                <div class="landing__query-line">
                  <mark class="landing__query-mark">{{
                    t("landing.showcase.autopilot.query")
                  }}</mark>
                  <span class="landing__diff-legend">
                    {{ t("landing.showcase.autopilot.beforeLabel") }} →
                    {{ t("landing.showcase.autopilot.afterLabel") }}
                  </span>
                </div>
              </div>

              <div class="landing__metric-pills">
                <span class="landing__metric-pill landing__metric-pill--accent">{{
                  t("landing.showcase.autopilot.metric1")
                }}</span>
                <span class="landing__metric-pill landing__metric-pill--success">{{
                  t("landing.showcase.autopilot.metric2")
                }}</span>
                <span class="landing__metric-pill">{{
                  t("landing.showcase.autopilot.metric3")
                }}</span>
              </div>

              <ol class="landing__serp-list">
                <li
                  v-for="row in SERP_DIFF_ROWS"
                  :key="row.key"
                  class="landing__serp-row"
                  :class="`landing__serp-row--${row.tone}`"
                >
                  <div class="landing__serp-copy">
                    <span class="landing__serp-title">{{ t(row.titleKey) }}</span>
                    <span class="landing__serp-note">{{ t(row.noteKey) }}</span>
                  </div>
                  <span class="landing__serp-ranks">
                    <s>{{ t(row.beforeKey) }}</s>
                    <span aria-hidden="true">→</span>
                    <strong>{{ t(row.afterKey) }}</strong>
                  </span>
                </li>
              </ol>

              <div class="landing__status-bar">
                <ElIcon :size="14" aria-hidden="true"><CircleCheck /></ElIcon>
                <span class="landing__status-key">{{
                  t("landing.showcase.autopilot.guardrailLabel")
                }}</span>
                <span class="landing__status-val">{{
                  t("landing.showcase.autopilot.guardrailStatus")
                }}</span>
              </div>
            </div>

            <!-- Tab 3: Search AI Answer (Opt-in RAG + SSE) -->
            <div v-else class="landing__pane" data-test="landing-ai-pane-ai_answer">
              <header class="landing__pane-head">
                <span class="landing__pane-title">{{
                  t("landing.showcase.aiAnswer.headerTitle")
                }}</span>
                <span class="landing__pane-badge">{{
                  t("landing.showcase.aiAnswer.headerBadge")
                }}</span>
              </header>

              <div class="landing__dual-track">
                <div class="landing__track-card">
                  <span class="landing__mono-label">{{
                    t("landing.showcase.aiAnswer.serpTrackLabel")
                  }}</span>
                  <p>{{ t("landing.showcase.aiAnswer.serpTrackValue") }}</p>
                </div>

                <div class="landing__answer-card">
                  <span class="landing__mono-label landing__mono-label--accent">{{
                    t("landing.showcase.aiAnswer.streamLabel")
                  }}</span>
                  <p class="landing__answer-body">
                    {{ t("landing.showcase.aiAnswer.answerBody") }}
                  </p>
                  <div class="landing__citations">
                    <span>{{ t("landing.showcase.aiAnswer.citation1") }}</span>
                    <span>{{ t("landing.showcase.aiAnswer.citation2") }}</span>
                  </div>
                </div>
              </div>

              <div class="landing__score-row">
                <div class="landing__score-cell">
                  <span class="landing__mono-label">{{
                    t("landing.showcase.aiAnswer.scoreLabel")
                  }}</span>
                  <strong>{{ t("landing.showcase.aiAnswer.scoreValue") }}</strong>
                </div>
                <div class="landing__score-cell landing__score-cell--ok">
                  <span class="landing__mono-label">{{
                    t("landing.showcase.aiAnswer.siphonLabel")
                  }}</span>
                  <strong>{{ t("landing.showcase.aiAnswer.siphonStatus") }}</strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Block 3: AI-Native & Human-in-the-Loop -->
      <section id="ai-native" class="landing__section">
        <div class="landing__section-head">
          <span class="landing__section-eyebrow">{{ t("landing.aiNative.eyebrow") }}</span>
          <h2 class="landing__section-title">{{ t("landing.aiNative.title") }}</h2>
          <p class="landing__section-subtitle">{{ t("landing.aiNative.subtitle") }}</p>
        </div>

        <div class="landing__compare-grid">
          <article class="landing__compare-card landing__compare-card--legacy">
            <span class="landing__compare-tag">{{
              t("landing.aiNative.compare.legacyTag")
            }}</span>
            <h3 class="landing__compare-title">{{
              t("landing.aiNative.compare.legacyTitle")
            }}</h3>
            <ul class="landing__compare-list">
              <li v-for="point in LEGACY_POINT_KEYS" :key="point">
                {{ t(`landing.aiNative.compare.legacyPoints.${point}`) }}
              </li>
            </ul>
          </article>

          <article class="landing__compare-card landing__compare-card--verqua">
            <span class="landing__compare-tag landing__compare-tag--accent">{{
              t("landing.aiNative.compare.verquaTag")
            }}</span>
            <h3 class="landing__compare-title">{{
              t("landing.aiNative.compare.verquaTitle")
            }}</h3>
            <ul class="landing__compare-list">
              <li v-for="point in LEGACY_POINT_KEYS" :key="point">
                <ElIcon class="landing__check-icon" :size="14" aria-hidden="true">
                  <Check />
                </ElIcon>
                <span>{{ t(`landing.aiNative.compare.verquaPoints.${point}`) }}</span>
              </li>
            </ul>
          </article>
        </div>

        <div class="landing__pillars-grid">
          <article
            v-for="key in PILLAR_KEYS"
            :key="key"
            class="landing__pillar"
            :data-test="`landing-pillar-${key}`"
          >
            <div class="landing__pillar-head">
              <span class="landing__feature-index">{{
                t(`landing.aiNative.pillars.${key}.index`)
              }}</span>
              <span class="landing__pillar-tag">{{
                t(`landing.aiNative.pillars.${key}.tag`)
              }}</span>
            </div>
            <h3 class="landing__pillar-title">{{
              t(`landing.aiNative.pillars.${key}.title`)
            }}</h3>
            <p class="landing__pillar-desc">{{
              t(`landing.aiNative.pillars.${key}.description`)
            }}</p>
          </article>
        </div>

        <div class="landing__fallback-bar">
          <span class="landing__fallback-title">{{ t("landing.aiNative.fallbackNoteTitle") }}</span>
          <span class="landing__fallback-body">{{ t("landing.aiNative.fallbackNoteBody") }}</span>
        </div>
      </section>

      <!-- Block 4: Human-in-the-Loop 5-Stage Loop -->
      <section id="workflow" class="landing__section">
        <div class="landing__section-head">
          <h2 class="landing__section-title">{{ t("landing.featuresTitle") }}</h2>
          <p class="landing__section-subtitle">{{ t("landing.featuresSubtitle") }}</p>
        </div>
        <div class="landing__feature-grid">
          <article
            v-for="(key, index) in FEATURE_KEYS"
            :key="key"
            class="landing__feature"
            :data-test="`landing-feature-${key}`"
          >
            <span class="landing__feature-index">{{ String(index + 1).padStart(2, "0") }}</span>
            <h3 class="landing__feature-title">{{ t(`landing.features.${key}.title`) }}</h3>
            <p class="landing__feature-description">
              {{ t(`landing.features.${key}.description`) }}
            </p>
            <div class="landing__roles">
              <div class="landing__role landing__role--ai">
                <span class="landing__role-label">{{ t("landing.aiRoleLabel") }}</span>
                <span class="landing__role-text">{{ t(`landing.features.${key}.aiTask`) }}</span>
              </div>
              <div class="landing__role landing__role--human">
                <span class="landing__role-label">{{ t("landing.humanRoleLabel") }}</span>
                <span class="landing__role-text">{{ t(`landing.features.${key}.humanGate`) }}</span>
              </div>
            </div>
            <span class="landing__feature-artifact">
              {{ t(`landing.feature${key.charAt(0).toUpperCase()}${key.slice(1)}Artifact`) }}
            </span>
          </article>
        </div>
      </section>

      <!-- Block 5: Open Source & 3-Minute Self-Hosting -->
      <section id="self-host" class="landing__selfhost">
        <div class="landing__selfhost-copy">
          <span class="landing__section-eyebrow">{{ t("landing.selfHost.eyebrow") }}</span>
          <h2 class="landing__section-title">{{ t("landing.selfHost.title") }}</h2>
          <p class="landing__section-subtitle">{{ t("landing.selfHost.subtitle") }}</p>

          <dl class="landing__highlights">
            <div v-for="key in HIGHLIGHT_KEYS" :key="key" class="landing__highlight">
              <dt>{{ t(`landing.selfHost.highlights.${key}.title`) }}</dt>
              <dd>{{ t(`landing.selfHost.highlights.${key}.body`) }}</dd>
            </div>
          </dl>
        </div>

        <div class="landing__code-card">
          <div class="landing__code-head">
            <ElRadioGroup v-model="activeSelfHostTab" size="small">
              <ElRadioButton
                v-for="tab in SELF_HOST_TABS"
                :key="tab"
                :value="tab"
                :data-test="`landing-selfhost-tab-${tab}`"
              >
                {{ t(`landing.selfHost.tabs.${tab}`) }}
              </ElRadioButton>
            </ElRadioGroup>
            <ElButton
              text
              size="small"
              data-test="landing-selfhost-copy"
              @click="copySnippet"
            >
              <ElIcon :size="14" aria-hidden="true">
                <Check v-if="copied" />
                <CopyDocument v-else />
              </ElIcon>
              <span>{{ t("landing.selfHost.copyAction") }}</span>
            </ElButton>
          </div>

          <pre class="landing__code-body" data-test="landing-selfhost-code"><code>{{ activeSnippet }}</code></pre>

          <div class="landing__code-links">
            <a :href="GITHUB_REPO_URL" target="_blank" rel="noopener noreferrer">
              {{ t("landing.selfHost.links.repo") }}
              <ElIcon :size="12" aria-hidden="true"><TopRight /></ElIcon>
            </a>
            <a :href="GITHUB_SELF_HOST_URL" target="_blank" rel="noopener noreferrer">
              {{ t("landing.selfHost.links.selfHost") }}
              <ElIcon :size="12" aria-hidden="true"><TopRight /></ElIcon>
            </a>
            <a :href="GITHUB_ARCHITECTURE_URL" target="_blank" rel="noopener noreferrer">
              {{ t("landing.selfHost.links.architecture") }}
              <ElIcon :size="12" aria-hidden="true"><TopRight /></ElIcon>
            </a>
          </div>
        </div>
      </section>

      <!-- Block 6: Polarity-Flipped CTA -->
      <section class="landing__cta">
        <div class="landing__cta-copy">
          <h2 class="landing__cta-title">{{ t("landing.ctaTitle") }}</h2>
          <p class="landing__cta-body">{{ t("landing.ctaBody") }}</p>
        </div>
        <div class="landing__cta-actions">
          <ElButton
            type="primary"
            class="landing__cta-button"
            :loading="enteringDemo"
            data-test="landing-demo-login-cta"
            @click="enterDemo"
          >
            {{ t("landing.ctaAction") }}
            <ElIcon :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
          </ElButton>
          <ElButton
            tag="a"
            :href="GITHUB_REPO_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="landing__cta-button-ghost"
            data-test="landing-github-cta"
          >
            {{ t("landing.ctaGithubAction") }}
          </ElButton>
        </div>
      </section>
    </main>

    <footer class="landing__footer">
      <div class="landing__footer-brand">
        <span class="sl-brand">
          <BrandMark :size="22" />
          <span>{{ t("layout.brand") }}</span>
        </span>
        <span class="landing__footer-license">
          {{ t("landing.footerLicense") }} · {{ LICENSE_LABEL }} / {{ SDK_LICENSE_LABEL }}
        </span>
      </div>

      <div class="landing__footer-right">
        <nav class="landing__footer-links">
          <a :href="GITHUB_REPO_URL" target="_blank" rel="noopener noreferrer">
            {{ t("landing.footerLinks.github") }}
          </a>
          <a :href="GITHUB_ARCHITECTURE_URL" target="_blank" rel="noopener noreferrer">
            {{ t("landing.footerLinks.architecture") }}
          </a>
          <a :href="GITHUB_SELF_HOST_URL" target="_blank" rel="noopener noreferrer">
            {{ t("landing.footerLinks.selfHost") }}
          </a>
          <a :href="GITHUB_ISSUES_URL" target="_blank" rel="noopener noreferrer">
            {{ t("landing.footerLinks.issues") }}
          </a>
        </nav>
        <span class="landing__footer-disclaimer">{{ t("landing.footerDisclaimer") }}</span>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.landing {
  min-height: 100dvh;
  background:
    radial-gradient(640px 360px at 14% 8%, color-mix(in srgb, var(--mesh-develop-start) 14%, transparent), transparent 70%),
    radial-gradient(560px 340px at 52% 0%, color-mix(in srgb, var(--mesh-preview-start) 12%, transparent), transparent 70%),
    radial-gradient(540px 320px at 88% 6%, color-mix(in srgb, var(--mesh-ship-start) 11%, transparent), transparent 70%),
    radial-gradient(480px 280px at 78% 18%, color-mix(in srgb, var(--mesh-develop-end) 12%, transparent), transparent 72%),
    var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

/* ── Header ──────────────────────────────────────────────────────────────── */
.landing__nav {
  max-width: var(--content-wide);
  height: 64px;
  margin: 0 auto;
  padding: 0 var(--page-pad);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  border-bottom: 1px solid var(--line);
}

.landing__nav-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.landing__brand {
  font-size: 19px;
}

.landing__oss-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  text-decoration: none;
  white-space: nowrap;
  transition: border-color var(--motion), color var(--motion);
}

.landing__oss-chip:hover {
  border-color: var(--line-strong);
  color: var(--text);
}

.landing__nav-links {
  display: none;
  align-items: center;
  gap: 20px;
}

.landing__nav-links a {
  font-size: 13.5px;
  color: var(--text-muted);
  text-decoration: none;
  transition: color var(--motion);
}

.landing__nav-links a:hover {
  color: var(--text);
}

.landing__nav-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.landing__github-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  text-decoration: none;
}

.landing__gh-icon {
  flex: 0 0 auto;
  display: inline-block;
}

.landing__theme-btn {
  width: 30px;
  padding: 0;
}

@media (min-width: 960px) {
  .landing__nav-links {
    display: flex;
  }
}

/* ── Main container ──────────────────────────────────────────────────────── */
.landing__main {
  max-width: var(--content-wide);
  margin: 0 auto;
  padding: 36px var(--page-pad) 76px;
  display: flex;
  flex-direction: column;
  gap: 88px;
}

/* ── Hero ────────────────────────────────────────────────────────────────── */
.landing__hero {
  display: grid;
  grid-template-columns: minmax(0, 1.02fr) minmax(0, 0.98fr);
  gap: clamp(28px, 4.6vw, 64px);
  align-items: center;
}

.landing__hero-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 20px;
}

.landing__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 5px 12px 5px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.landing__eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}

.landing__title {
  margin: 0;
  max-width: 12.5ch;
  font-family: var(--font-display);
  font-size: clamp(38px, 5vw, 62px);
  font-weight: 600;
  line-height: 1.06;
  letter-spacing: -0.045em;
  color: var(--text);
  text-wrap: balance;
}

.landing__subtitle {
  margin: 0;
  max-width: 48ch;
  font-size: 15.5px;
  line-height: 1.75;
  color: var(--text-muted);
}

.landing__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding-top: 2px;
}

.landing__actions :deep(.el-button) {
  height: 44px;
  padding: 0 20px;
  border-radius: var(--radius-pill);
  font-size: 14.5px;
  text-decoration: none;
}

.landing__actions :deep(.el-button.is-text) {
  padding: 0 12px;
}

.landing__error {
  margin: 0;
}

.landing__demo-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-muted);
}

.landing__demo-tag {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-xs);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-family: var(--font-mono);
  font-size: 11px;
}

/* ── Hero AI Showcase panel ──────────────────────────────────────────────── */
.landing__showcase {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}

.landing__showcase-tabs {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  overflow-x: auto;
}

.landing__pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.landing__pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.landing__pane-title {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
}

.landing__pane-badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface-raised);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.landing__pane-badge--accent {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.landing__pane-badge--success {
  border-color: color-mix(in srgb, var(--success) 32%, transparent);
  background: var(--success-soft);
  color: var(--success-on-tint);
}

.landing__mono-label {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.02em;
  color: var(--text-faint);
}

.landing__mono-label--accent {
  color: var(--accent-on-tint);
}

.landing__bubble {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.landing__bubble p {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text);
}

.landing__trace-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-inset);
}

.landing__mcp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.landing__mcp-item {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11.5px;
}

.landing__mcp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
}

.landing__mcp-name {
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.landing__mcp-meta {
  color: var(--text-faint);
  white-space: nowrap;
}

.landing__finding {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 14px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}

.landing__finding p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text);
}

.landing__gate-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--line));
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--warning-soft) 35%, var(--surface));
}

.landing__gate-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--warning-on-tint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.landing__gate-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.landing__gate-meta {
  font-size: 12px;
  color: var(--text-muted);
}

/* Tab 2: Sandbox diff */
.landing__query {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.landing__query-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.landing__query-mark {
  padding: 1px 7px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-xs);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-family: var(--font-mono);
  font-size: 15px;
  font-weight: 500;
}

.landing__diff-legend {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.landing__metric-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.landing__metric-pill {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface-raised);
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.landing__metric-pill--accent {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.landing__metric-pill--success {
  border-color: color-mix(in srgb, var(--success) 32%, transparent);
  background: var(--success-soft);
  color: var(--success-on-tint);
}

.landing__serp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.landing__serp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.landing__serp-row--up {
  border-color: color-mix(in srgb, var(--success) 26%, var(--line));
}

.landing__serp-row--down {
  border-color: color-mix(in srgb, var(--danger) 28%, var(--line));
  background: color-mix(in srgb, var(--danger-soft) 24%, var(--surface));
}

.landing__serp-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.landing__serp-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.landing__serp-note {
  font-size: 11.5px;
  color: var(--text-muted);
}

.landing__serp-ranks {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: nowrap;
}

.landing__serp-ranks s {
  color: var(--text-faint);
}

.landing__serp-row--up .landing__serp-ranks strong {
  color: var(--success-on-tint);
}

.landing__serp-row--down .landing__serp-ranks strong {
  color: var(--danger-on-tint);
}

.landing__status-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  font-size: 12px;
  color: var(--text-secondary);
}

.landing__status-key {
  font-family: var(--font-mono);
  color: var(--text);
}

.landing__status-val {
  color: var(--text-muted);
}

/* Tab 3: Search AI Answer */
.landing__dual-track {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.landing__track-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 13px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.landing__track-card p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.landing__answer-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 13px 14px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}

.landing__answer-body {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text);
}

.landing__citations {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--accent-on-tint);
}

.landing__score-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.landing__score-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 13px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.landing__score-cell strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
}

.landing__score-cell--ok {
  border-color: color-mix(in srgb, var(--success) 26%, var(--line));
}

.landing__score-cell--ok strong {
  color: var(--success-on-tint);
}

/* ── Shared Section Headers ──────────────────────────────────────────────── */
.landing__section {
  display: flex;
  flex-direction: column;
  gap: 24px;
  scroll-margin-top: 24px;
}

.landing__section-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 66ch;
}

.landing__section-eyebrow {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--accent-on-tint);
}

.landing__section-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(24px, 2.8vw, 34px);
  font-weight: 600;
  letter-spacing: -0.04em;
  line-height: 1.18;
  color: var(--text);
}

.landing__section-subtitle {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--text-muted);
}

/* ── Block 3: Comparison + 3 Pillars ─────────────────────────────────────── */
.landing__compare-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.landing__compare-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 24px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
}

.landing__compare-card--legacy {
  background: var(--surface-raised);
}

.landing__compare-card--verqua {
  border-color: var(--accent-line);
}

.landing__compare-tag {
  align-self: flex-start;
  padding: 3px 9px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: var(--surface);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.landing__compare-tag--accent {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.landing__compare-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: var(--text);
}

.landing__compare-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-secondary);
}

.landing__compare-card--legacy .landing__compare-list li {
  padding-left: 14px;
  position: relative;
}

.landing__compare-card--legacy .landing__compare-list li::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0.65em;
  width: 5px;
  height: 1px;
  background: var(--text-faint);
}

.landing__compare-card--verqua .landing__compare-list li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.landing__check-icon {
  flex: 0 0 auto;
  margin-top: 4px;
  color: var(--accent-on-tint);
}

.landing__pillars-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-card);
}

.landing__pillar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 24px 22px;
  background: var(--surface);
}

.landing__pillar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.landing__pillar-tag {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--accent-on-tint);
}

.landing__pillar-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text);
}

.landing__pillar-desc {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--text-muted);
}

.landing__fallback-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
  padding: 13px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  font-size: 13px;
  line-height: 1.6;
}

.landing__fallback-title {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
}

.landing__fallback-body {
  color: var(--text-muted);
}

/* ── Block 4: 5-Stage Human-in-the-Loop Workflow ─────────────────────────── */
.landing__feature-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 1px;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-card);
}

.landing__feature {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 24px 18px 20px;
  background: var(--surface);
  min-height: 296px;
}

.landing__feature-index {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-faint);
}

.landing__feature-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: var(--text);
}

.landing__feature-description {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-muted);
}

.landing__roles {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 4px;
}

.landing__role {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line);
  background: var(--surface-raised);
}

.landing__role--ai {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.landing__role-label {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-faint);
}

.landing__role--ai .landing__role-label {
  color: var(--accent-on-tint);
}

.landing__role-text {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.landing__feature-artifact {
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-faint);
}

/* ── Block 5: Open Source & Self-Hosting ─────────────────────────────────── */
.landing__selfhost {
  display: grid;
  grid-template-columns: minmax(0, 0.94fr) minmax(0, 1.06fr);
  gap: clamp(28px, 4.4vw, 56px);
  align-items: start;
  scroll-margin-top: 24px;
}

.landing__selfhost-copy {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.landing__highlights {
  margin: 12px 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.landing__highlight {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.landing__highlight dt {
  font-family: var(--font-display);
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  margin-bottom: 4px;
}

.landing__highlight dd {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-muted);
}

.landing__code-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  overflow: hidden;
  box-shadow: var(--shadow-card);
}

.landing__code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-raised);
}

.landing__code-body {
  margin: 0;
  padding: 20px;
  background: var(--surface-inset);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.7;
  overflow-x: auto;
  min-height: 220px;
}

.landing__code-links {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 13px 16px;
  border-top: 1px solid var(--line);
  background: var(--surface);
}

.landing__code-links a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  color: var(--accent-on-tint);
  text-decoration: none;
}

.landing__code-links a:hover {
  text-decoration: underline;
}

/* ── Block 6: Polarity-flipped CTA & Footer ──────────────────────────────── */
.landing__cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 28px;
  padding: clamp(28px, 4vw, 44px);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-xl);
  background: var(--ink);
  color: var(--on-ink);
}

.landing__cta-copy {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 56ch;
}

.landing__cta-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(24px, 2.8vw, 32px);
  font-weight: 600;
  letter-spacing: -0.035em;
  line-height: 1.2;
}

.landing__cta-body {
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  color: color-mix(in srgb, var(--on-ink) 72%, transparent);
}

.landing__cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  flex: 0 0 auto;
}

.landing__cta-button,
.landing__cta-button-ghost {
  height: 44px;
  padding: 0 22px;
  border-radius: var(--radius-pill);
  font-size: 14.5px;
  text-decoration: none;
}

.landing__cta-button {
  background: var(--on-ink);
  color: var(--ink);
  border-color: transparent;
}

.landing__cta-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--on-ink) 88%, var(--ink));
  border-color: transparent;
}

.landing__cta-button-ghost {
  background: transparent;
  color: var(--on-ink);
  border-color: color-mix(in srgb, var(--on-ink) 32%, transparent);
}

.landing__cta-button-ghost:hover:not(:disabled) {
  background: color-mix(in srgb, var(--on-ink) 12%, transparent);
  color: var(--on-ink);
  border-color: color-mix(in srgb, var(--on-ink) 56%, transparent);
}

.landing__footer {
  max-width: var(--content-wide);
  margin: 0 auto;
  padding: 0 var(--page-pad) 40px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  font-size: 12.5px;
  color: var(--text-faint);
}

.landing__footer-brand {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.landing__footer-brand .sl-brand {
  font-size: 14px;
  color: var(--text-muted);
}

.landing__footer-license {
  font-family: var(--font-mono);
  font-size: 11.5px;
}

.landing__footer-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}

.landing__footer-links {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.landing__footer-links a {
  color: var(--text-muted);
  text-decoration: none;
}

.landing__footer-links a:hover {
  color: var(--text);
}

.landing__footer-disclaimer {
  font-size: 11.5px;
}

/* ── Responsive ──────────────────────────────────────────────────────────── */
@media (max-width: 1080px) {
  .landing__hero,
  .landing__selfhost {
    grid-template-columns: 1fr;
    gap: 36px;
  }

  .landing__title {
    max-width: 18ch;
  }

  .landing__hero-panel {
    max-width: 680px;
  }

  .landing__pillars-grid {
    grid-template-columns: 1fr;
  }

  .landing__feature-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .landing__feature:last-child {
    grid-column: span 2;
  }
}

@media (max-width: 640px) {
  .landing__oss-chip,
  .landing__github-label {
    display: none;
  }

  .landing__main {
    padding-top: 20px;
    gap: 56px;
  }

  .landing__title {
    font-size: clamp(32px, 9.5vw, 44px);
  }

  .landing__compare-grid,
  .landing__highlights,
  .landing__score-row {
    grid-template-columns: 1fr;
  }

  .landing__feature-grid {
    grid-template-columns: 1fr;
  }

  .landing__feature:last-child {
    grid-column: auto;
  }

  .landing__feature {
    min-height: 0;
  }

  .landing__cta {
    flex-direction: column;
    align-items: flex-start;
  }

  .landing__footer-right {
    align-items: flex-start;
  }
}
</style>
