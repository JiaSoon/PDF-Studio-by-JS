/**
 * Empty compile-time stub substituted ONLY during Desktop builds (`npm run build`)
 * so `mupdf` WebAssembly (10 MB) and `jszip` are never bundled into Windows/macOS installers.
 */

export async function registerDroppedBrowserFiles(_files: File[]): Promise<string[]> {
  return [];
}

export async function handleWebApiCall(
  method: string,
  _args: unknown[]
): Promise<Record<string, unknown>> {
  return {
    ok: false,
    error: `Desktop bridge unavailable for '${method}'.`,
  };
}
