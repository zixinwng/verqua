<script setup lang="ts">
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
          <p class="landing__eyebrow">{{ t("landing.eyebrow") }}</p>
          <h1 class="landing__title">{{ t("landing.title") }}</h1>
          <p class="landing__subtitle">{{ t("landing.subtitle") }}</p>
          <div class="landing__actions">
            <AppButton
              variant="primary"
              :loading="enteringDemo"
              test-id="landing-demo-login"
              @click="enterDemo"
            >
              {{ enteringDemo ? t("landing.demoLoading") : t("landing.demoAction") }}
            </AppButton>
            <AppButton variant="secondary" test-id="landing-login-secondary" @click="goLogin">
              {{ t("landing.loginAction") }}
            </AppButton>
          </div>
          <p v-if="errorText" class="sl-form-error landing__error" role="alert" data-test="landing-error">
            {{ errorText }}
          </p>
          <div class="landing__demo-card sl-card">
            <p class="sl-card__title">{{ t("landing.demoCardTitle") }}</p>
            <p class="sl-card__description">{{ t("landing.demoCardDescription") }}</p>
          </div>
        </div>
        <div class="landing__hero-panel" aria-hidden="true">
          <div class="landing__panel-row">
            <span class="landing__panel-dot" />
            <span class="landing__panel-bar" />
            <span class="landing__panel-bar landing__panel-bar--short" />
          </div>
          <div class="landing__panel-grid">
            <span v-for="key in FEATURE_KEYS" :key="key" class="landing__panel-tile">
              {{ t(`modules.${key === "gateway" ? "eval" : key}.name`).slice(0, 1) }}
            </span>
          </div>
          <div class="landing__panel-row">
            <span class="landing__panel-bar" />
            <span class="landing__panel-pill" />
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
            class="sl-card landing__feature"
            :data-test="`landing-feature-${key}`"
          >
            <span class="landing__feature-index">{{ String(index + 1).padStart(2, "0") }}</span>
            <h3 class="landing__feature-title">{{ t(`landing.features.${key}.title`) }}</h3>
            <p class="landing__feature-description">{{ t(`landing.features.${key}.description`) }}</p>
          </article>
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.landing {
  min-height: 100dvh;
  background:
    radial-gradient(circle at 15% 0%, var(--accent-soft), transparent 42%),
    var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

.landing__nav {
  max-width: var(--content-default);
  margin: 0 auto;
  padding: 18px var(--page-pad);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.landing__brand {
  font-size: 17px;
}

.landing__nav-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.landing__main {
  max-width: var(--content-default);
  margin: 0 auto;
  padding: 36px var(--page-pad) 64px;
  display: flex;
  flex-direction: column;
  gap: 64px;
}

.landing__hero {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: 40px;
  align-items: center;
}

.landing__hero-copy {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.landing__eyebrow {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent-on-tint);
}

.landing__title {
  margin: 0;
  font-size: clamp(30px, 4.4vw, 46px);
  line-height: 1.12;
  letter-spacing: -0.03em;
  color: var(--text);
}

.landing__subtitle {
  margin: 0;
  max-width: 56ch;
  font-size: 15px;
  line-height: 1.7;
  color: var(--text-muted);
}

.landing__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding-top: 4px;
}

.landing__error {
  margin: 0;
}

.landing__demo-card {
  margin-top: 8px;
  max-width: 460px;
  background: var(--surface-raised);
}

.landing__hero-panel {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  box-shadow: var(--shadow-card);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.landing__panel-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.landing__panel-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--success);
}

.landing__panel-bar {
  height: 8px;
  flex: 1;
  border-radius: var(--radius-full);
  background: var(--surface-hover);
}

.landing__panel-bar--short {
  flex: 0 0 34%;
}

.landing__panel-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.landing__panel-tile {
  height: 54px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 600;
  color: var(--accent-on-tint);
}

.landing__panel-pill {
  height: 20px;
  width: 72px;
  border-radius: var(--radius-full);
  background: var(--accent-soft);
}

.landing__features {
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.landing__section-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.landing__section-title {
  margin: 0;
  font-size: 22px;
  letter-spacing: -0.02em;
}

.landing__section-subtitle {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-muted);
}

.landing__feature-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-4);
}

.landing__feature {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 20px;
  transition: border-color var(--motion), box-shadow var(--motion), transform var(--motion);
}

.landing__feature:hover {
  border-color: var(--line-strong);
  box-shadow: var(--shadow-card);
  transform: translateY(-1px);
}

.landing__feature-index {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--accent-on-tint);
}

.landing__feature-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.landing__feature-description {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-muted);
}

@media (max-width: 860px) {
  .landing__hero {
    grid-template-columns: 1fr;
  }

  .landing__hero-panel {
    display: none;
  }

  .landing__main {
    padding-top: 20px;
    gap: 44px;
  }
}
</style>
