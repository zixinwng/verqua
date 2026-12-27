<script setup lang="ts">
import {
  ArrowRight,
  Check,
  CopyDocument,
  Moon,
  Search,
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
} from "../config/links";
import { resolveLandingPath } from "../router";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";
import BrandMark from "../ui-kit/BrandMark.vue";

const DEMO_EMAIL = "admin@verqua.dev";
const DEMO_PASSWORD = "verqua123";
const DEMO_TENANT = "demo";

type SelfHostTab = "docker" | "local" | "sdk";

const SELF_HOST_TABS: SelfHostTab[] = ["docker", "local", "sdk"];
const FEATURE_KEYS = ["eval", "cases", "rules", "experiments", "gateway"] as const;
const COMPARE_POINT_KEYS = ["p1", "p2", "p3"] as const;
const HIGHLIGHT_KEYS = ["neutral", "license", "agent", "runtime"] as const;

const TRACE_ROWS = [
  {
    key: "row1",
    rank: "01",
    titleKey: "landing.traceRow1Title",
    noteKey: "landing.traceRow1Note",
    gradeKey: "landing.traceRow1Grade",
    tone: "good",
  },
  {
    key: "row2",
    rank: "02",
    titleKey: "landing.traceRow2Title",
    noteKey: "landing.traceRow2Note",
    gradeKey: "landing.traceRow2Grade",
    tone: "partial",
  },
  {
    key: "row3",
    rank: "03",
    titleKey: "landing.traceRow3Title",
    noteKey: "landing.traceRow3Note",
    gradeKey: "landing.traceRow3Grade",
    tone: "bad",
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
    'const serp = await verqua.search({ query: "iphone18pro", page_size: 10 });',
    "await verqua.trackGatewayClick({",
    "  trace_id: serp.meta.trace_id,",
    '  item_id: "sku_01",',
    "  rank: 1,",
    "});",
  ].join("\n"),
};

const { t, locale } = useI18n();
const router = useRouter();
const auth = useAuthStore();
const tenant = useTenantStore();
const { themeDark, syncTheme, toggleTheme } = useTheme();

const activeSelfHostTab = ref<SelfHostTab>("docker");
const enteringDemo = ref(false);
const errorText = ref("");
const copied = ref(false);

const activeSnippet = computed(() => SELF_HOST_SNIPPETS[activeSelfHostTab.value]);
const themeAriaLabel = computed(() =>
  themeDark.value ? t("layout.themeToLight") : t("layout.themeToDark"),
);

const isEn = computed(() => String(locale.value).startsWith("en"));

const heroTitleLines = computed(() => {
  if (!String(locale.value).startsWith("zh")) return null;
  const lines = [
    t("landing.titleLine1"),
    t("landing.titleLine2"),
    t("landing.titleLine3"),
  ];
  return lines.join("") === t("landing.title") ? lines : null;
});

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
    <!-- Minimal borderless header -->
    <header class="landing__nav">
      <div class="landing__nav-left">
        <a class="sl-brand landing__brand" href="/" @click.prevent="router.push('/')">
          <BrandMark :size="28" />
          <span>{{ t("layout.brand") }}</span>
        </a>
      </div>

      <div class="landing__nav-actions">
        <ElButton
          tag="a"
          text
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
      <!-- Full-viewport Hero (keeps Section 2 strictly below the fold) -->
      <section class="landing__hero">
        <div class="landing__hero-copy">
          <p class="landing__eyebrow">
            <span class="landing__eyebrow-dot" aria-hidden="true" />
            {{ t("landing.eyebrow") }}
          </p>
          <h1 class="landing__title" :class="{ 'landing__title--en': isEn }">
            <template v-if="heroTitleLines">
              <span v-for="line in heroTitleLines" :key="line" class="landing__title-seg">{{
                line
              }}</span>
            </template>
            <template v-else>{{ t("landing.title") }}</template>
          </h1>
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

        <!-- Right: Restored calm diagnostic card with lightly updated AI + HITL content -->
        <div class="landing__hero-panel">
          <div class="landing__trace" data-test="landing-trace-card">
            <header class="landing__trace-head">
              <span class="landing__trace-title">
                <ElIcon :size="15" aria-hidden="true"><Search /></ElIcon>
                {{ t("landing.traceTitle") }}
              </span>
              <span class="landing__trace-badge">{{ t("landing.traceBadge") }}</span>
            </header>

            <div class="landing__query">
              <span class="landing__query-label">{{ t("landing.traceQueryLabel") }}</span>
              <div class="landing__query-line">
                <span class="landing__query-text">
                  <mark>{{ t("landing.traceQuery") }}</mark>
                </span>
                <span class="landing__query-grade">{{ t("landing.traceGradeLabel") }}</span>
              </div>
            </div>

            <ol class="landing__results">
              <li
                v-for="row in TRACE_ROWS"
                :key="row.key"
                class="landing__result"
                :class="`landing__result--${row.tone}`"
              >
                <span class="landing__result-rank">{{ row.rank }}</span>
                <span class="landing__result-copy">
                  <span class="landing__result-title">{{ t(row.titleKey) }}</span>
                  <span class="landing__result-note">{{ t(row.noteKey) }}</span>
                </span>
                <span class="landing__result-grade">{{ t(row.gradeKey) }}</span>
              </li>
            </ol>

            <div class="landing__finding">
              <span class="landing__finding-label">{{ t("landing.traceFindingLabel") }}</span>
              <p>{{ t("landing.traceFinding") }}</p>
            </div>

            <div class="landing__fix">
              <span class="landing__finding-label">{{ t("landing.traceFixLabel") }}</span>
              <ol class="landing__fix-steps">
                <li>
                  <span class="landing__fix-index">1</span>
                  {{ t("landing.traceStepEval") }}
                </li>
                <li>
                  <span class="landing__fix-index">2</span>
                  {{ t("landing.traceStepRule") }}
                </li>
                <li>
                  <span class="landing__fix-index">3</span>
                  {{ t("landing.traceStepExperiment") }}
                </li>
              </ol>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 2 (below the fold): 1–2 engineers vs. traditional team comparison -->
      <section id="ai-native" class="landing__section">
        <div class="landing__section-head">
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
              <li v-for="point in COMPARE_POINT_KEYS" :key="point">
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
              <li v-for="point in COMPARE_POINT_KEYS" :key="point">
                <ElIcon class="landing__check-icon" :size="14" aria-hidden="true">
                  <Check />
                </ElIcon>
                <span>{{ t(`landing.aiNative.compare.verquaPoints.${point}`) }}</span>
              </li>
            </ul>
          </article>
        </div>

        <p class="landing__fallback-note">
          <strong>{{ t("landing.aiNative.fallbackNoteTitle") }}</strong>
          <span>{{ t("landing.aiNative.fallbackNoteBody") }}</span>
        </p>
      </section>

      <!-- Section 3: Airy 5-Stage Human-in-the-Loop Workflow -->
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
              <div class="landing__role">
                <span class="landing__role-label landing__role-label--ai">{{
                  t("landing.aiRoleLabel")
                }}</span>
                <span class="landing__role-text">{{ t(`landing.features.${key}.aiTask`) }}</span>
              </div>
              <div class="landing__role">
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

      <!-- Section 4: Open Source & 3-Minute Self-Hosting -->
      <section id="self-host" class="landing__selfhost">
        <div class="landing__selfhost-copy">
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

      <!-- Section 5: Polarity-Flipped CTA -->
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
          {{ t("landing.footerLicense") }}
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

/* ── Header (minimal, no bottom border) ──────────────────────────────────── */
.landing__nav {
  max-width: var(--content-wide);
  height: 64px;
  margin: 0 auto;
  padding: 0 var(--page-pad);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.landing__nav-left {
  display: flex;
  align-items: center;
  min-width: 0;
}

.landing__brand {
  font-size: 19px;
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

.landing__github-btn :deep(> span) {
  display: inline-flex;
  align-items: center;
}

.landing__github-btn .landing__gh-icon {
  margin-right: 6px;
}

.landing__gh-icon {
  flex: 0 0 auto;
  display: inline-block;
  margin-right: 8px;
}

.landing__theme-btn {
  width: 30px;
  padding: 0;
}

/* ── Main container ──────────────────────────────────────────────────────── */
.landing__main {
  max-width: var(--content-wide);
  margin: 0 auto;
  padding: 0 var(--page-pad) 72px;
  display: flex;
  flex-direction: column;
  gap: 80px;
}

/* ── Full-viewport Hero (keeps Section 2 below the fold) ─────────────────── */
.landing__hero {
  min-height: calc(100dvh - 64px);
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) minmax(0, 0.94fr);
  gap: clamp(32px, 5vw, 72px);
  align-items: center;
  padding: 16px 0 40px;
}

.landing__hero-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 22px;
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
  font-size: 12px;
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
  max-width: none;
  font-family: var(--font-display);
  font-size: clamp(32px, 3.4vw, 48px);
  font-weight: 600;
  line-height: 1.12;
  letter-spacing: -0.045em;
  color: var(--text);
}

.landing__title-seg {
  display: block;
}

.landing__title--en {
  max-width: 15.5ch;
  font-size: clamp(36px, 4.1vw, 56px);
  line-height: 1.08;
  text-wrap: balance;
}

.landing__subtitle {
  margin: 0;
  max-width: 58ch;
  font-size: 15.5px;
  line-height: 1.7;
  color: var(--text-muted);
}

.landing__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 6px;
}

.landing__actions :deep(.el-button) {
  height: 50px;
  padding: 0 28px;
  border-radius: var(--radius-pill);
  font-size: 15.5px;
  font-weight: 500;
  text-decoration: none;
}

.landing__actions :deep(.el-button > span) {
  display: inline-flex;
  align-items: center;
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
  white-space: nowrap;
}

/* ── Hero diagnostic panel (restored original calm layout) ───────────────── */
.landing__hero-panel {
  position: relative;
  min-width: 0;
}

.landing__trace {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}

.landing__trace-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.landing__trace-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--text);
}

.landing__trace-badge {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 9px;
  border-radius: var(--radius-xs);
  background: var(--surface-raised);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
}

.landing__query {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface-raised);
  color: var(--text);
}

.landing__query-label {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.landing__query-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.landing__query-text {
  font-family: var(--font-mono);
  font-size: 19px;
  font-weight: 500;
  letter-spacing: -0.02em;
}

.landing__query-text mark {
  padding: 1px 6px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-xs);
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}

.landing__query-grade {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-muted);
}

.landing__results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.landing__result {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.landing__result--good {
  border-color: color-mix(in srgb, var(--success) 26%, var(--line));
}

.landing__result--partial {
  border-color: color-mix(in srgb, var(--warning) 28%, var(--line));
  background: color-mix(in srgb, var(--warning-soft) 24%, var(--surface));
}

.landing__result--bad {
  border-color: color-mix(in srgb, var(--danger) 28%, var(--line));
  background: color-mix(in srgb, var(--danger-soft) 24%, var(--surface));
}

.landing__result-rank {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-faint);
}

.landing__result-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.landing__result-title {
  font-family: var(--font-display);
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.landing__result-note {
  font-size: 12px;
  color: var(--text-muted);
}

.landing__result-grade {
  padding: 3px 8px;
  border-radius: var(--radius-full);
  border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.landing__result--good .landing__result-grade {
  background: var(--success-soft);
  color: var(--success-on-tint);
}

.landing__result--partial .landing__result-grade {
  background: var(--warning-soft);
  color: var(--warning-on-tint);
}

.landing__result--bad .landing__result-grade {
  background: var(--danger-soft);
  color: var(--danger-on-tint);
}

.landing__finding {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 12px 14px;
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}

.landing__finding-label {
  font-family: var(--font-mono);
  font-size: 11.5px;
  letter-spacing: 0.02em;
  color: var(--accent-on-tint);
}

.landing__finding p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text);
}

.landing__fix {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--surface-raised);
}

.landing__fix-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.landing__fix-steps li {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.landing__fix-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 19px;
  height: 19px;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  background: var(--surface);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 500;
  flex: 0 0 auto;
}

/* ── Shared Section Headers ──────────────────────────────────────────────── */
.landing__section {
  display: flex;
  flex-direction: column;
  gap: 22px;
  scroll-margin-top: 24px;
}

.landing__section-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 80ch;
}

.landing__section-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(24px, 2.8vw, 32px);
  font-weight: 600;
  letter-spacing: -0.04em;
  line-height: 1.2;
  color: var(--text);
}

.landing__section-subtitle {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--text-muted);
}

/* ── Section 2: Comparison Module (below the fold) ───────────────────────── */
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

.landing__fallback-note {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-faint);
}

.landing__fallback-note strong {
  font-weight: 500;
  color: var(--text-muted);
}

/* ── Section 3: Airy 5-Stage Loop ────────────────────────────────────────── */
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
  padding: 24px 20px 20px;
  background: var(--surface);
  min-height: 240px;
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
  line-height: 1.65;
  color: var(--text-muted);
}

.landing__roles {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 4px;
}

.landing__role {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  line-height: 1.5;
}

.landing__role-label {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-faint);
}

.landing__role-label--ai {
  color: var(--accent-on-tint);
}

.landing__role-text {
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

/* ── Section 4: Open Source & Self-Hosting ───────────────────────────────── */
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
  gap: 10px;
}

.landing__highlights {
  margin: 10px 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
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
  line-height: 1.55;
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
  padding: 18px 20px;
  background: var(--surface-inset);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.7;
  overflow-x: auto;
  min-height: 196px;
}

.landing__code-links {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  padding: 12px 16px;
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

/* ── Section 5: Polarity-flipped CTA & Footer ────────────────────────────── */
.landing__cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 28px;
  padding: clamp(28px, 3.6vw, 40px);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-xl);
  background: var(--ink);
  color: var(--on-ink);
}

.landing__cta-copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 64ch;
}

.landing__cta-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(22px, 2.6vw, 30px);
  font-weight: 600;
  letter-spacing: -0.035em;
  line-height: 1.2;
}

.landing__cta-body {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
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
  height: 50px;
  padding: 0 28px;
  border-radius: var(--radius-pill);
  font-size: 15.5px;
  font-weight: 500;
  text-decoration: none;
}

.landing__cta-button :deep(.el-icon) {
  margin-left: 6px;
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
  .landing__hero {
    min-height: auto;
    padding-top: 24px;
  }

  .landing__hero,
  .landing__selfhost {
    grid-template-columns: 1fr;
    gap: 36px;
  }

  .landing__title {
    max-width: 18ch;
  }

  .landing__hero-panel {
    max-width: 620px;
  }

  .landing__feature-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .landing__feature:last-child {
    grid-column: span 2;
  }
}

@media (max-width: 640px) {
  .landing__github-label {
    display: none;
  }

  .landing__main {
    gap: 52px;
  }

  .landing__title {
    font-size: clamp(32px, 9.2vw, 44px);
  }

  .landing__trace {
    padding: 14px;
  }

  .landing__result {
    grid-template-columns: 22px minmax(0, 1fr);
  }

  .landing__result-grade {
    grid-column: 2;
    justify-self: start;
  }

  .landing__compare-grid,
  .landing__highlights {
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
