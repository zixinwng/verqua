import { ref, type Ref } from "vue";

export interface AsyncDataState<T> {
  data: Ref<T>;
  loading: Ref<boolean>;
  error: Ref<string | null>;
  loaded: Ref<boolean>;
  run: () => Promise<void>;
}

export function useAsyncData<T>(loader: () => Promise<T>, initial: T): AsyncDataState<T> {
  const data = ref(initial) as Ref<T>;
  const loading = ref(false);
  const error = ref<string | null>(null);
  const loaded = ref(false);

  async function run(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      data.value = await loader();
      loaded.value = true;
    } catch (err) {
      error.value = err instanceof Error ? err.message : "unknown_error";
    } finally {
      loading.value = false;
    }
  }

  return { data, loading, error, loaded, run };
}
