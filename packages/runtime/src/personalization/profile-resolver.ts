import {
  computeUserIdHash,
  mergeUserProfiles,
  resolveUserIdHash,
  sanitizeUserProfile,
  type DeliveredPersonalizationConfig,
  type DeliveredPersonalizationProvider,
  type ProfileMergeMode,
  type ProfileResolutionStatus,
  type UserContext,
  type UserProfileV1,
  type UserRealtimeEventV1,
} from "@verqua/shared";
import { fetchWithTimeout, readJson } from "../http.js";
import type { FetchLike } from "../types.js";

export interface BuiltinProfileData {
  profile: UserProfileV1;
  realtime_events?: UserRealtimeEventV1[];
}

export interface UserProfileResolverDeps {
  fetch?: FetchLike;
  now?: () => number;
  config?: DeliveredPersonalizationConfig | null;
  getConfig?: () => Promise<DeliveredPersonalizationConfig | null>;
  builtinProfileLoader?: (userIdHash: string) => Promise<BuiltinProfileData | null>;
  maxCacheEntries?: number;
}

export interface ResolveUserContextOptions {
  anonymous?: boolean;
  profileMergeMode?: ProfileMergeMode;
  builtinFallback?: boolean;
  builtinEnabled?: boolean;
}

export interface ResolvedProfileOutcome {
  user_context: UserContext | undefined;
  profile_status: ProfileResolutionStatus;
  profile?: UserProfileV1;
}

export interface UserProfileResolver {
  resolve(
    ctx: UserContext | undefined,
    options?: ResolveUserContextOptions,
  ): Promise<ResolvedProfileOutcome>;
}

function buildHeaders(authHeader: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  const trimmed = authHeader?.trim();
  if (!trimmed) return headers;
  if (/^bearer\s+/iu.test(trimmed)) {
    headers.authorization = trimmed;
    return headers;
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    headers[trimmed.slice(0, colonIdx).trim()] = trimmed.slice(colonIdx + 1).trim();
    return headers;
  }
  headers.authorization = `Bearer ${trimmed}`;
  return headers;
}

function extractExternalProfile(body: unknown): UserProfileV1 | null {
  if (!body || typeof body !== "object") return null;
  const raw =
    "profile" in body
      ? (body as { profile?: unknown }).profile
      : body;
  const sanitized = sanitizeUserProfile(raw);
  if (!sanitized) return null;
  return { ...sanitized, source: "external_http" };
}

export function createUserProfileResolver(
  deps: UserProfileResolverDeps,
): UserProfileResolver {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const maxCacheEntries = Math.max(1, deps.maxCacheEntries ?? 500);
  const cache = new Map<
    string,
    { profile: UserProfileV1; expiresAt: number }
  >();

  async function loadConfig(): Promise<DeliveredPersonalizationConfig | null> {
    if (deps.getConfig) {
      try {
        return await deps.getConfig();
      } catch {
        return deps.config ?? null;
      }
    }
    return deps.config ?? null;
  }

  async function fetchExternal(
    provider: DeliveredPersonalizationProvider,
    userIdHash: string,
    ctx: UserContext,
    projectId?: string,
  ): Promise<{ profile: UserProfileV1 | null; timedOut: boolean; failed: boolean }> {
    const url = provider.endpoint_url!;
    const key = `${url}::${userIdHash}`;
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now()) {
      cache.delete(key);
      cache.set(key, cached);
      return { profile: cached.profile, timedOut: false, failed: false };
    }
    if (cached) cache.delete(key);

    try {
      const timeoutMs = Math.min(2000, Math.max(5, provider.timeout_ms || 40));
      const response = await fetchWithTimeout(
        fetchImpl,
        url,
        {
          method: "POST",
          headers: buildHeaders(provider.auth_header),
          body: JSON.stringify({
            protocol_version: "1.0",
            user_id_hash: userIdHash,
            project_id: projectId,
            session_id: ctx.session_id,
            device: ctx.device,
            locale: ctx.locale,
            context: ctx,
          }),
        },
        timeoutMs,
      );
      if (!response.ok) {
        return { profile: null, timedOut: false, failed: true };
      }
      const body = await readJson(response, "PROFILE_INVALID");
      const profile = extractExternalProfile(body);
      if (!profile) {
        return { profile: null, timedOut: false, failed: false };
      }
      const ttlMs = Math.max(1, provider.cache_ttl_sec || 60) * 1000;
      cache.set(key, { profile, expiresAt: now() + ttlMs });
      while (cache.size > maxCacheEntries) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return { profile, timedOut: false, failed: false };
    } catch (error) {
      const timedOut =
        Boolean(error && typeof error === "object" && (error as { code?: string }).code === "REQUEST_TIMEOUT") ||
        (error instanceof DOMException && error.name === "TimeoutError");
      return { profile: null, timedOut, failed: true };
    }
  }

  return {
    async resolve(
      ctx: UserContext | undefined,
      options?: ResolveUserContextOptions,
    ): Promise<ResolvedProfileOutcome> {
      if (options?.anonymous) {
        if (!ctx) return { user_context: undefined, profile_status: "miss" };
        const rest = { ...ctx };
        delete rest.profile;
        return { user_context: rest, profile_status: "miss" };
      }

      const config = await loadConfig();
      const mergeMode =
        options?.profileMergeMode ?? config?.profile_merge_mode ?? "merge";
      const builtinFallback =
        options?.builtinFallback ?? config?.builtin_fallback ?? true;
      const builtinEnabled =
        options?.builtinEnabled ?? config?.builtin_enabled ?? true;

      const rawInline = ctx?.profile ? sanitizeUserProfile(ctx.profile) : null;
      const inlineProfile: UserProfileV1 | null = rawInline
        ? { ...rawInline, source: rawInline.source === "none" ? "request_inline" : rawInline.source }
        : null;

      const userIdHash = resolveUserIdHash(ctx);
      const baseContext: UserContext = {
        ...(ctx ?? {}),
        ...(userIdHash && !ctx?.user_id_hash ? { user_id_hash: userIdHash } : {}),
      };

      if (inlineProfile && mergeMode === "override") {
        const profile = inlineProfile;
        return {
          user_context: {
            ...baseContext,
            profile,
            ...(profile.cohort && !baseContext.cohort ? { cohort: profile.cohort } : {}),
          },
          profile_status: "hit",
          profile,
        };
      }

      const externalProvider = config?.providers?.find(
        (p) => p.mode === "external_http" && p.status === "active" && p.endpoint_url,
      );

      let externalFailed = false;
      let resolvedProfile: UserProfileV1 | null = null;
      let builtinRealtime: UserRealtimeEventV1[] | undefined;

      if (externalProvider && userIdHash) {
        const external = await fetchExternal(
          externalProvider,
          userIdHash,
          baseContext,
          config?.project_id,
        );
        if (external.profile) {
          resolvedProfile = external.profile;
        } else if (external.failed) {
          externalFailed = true;
        }
      }

      // Fallback or merge with builtin telemetry profile.
      const needBuiltin =
        !resolvedProfile || (inlineProfile && mergeMode === "merge");
      if (
        builtinEnabled &&
        builtinFallback &&
        userIdHash &&
        deps.builtinProfileLoader &&
        (needBuiltin || (externalFailed && builtinFallback)) &&
        (!inlineProfile || !resolvedProfile || externalFailed)
      ) {
        try {
          const builtin = await deps.builtinProfileLoader(userIdHash);
          if (builtin?.profile) {
            if (!resolvedProfile) {
              resolvedProfile = builtin.profile;
              builtinRealtime = builtin.realtime_events;
            }
          }
        } catch {
          // Telemetry fallback failure must never break search.
        }
      }

      if (inlineProfile) {
        if (resolvedProfile && mergeMode === "merge") {
          resolvedProfile = mergeUserProfiles(resolvedProfile, inlineProfile, "merge");
        } else if (!resolvedProfile) {
          resolvedProfile = inlineProfile;
        }
      }

      if (resolvedProfile) {
        const nextCtx: UserContext = {
          ...baseContext,
          profile: resolvedProfile,
          ...((resolvedProfile.cohort ?? undefined) && !baseContext.cohort
            ? { cohort: resolvedProfile.cohort }
            : {}),
          ...(!baseContext.realtime_events && builtinRealtime
            ? { realtime_events: builtinRealtime }
            : {}),
        };
        return {
          user_context: nextCtx,
          profile_status: externalFailed ? "timeout_fallback" : "hit",
          profile: resolvedProfile,
        };
      }

      return {
        user_context: Object.keys(baseContext).length > 0 ? baseContext : undefined,
        profile_status: externalFailed ? "timeout_fallback" : "miss",
      };
    },
  };
}
