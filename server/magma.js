// The optional Magma service runs on this PC only. Discovery never transmits
// prompts or credentials. Recheck its identity and actual context before use.
export const MAGMA_URL = 'http://127.0.0.1:3218/v1';
export const MAGMA_MODEL = 'Muse Glimmer · Magma 262K';
export async function inspectMagma(request = fetch) {
  const signal = AbortSignal.timeout(1600);
  const read = async url => {
    const res = await request(url, { signal, redirect: 'error', cache: 'no-store' });
    if (!res.ok) throw Error('Magma is offline');
    return res.json();
  };
  try {
    const health = await read(new URL('/health', MAGMA_URL));
    if (health?.status !== 'ok' || health.engine !== 'magma' || health.model_arch !== 'muse-glimmer' ||
        health.muse_local_rope_only !== true || health.model_file !== 'Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf' ||
        health.rocblas_wmma !== true || health.hip_graph !== true || typeof health.model !== 'string' ||
        !health.model.trim() || health.model.length > 200) return null;
    const { data } = await read(MAGMA_URL + '/models');
    const found = data?.find(m => m?.id === health.model && m.owned_by === 'magma-amd');
    if (!Number.isSafeInteger(found?.context_length) || found.context_length < 262144) return null;
    return { model: health.model, context: found.context_length };
  } catch { return null; }
}
