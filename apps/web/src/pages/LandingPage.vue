<script setup lang="ts">
import { ArrowRight, Search } from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import AppButton from "../ui-kit/AppButton.vue";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";

const DEMO_EMAIL = "admin@verqua.dev";
const DEMO_PASSWORD = "verqua123";
const DEMO_TENANT = "demo";

const FEATURE_KEYS = ["eval", "cases", "rules", "experiments", "gateway"] as const;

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

const { t } = useI18n();
const router = useRouter();
const auth = useAuthStore();
const tenant = useTenantStore();

const enteringDemo = ref(false);
const errorText = ref("");

async function enterDemo() {
  enteringDemo.value = true;
  errorText.value = "";
  try {
    const nextTenant = await auth.login(DEMO_EMAIL, DEMO_PASSWORD, DEMO_TENANT);
    tenant.applyTenant(nextTenant);
    await router.push("/overview");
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
  void router.push("/overview");
}
</script>

<template>
  <div class="landing" data-test="landing-page">
    <header class="landing__nav">
      <a class="sl-brand landing__brand" href="/" @click.prevent="router.push('/')">
        <span class="sl-brand__mark" aria-hidden="true">{{ t("layout.brandMark") }}</span>
        <span>{{ t("layout.brand") }}</span>
      </a>
      <nav class="landing__nav-actions" :aria-label="t('landing.navAria')">
        <AppButton
          v-if="auth.hasToken"
          variant="secondary"
          size="sm"
          test-id="landing-console"
          @click="goConsole"
        >
          {{ t("landing.consoleAction") }}
        </AppButton>
        <AppButton variant="ghost" size="sm" test-id="landing-login" @click="goLogin">
          {{ t("landing.loginAction") }}
        </AppButton>
      </nav>
    </header>

    <main class="landing__main">
      <section class="landing__hero">
        <div class="landing__hero-copy">
          <p class="landing__eyebrow">
            <span class="landing__eyebrow-dot" aria-hidden="true" />
            {{ t("landing.eyebrow") }}
          </p>
          <h1 class="landing__title">{{ t("landing.title") }}</h1>
          <p class="landing__subtitle">{{ t("landing.subtitle") }}</p>
          <div class="landing__actions">
            <AppButton
              variant="primary"
              size="md"
              :loading="enteringDemo"
              test-id="landing-demo-login"
              @click="enterDemo"
            >
              {{ enteringDemo ? t("landing.demoLoading") : t("landing.demoAction") }}
            </AppButton>
            <AppButton
              variant="secondary"
              size="md"
              test-id="landing-login-secondary"
              @click="goLogin"
            >
              {{ t("landing.loginAction") }}
            </AppButton>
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

        <div class="landing__hero-panel">
          <div class="landing__trace">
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

      <section class="landing__features">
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
            <span class="landing__feature-artifact">
              {{ t(`landing.feature${key.charAt(0).toUpperCase()}${key.slice(1)}Artifact`) }}
            </span>
          </article>
        </div>
      </section>

      <section class="landing__cta">
        <div class="landing__cta-copy">
          <h2 class="landing__cta-title">{{ t("landing.ctaTitle") }}</h2>
          <p class="landing__cta-body">{{ t("landing.ctaBody") }}</p>
        </div>
        <AppButton
          variant="primary"
          size="md"
          class="landing__cta-button"
          :loading="enteringDemo"
          test-id="landing-demo-login-cta"
          @click="enterDemo"
        >
          {{ t("landing.ctaAction") }}
          <ElIcon :size="14" aria-hidden="true"><ArrowRight /></ElIcon>
        </AppButton>
      </section>
    </main>

    <footer class="landing__footer">
      <span class="sl-brand">
        <span class="sl-brand__mark" aria-hidden="true">{{ t("layout.brandMark") }}</span>
        <span>{{ t("layout.brand") }}</span>
      </span>
      <span>{{ t("landing.footerNote") }}</span>
    </footer>
  </div>
</template>

<style scoped>
.landing {
  min-height: 100dvh;
  background:
    radial-gradient(900px 520px at 92% -8%, var(--accent-soft), transparent 64%),
    radial-gradient(680px 420px at 0% 28%, var(--highlight-soft), transparent 58%),
    var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

.landing__nav {
  max-width: var(--content-wide);
  margin: 0 auto;
  padding: 20px var(--page-pad);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.landing__brand {
  font-size: 19px;
}

.landing__nav-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.landing__main {
  max-width: var(--content-wide);
  margin: 0 auto;
  padding: 28px var(--page-pad) 72px;
  display: flex;
  flex-direction: column;
  gap: 88px;
}

.landing__hero {
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) minmax(0, 0.94fr);
  gap: clamp(32px, 5vw, 72px);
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
  gap: 9px;
  margin: 0;
  padding: 7px 12px 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--surface) 72%, transparent);
  font-family: var(--font-display);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--accent-on-tint);
}

.landing__eyebrow-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--signal);
  box-shadow: 0 0 0 3px var(--signal-soft);
}

.landing__title {
  margin: 0;
  max-width: 13.5ch;
  font-family: var(--font-display);
  font-size: clamp(40px, 5.6vw, 72px);
  font-weight: 680;
  line-height: 1.04;
  letter-spacing: -0.048em;
  color: var(--text);
  text-wrap: balance;
}

.landing__subtitle {
  margin: 0;
  max-width: 46ch;
  font-size: 15.5px;
  line-height: 1.75;
  color: var(--text-muted);
}

.landing__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 2px;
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
  height: 24px;
  padding: 0 9px;
  border-radius: var(--radius-xs);
  background: var(--highlight-soft);
  color: var(--text);
  font-family: var(--font-display);
  font-size: 12px;
  font-weight: 600;
}

/* ── Hero diagnostic sheet ──────────────────────────────────────────────── */
.landing__hero-panel {
  position: relative;
}

.landing__hero-panel::before {
  content: "";
  position: absolute;
  inset: 18px -12px -14px 14px;
  border-radius: var(--radius-xl);
  background: var(--ink);
  opacity: 0.92;
  transform: rotate(1.4deg);
}

.landing__trace {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  background: var(--surface);
  box-shadow: var(--shadow-popover);
  transform: rotate(-0.7deg);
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
  border-radius: var(--radius-md);
  background: var(--ink);
  color: var(--on-ink);
}

.landing__query-label {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: color-mix(in srgb, var(--on-ink) 64%, transparent);
}

.landing__query-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.landing__query-text {
  font-family: var(--font-display);
  font-size: 21px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.landing__query-text mark {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--highlight);
  color: #10241f;
}

.landing__query-grade {
  font-size: 11.5px;
  color: color-mix(in srgb, var(--on-ink) 64%, transparent);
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
  border-left-width: 3px;
  border-radius: var(--radius-sm);
  background: var(--surface);
}

.landing__result--good {
  border-left-color: var(--success);
}

.landing__result--partial {
  border-left-color: var(--warning-fill);
  background: color-mix(in srgb, var(--warning-soft) 30%, var(--surface));
}

.landing__result--bad {
  border-left-color: var(--danger);
  background: color-mix(in srgb, var(--danger-soft) 34%, var(--surface));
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
  padding: 3px 7px;
  border-radius: var(--radius-xs);
  font-size: 11.5px;
  font-weight: 600;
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
  border-left: 3px solid var(--signal);
  border-radius: var(--radius-sm);
  background: var(--signal-soft);
}

.landing__finding-label {
  font-family: var(--font-display);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--signal);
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

.landing__fix .landing__finding-label {
  color: var(--accent-on-tint);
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
  border-radius: 50%;
  background: var(--ink);
  color: var(--highlight);
  font-family: var(--font-display);
  font-size: 11px;
  font-weight: 700;
  flex: 0 0 auto;
}

/* ── Loop / capabilities matrix ──────────────────────────────────────────── */
.landing__features {
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.landing__section-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 62ch;
}

.landing__section-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(26px, 3vw, 36px);
  font-weight: 650;
  letter-spacing: -0.035em;
  line-height: 1.15;
  color: var(--text);
}

.landing__section-subtitle {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--text-muted);
}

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
  padding: 26px 22px 22px;
  background: var(--surface);
  min-height: 248px;
}

.landing__feature-index {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--signal);
  letter-spacing: 0.02em;
}

.landing__feature-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.025em;
  color: var(--text);
}

.landing__feature-description {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--text-muted);
}

.landing__feature-artifact {
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-faint);
}

/* ── CTA band ────────────────────────────────────────────────────────────── */
.landing__cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 32px;
  padding: clamp(28px, 4vw, 44px);
  border-radius: var(--radius-xl);
  background:
    radial-gradient(520px 280px at 88% 12%, color-mix(in srgb, var(--accent) 42%, transparent), transparent 70%),
    var(--ink);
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
  font-size: clamp(24px, 3vw, 34px);
  font-weight: 650;
  letter-spacing: -0.03em;
  line-height: 1.18;
}

.landing__cta-body {
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  color: color-mix(in srgb, var(--on-ink) 72%, transparent);
}

.landing__cta-button {
  flex: 0 0 auto;
  background: var(--highlight);
  color: #10241f;
  border-color: transparent;
}

.landing__cta-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--highlight) 86%, #ffffff);
  border-color: transparent;
}

.landing__footer {
  max-width: var(--content-wide);
  margin: 0 auto;
  padding: 0 var(--page-pad) 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12.5px;
  color: var(--text-faint);
}

.landing__footer .sl-brand {
  font-size: 14px;
  color: var(--text-muted);
}

.landing__footer .sl-brand__mark {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  font-size: 12px;
}

@media (max-width: 1080px) {
  .landing__hero {
    grid-template-columns: 1fr;
    gap: 40px;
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
  .landing__main {
    padding-top: 12px;
    gap: 56px;
  }

  .landing__title {
    font-size: clamp(34px, 10vw, 46px);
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
}
</style>
